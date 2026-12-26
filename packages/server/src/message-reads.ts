import type { BoardView, ChatPerson, ChatRoom } from "@nutshell/core/messaging";
import { canInWorkspace } from "@nutshell/core/workspace-access";
import { and, asc, desc, eq, gt, inArray, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import { workspaceReference } from "./account-controls.ts";
import { loadConfig } from "./config.ts";
import type { withLiveWorkspace } from "./runtime.ts";
import {
  account, chatMessage as message, chatParticipant as participant, chatRoom as room, membership,
} from "./schema.ts";

export type BoardScope = Parameters<Parameters<typeof withLiveWorkspace>[2]>[0];
export type Room = typeof room.$inferSelect;
export const capacity = 200;
const pageSize = 50;

export function namespace(scope: BoardScope) {
  return and(eq(room.repositoryId, scope.repositoryId), eq(room.connectionEpoch, scope.connectionEpoch), eq(room.closed, false));
}

export function seat(roomId: string, userId: string) {
  return and(eq(participant.roomId, roomId), eq(participant.userId, userId));
}

export function pairKey(a: string, b: string) {
  return JSON.stringify([a, b].sort());
}

export function canEnter(scope: BoardScope, channel: Room, state?: string) {
  if (channel.kind === "board") return canInWorkspace(scope.role, "read-shared");
  return canInWorkspace(scope.role, channel.kind === "direct" ? "message" : "participate-group", {
    participant: state === "joined",
  });
}

function linkedContributor(scope: BoardScope) {
  return and(eq(membership.repositoryId, scope.repositoryId), eq(membership.active, true), ne(membership.role, "viewer"),
    eq(membership.userId, account.userId), eq(membership.githubId, account.accountId),
    eq(account.providerId, "github"), isNotNull(account.accessToken), isNotNull(account.refreshToken));
}

const person = { userId: membership.userId, githubId: account.accountId };

export function suggestions(scope: BoardScope) {
  return scope.tx.select(person).from(membership).innerJoin(account, linkedContributor(scope))
    .where(ne(membership.userId, scope.userId)).orderBy(asc(account.accountId)).limit(capacity);
}

async function invitations(scope: BoardScope) {
  const rows = await scope.tx.select({ roomId: room.id, name: room.name }).from(room)
    .innerJoin(participant, eq(participant.roomId, room.id))
    .where(and(namespace(scope), eq(room.kind, "group"), eq(participant.state, "invited"), eq(participant.userId, scope.userId)))
    .orderBy(asc(room.createdAt), asc(room.id)).limit(capacity);
  return rows.map(row => ({ roomId: row.roomId, name: row.name! }));
}

async function visibleRooms(scope: BoardScope, selected: Room, lead: boolean) {
  const { userId, tx } = scope;
  const privateAccess = canInWorkspace(scope.role, "contact");
  const board = eq(room.kind, "board");
  const visible = await tx.select({
    id: room.id, kind: room.kind, name: room.name, pair: room.pairKey,
    unread: sql<number>`(SELECT count(*)::integer FROM ${message} m
      WHERE m.room_id = ${room.id} AND m.author_id <> ${userId} AND m.body IS NOT NULL
        AND m.sequence > coalesce(${participant.readThrough}, 0))`,
  }).from(room).leftJoin(participant, and(eq(participant.roomId, room.id), eq(participant.userId, userId)))
    .where(and(namespace(scope), privateAccess ? or(board, eq(participant.state, "joined")) : board))
    .orderBy(desc(board), desc(eq(room.id, selected.id)), asc(room.createdAt), asc(room.id)).limit(capacity + 1);

  // Resolve names only for conversations this person can see. No group
  // roster is fetched except for the selected group, and only its lead sees
  // pending invitations. A DM is displayed only for its exact current pair.
  const ids = visible.filter(row => row.kind === "direct" || (row.kind === "group" && row.id === selected.id))
    .map(row => row.id);
  const participants = ids.length ? await tx.select({ ...person, id: participant.roomId, state: participant.state })
    .from(participant).innerJoin(membership, eq(membership.userId, participant.userId))
    .innerJoin(account, linkedContributor(scope))
    .where(and(inArray(participant.roomId, ids), or(eq(participant.state, "joined"),
      lead && selected.kind === "group" ? eq(participant.roomId, selected.id) : undefined)))
    .orderBy(asc(account.accountId)).limit(capacity * 3) : [];
  const rooms: ChatRoom[] = [];
  const members: ChatPerson[] = [];
  const invited: ChatPerson[] = [];
  for (const row of visible) {
    let name = "Repository board";
    if (row.kind === "group") name = row.name!;
    if (row.kind === "direct") {
      const pair = participants.filter(entry => entry.id === row.id);
      const peer = pair.find(entry => entry.userId !== userId);
      if (pair.length !== 2 || !peer || row.pair !== pairKey(userId, peer.userId)) continue;
      name = "GitHub user " + peer.githubId;
    }
    rooms.push({ id: row.id, kind: row.kind, name, unread: row.unread });
  }
  for (const entry of participants) {
    if (entry.id !== selected.id) continue;
    const list = entry.state === "joined" ? members : invited;
    list.push({ userId: entry.userId, githubId: entry.githubId });
  }
  return { rooms, members, invited };
}

// A personal download must pass the same room, participation and exact
// direct-pair checks as a conversation opened in the workspace.
export async function readableConversation(scope: BoardScope, roomId?: string, before?: number) {
  const { tx, userId } = scope;
  const [selected] = await tx.select().from(room).where(and(namespace(scope),
    roomId ? eq(room.id, roomId) : eq(room.kind, "board"))).for("share");
  if (!selected) return null;
  const [mine] = await tx.select().from(participant).where(seat(selected.id, userId)).for("share");
  if (!canEnter(scope, selected, mine?.state)) return null;
  const start = mine?.joinedAfter ?? 0;
  // An exclusive upper bound one past the latest post pins a page even if
  // newer messages arrive while the reader browses an earlier page.
  if (before !== undefined && (before <= start || before > selected.lastSequence + 1)) return null;
  const lead = selected.kind === "group" && mine?.lead === true;
  const listed = await visibleRooms(scope, selected, lead);
  const current = listed.rooms.find(row => row.id === selected.id);
  if (!current) return null;
  return { selected, mine, start, lead, listed, current };
}

export async function readBoard(scope: BoardScope, roomId?: string, before?: number): Promise<BoardView | null> {
  const access = await readableConversation(scope, roomId, before);
  if (!access) return null;
  const { selected, mine, start, lead, listed, current } = access;
  const { tx, userId, githubId, repositoryName, role } = scope;
  const page = await tx.select({
    sequence: message.sequence, githubId: message.githubId, authorId: message.authorId, body: message.body,
    createdAt: message.createdAt, editedAt: message.editedAt, version: message.version,
  }).from(message).where(and(eq(message.roomId, selected.id), gt(message.sequence, start),
    before === undefined || before > selected.lastSequence ? undefined : lt(message.sequence, before)))
    .orderBy(desc(message.sequence)).limit(pageSize + 1);
  const messages = page.slice(0, pageSize).reverse().map(({ authorId, createdAt, editedAt, ...entry }) => ({
    ...entry, own: userId === authorId, createdAt: createdAt.toISOString(), editedAt: editedAt?.toISOString() ?? null,
  }));
  const contact = canInWorkspace(role, "contact");
  return {
    ...listed, repositoryName, role, viewer: { userId, githubId }, room: current, lead, messages,
    ...(selected.kind === "group" && { participationId: mine!.participationId }),
    before: page.length > pageSize ? messages[0]!.sequence : null, readThrough: mine?.readThrough ?? 0,
    people: contact ? await suggestions(scope) : [], invitations: contact ? await invitations(scope) : [],
    sessionRef: workspaceReference(loadConfig().authSecret, scope),
  };
}
