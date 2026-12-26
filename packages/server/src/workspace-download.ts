import { timingSafeEqual } from "node:crypto";
import {
  personalDownloadFormat, workspaceDownloadRequestSchema, type DownloadPage, type WorkspaceDownloadRequest,
} from "@nutshell/core/personal-download";
import { canInWorkspace } from "@nutshell/core/workspace-access";
import { and, desc, eq, gt, isNotNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { sessionReference, workspaceReference } from "./account-controls.ts";
import { loadConfig } from "./config.ts";
import { readableConversation, type BoardScope } from "./message-reads.ts";
import { withLiveWorkspace } from "./runtime.ts";
import { chatMessage, teamNote, teamTask } from "./schema.ts";

const workPosition = z.strictObject({ stamp: z.iso.datetime({ precision: 6 }), id: z.uuid() });
const position = z.union([workPosition, z.int().positive().max(2_147_483_647)]);
type Position = z.infer<typeof position>;

// Bind a page boundary to this session, connection and collection, without
// encoding private participant identities or request credentials in the token.
function continuation(scope: BoardScope, { cursor, ...selection }: WorkspaceDownloadRequest, secret: string) {
  function sign(value: string) {
    return sessionReference(secret, scope,
      JSON.stringify(["personal-download", scope.repositoryId, scope.connectionEpoch, selection, value]));
  }
  function encode(anchor: Position) {
    const value = Buffer.from(JSON.stringify(anchor)).toString("base64url");
    return { nextCursor: value + sign(value) };
  }

  if (!cursor) return { encode, anchor: undefined };
  const value = cursor.slice(0, -43);
  if (!value || !timingSafeEqual(Buffer.from(cursor.slice(-43)), Buffer.from(sign(value)))) return null;
  try {
    return { encode, anchor: position.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8"))) };
  } catch {
    return null;
  }
}

// Order by immutable creation time and UUID, retaining native microseconds.
// Updating or removing an earlier row cannot move the next page boundary.
function workPage(scope: BoardScope, table: typeof teamTask | typeof teamNote, anchor?: z.infer<typeof workPosition>) {
  return {
    columns: {
      id: table.id, stamp: sql<string>`to_char(${table.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      title: table.title, version: table.version, createdAt: table.createdAt, updatedAt: table.updatedAt,
    },
    where: and(eq(table.repositoryId, scope.repositoryId), eq(table.connectionEpoch, scope.connectionEpoch),
      eq(table.creatorId, scope.userId), anchor &&
        sql`(${table.createdAt}, ${table.id}) < (${anchor.stamp}::timestamptz, ${anchor.id}::uuid)`),
    order: [desc(table.createdAt), desc(table.id)],
  };
}

export async function readWorkspaceDownload(headers: Headers, repositoryId: string, input: unknown): Promise<DownloadPage | null> {
  const parsed = workspaceDownloadRequestSchema.safeParse(input);
  const config = loadConfig();
  const ref = headers.get("x-nutshell-session");
  if (!parsed.success || !ref || headers.get("origin") !== config.origin) return null;
  const request = parsed.data;
  return withLiveWorkspace<DownloadPage | null>(headers, repositoryId, async scope => {
    if (workspaceReference(config.authSecret, scope) !== ref || !canInWorkspace(scope.role, "read-shared")) return null;
    const page = continuation(scope, request, config.authSecret);
    if (!page) return null;
    const { anchor, encode } = page;
    const details = { format: personalDownloadFormat, repository: scope.repositoryName, exportedAt: new Date().toISOString() };

    if (request.kind === "messages") {
      if (typeof anchor === "object") return null;
      const access = await readableConversation(scope, request.roomId, anchor);
      if (!access || request.participationId !== (access.selected.kind === "group" ? access.mine!.participationId : undefined)) return null;
      const limit = 100;
      const rows = await scope.tx.select({
        sequence: chatMessage.sequence, body: chatMessage.body, version: chatMessage.version,
        createdAt: chatMessage.createdAt, editedAt: chatMessage.editedAt,
      }).from(chatMessage).where(and(eq(chatMessage.roomId, access.selected.id), eq(chatMessage.authorId, scope.userId),
        isNotNull(chatMessage.body), gt(chatMessage.sequence, access.start),
        anchor === undefined ? undefined : lt(chatMessage.sequence, anchor))).orderBy(desc(chatMessage.sequence)).limit(limit + 1);
      return {
        ...details, kind: "messages", conversation: access.selected.kind,
        records: rows.slice(0, limit).map(row => ({ body: row.body!, version: row.version,
          createdAt: row.createdAt.toISOString(), editedAt: row.editedAt?.toISOString() ?? null })),
        ...(rows.length > limit && encode(rows[limit - 1]!.sequence)),
      };
    }

    if (typeof anchor === "number") return null;
    const limit = request.kind === "tasks" ? 100 : 40;
    const { columns, where, order } = workPage(scope, request.kind === "tasks" ? teamTask : teamNote, anchor);
    function next(rows: { id: string; stamp: string }[]) {
      if (rows.length <= limit) return {};
      const { stamp, id } = rows[limit - 1]!;
      return encode({ stamp, id });
    }
    if (request.kind === "tasks") {
      const rows = await scope.tx.select({
        ...columns, description: teamTask.description, status: teamTask.status, deadline: teamTask.deadline, blocker: teamTask.blocker,
        assignedToMe: sql<boolean>`coalesce(${teamTask.assigneeId} = ${scope.userId}, false)`,
        entityIds: teamTask.entityIds, issueNumbers: teamTask.issueNumbers, pullRequestNumbers: teamTask.pullRequestNumbers,
      }).from(teamTask).where(where).orderBy(...order).limit(limit + 1);
      return { ...details, kind: "tasks", ...next(rows), records: rows.slice(0, limit).map(row => ({
        title: row.title, version: row.version, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
        description: row.description, status: row.status, deadline: row.deadline, blocker: row.blocker, assignedToMe: row.assignedToMe,
        entityIds: row.entityIds, issueNumbers: row.issueNumbers, pullRequestNumbers: row.pullRequestNumbers,
      })) };
    }

    const rows = await scope.tx.select({ ...columns, content: teamNote.content }).from(teamNote)
      .where(where).orderBy(...order).limit(limit + 1);
    return { ...details, kind: "notes", ...next(rows), records: rows.slice(0, limit).map(row => ({
      title: row.title, content: row.content, version: row.version,
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    })) };
  });
}
