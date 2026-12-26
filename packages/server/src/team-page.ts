import { createHmac, timingSafeEqual } from "node:crypto";
import type { TeamNoteSearch, TeamTaskSearch } from "@nutshell/core/team-search";
import { and, asc, desc, eq, getTableName, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import { loadConfig } from "./config.ts";
import type { teamNote, teamTask } from "./schema.ts";
import type { TeamScope } from "./team-access.ts";

type Anchor = { id: string; version: number };
type Collection = typeof teamNote | typeof teamTask;

export function containsText(field: SQLWrapper, query: string) {
  return sql`strpos(lower(${field}), lower(${query})) > 0`;
}

// Authorize every page independently. Bind the continuation to the exact view
// so a filter change or a pin from another task cannot silently skip records.
export async function teamPage(scope: TeamScope, table: Collection, { cursor, ...filters }: TeamTaskSearch | TeamNoteSearch, limit: number) {
  function encode({ id, version }: Anchor) {
    const signature = createHmac("sha256", loadConfig().authSecret).update(JSON.stringify([
      "team-page", getTableName(table), scope.repositoryId, scope.connectionEpoch, scope.epoch, scope.userId, scope.sessionRef, filters, id, version,
    ])).digest("base64url");
    return Buffer.from(`${id}:${version}:${signature}`).toString("base64url");
  }

  let after: SQL | undefined;
  if (cursor) {
    const [id, revision] = Buffer.from(cursor, "base64url").toString().split(":");
    const version = Number(revision);
    if (!id || !z.uuidv4().safeParse(id).success || !Number.isInteger(version) || version < 1 || version > 2_147_483_647) return null;
    const expected = encode({ id, version });
    if (expected.length !== cursor.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(cursor))) return null;

    // Keep the database timestamp at microsecond precision. Reject an updated
    // or deleted anchor instead of jumping to a different place in the list.
    const [anchor] = await scope.tx.select({ stamp: sql<string>`${table.updatedAt}::text` }).from(table)
      .where(and(eq(table.repositoryId, scope.repositoryId), eq(table.connectionEpoch, scope.connectionEpoch),
        eq(table.id, id), eq(table.version, version))).for("share");
    if (!anchor) return null;
    // Give the index a direct upper bound, including ties ordered by ID.
    after = sql`(${table.updatedAt} <= ${anchor.stamp}::timestamptz and
      (${table.updatedAt} < ${anchor.stamp}::timestamptz or ${table.id} > ${id}::uuid))`;
  }

  return {
    after, order: [desc(table.updatedAt), asc(table.id)],
    metadata: (rows: Anchor[]) => rows.length > limit ? { truncated: true, nextCursor: encode(rows[limit - 1]!) } : { truncated: false },
  };
}
