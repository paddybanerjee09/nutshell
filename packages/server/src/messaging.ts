import { boardCommandSchema, boardQuerySchema, type BoardCommand, type BoardResult, type BoardView } from "@nutshell/core/messaging";
import { canInWorkspace } from "@nutshell/core/workspace-access";
import { and, count, eq, gt, gte, inArray, ne, sql } from "drizzle-orm";
import { matchesAccountSession } from "./account-controls.ts";
import { loadConfig } from "./config.ts";
import { canEnter, capacity, namespace, pairKey, readBoard, seat, suggestions, type BoardScope, type Room } from "./message-reads.ts";
import { withLiveWorkspace } from "./runtime.ts";
import { chatMessage as message, chatParticipant as participant, chatRoom as room } from "./schema.ts";

const denied = { status: "denied" } as const;
const conflict = { status: "conflict" } as const;
const limited = { status: "limited" } as const;
const ok = { status: "ok" } as const;
const maximum = 2_147_483_647;
const sendsPerMinute = 60;

export async function getBoard(headers: Headers, repositoryId: string, roomId?: string, before?: number): Promise<BoardView | null> {
  const query = boardQuerySchema.safeParse({ room: roomId, before: before?.toString() });
  if (!query.success) return null;
  return withLiveWorkspace(headers, repositoryId, scope => readBoard(scope, query.data.room, query.data.before));
}

async function contactError(scope: BoardScope, target: string) {
  if (!canInWorkspace(scope.role, "contact") || target === scope.userId) return denied;
  if (scope.verifiedTarget === target) return;
  // Only distinguish a provider failure for a contact already visible in
  // this person's own roster. A guessed ID reveals no other memberships.
  return (await suggestions(scope)).some(person => person.userId === target) ? conflict : denied;
}

async function full(scope: BoardScope, users: string[]) {
  const [row] = await scope.tx.select({ id: participant.userId }).from(participant)
    .innerJoin(room, eq(room.id, participant.roomId))
    .where(and(namespace(scope), ne(room.kind, "board"), inArray(participant.userId, users)))
    .groupBy(participant.userId).having(gte(count(), capacity)).limit(1);
  return !!row;
}

async function open(scope: BoardScope, input: Extract<BoardCommand, { action: "direct" | "create" }>): Promise<BoardResult> {
  const { tx, userId, repositoryId, connectionEpoch } = scope;
  if (input.action === "direct") {
    const error = await contactError(scope, input.userId);
    if (error) return error;
  } else if (!canInWorkspace(scope.role, "create-group")) return denied;
  const pair = input.action === "direct" ? pairKey(userId, input.userId) : null;
  const [existing] = await tx.select().from(room).where(and(namespace(scope), input.action === "direct"
    ? and(eq(room.kind, "direct"), eq(room.pairKey, pair!))
    : and(eq(room.kind, "group"), eq(room.creatorId, userId), eq(room.nonce, input.nonce)))).for("update");
  if (existing) {
    const [mine] = await tx.select().from(participant).where(seat(existing.id, userId));
    if (!canEnter(scope, existing, mine?.state)) return denied;
    if (input.action === "create" && existing.name !== input.name) return conflict;
    return { ...ok, roomId: existing.id };
  }
  const users = input.action === "direct" ? [userId, input.userId] : [userId];
  if (await full(scope, users)) return limited;
  const [created] = await tx.insert(room).values({
    repositoryId, connectionEpoch, pairKey: pair, ...(input.action === "direct"
      ? { kind: "direct" as const } : { kind: "group" as const, creatorId: userId, nonce: input.nonce, name: input.name }),
  }).onConflictDoNothing().returning({ id: room.id });
  if (!created) return conflict;
  await tx.insert(participant).values(users.map(id => ({ roomId: created.id, userId: id, lead: input.action === "create" })));
  return { ...ok, roomId: created.id };
}

type Seat = typeof participant.$inferSelect;
type GroupCommand = Extract<BoardCommand, { action: "invite" | "accept" | "decline" | "remove" | "leave" | "rename" }>;

async function manage(scope: BoardScope, channel: Room, mine: Seat | undefined, input: GroupCommand): Promise<BoardResult> {
  const { tx, userId, role } = scope;
  const { roomId } = input;
  if (channel.kind !== "group" || !mine || !canInWorkspace(role, "contact")) return denied;
  if (input.action === "accept" || input.action === "decline") {
    if (mine.state !== "invited") return denied;
    if (input.action === "decline") {
      await tx.delete(participant).where(seat(roomId, userId));
      return ok;
    }
    // The room lock linearizes acceptance with sending. Even edited messages
    // from an earlier membership stay behind this new history boundary.
    await tx.update(participant).set({ state: "joined", joinedAt: sql`clock_timestamp()`,
      joinedAfter: channel.lastSequence, readThrough: channel.lastSequence }).where(seat(roomId, userId));
    return { ...ok, roomId };
  }
  if (!canEnter(scope, channel, mine.state)) return denied;
  if (input.action === "leave") {
    // The departure trigger transfers leadership or closes an empty room.
    await tx.delete(participant).where(seat(roomId, userId));
    return ok;
  }
  if (!canInWorkspace(role, "manage-group", { participant: true, groupLead: mine.lead })) return denied;
  if (input.action === "rename") {
    await tx.update(room).set({ name: input.name }).where(eq(room.id, roomId));
    return ok;
  }
  if (input.userId === userId) return denied;
  if (input.action === "remove") {
    const removed = await tx.delete(participant)
      .where(and(seat(roomId, input.userId), eq(participant.state, input.expectedState)))
      .returning({ id: participant.userId });
    return removed.length ? ok : conflict;
  }
  const error = await contactError(scope, input.userId);
  if (error) return error;
  const [members] = await tx.select({ total: count() }).from(participant).where(eq(participant.roomId, roomId));
  if (members!.total >= capacity || await full(scope, [input.userId])) return limited;
  const invited = await tx.insert(participant).values({ roomId, userId: input.userId, state: "invited" })
    .onConflictDoNothing().returning({ id: participant.userId });
  return invited.length ? ok : conflict;
}

type PostCommand = Extract<BoardCommand, { action: "send" | "edit" | "delete" | "read" }>;

async function post(scope: BoardScope, channel: Room, mine: Seat | undefined, input: PostCommand): Promise<BoardResult> {
  const { tx, role, userId, githubId } = scope;
  const { roomId } = input;
  if (!canEnter(scope, channel, mine?.state)) return denied;
  const start = mine?.joinedAfter ?? 0;
  if ("sequence" in input && (input.sequence <= start || input.sequence > channel.lastSequence)) return denied;
  if (input.action === "read") {
    await tx.insert(participant).values({ roomId, userId, readThrough: input.sequence })
      .onConflictDoUpdate({ target: [participant.roomId, participant.userId],
        set: { readThrough: sql`greatest(${participant.readThrough}, ${input.sequence})` } });
    return ok;
  }
  if (channel.kind === "board" && !canInWorkspace(role, "post")) return denied;
  let recipientUnavailable = false;
  if (input.action === "send" || input.action === "edit") {
    const target = input.targetUserId;
    if (channel.kind === "direct") {
      if (!target || target === userId || channel.pairKey !== pairKey(userId, target)) return denied;
      const [peer] = await tx.select().from(participant).where(seat(roomId, target)).for("share");
      if (peer?.state !== "joined") return denied;
      recipientUnavailable = scope.verifiedTarget !== target;
    } else if (target !== undefined) return denied;
  }
  if (input.action === "send") {
    if (channel.kind === "group") {
      // A draft composed before leaving cannot be retried after rejoining.
      if (!input.participationId || input.participationId !== mine?.participationId) return conflict;
    } else if (input.participationId !== undefined) return denied;
    if (recipientUnavailable) return conflict;
    const [prior] = await tx.select({ body: message.body, sequence: message.sequence }).from(message)
      .where(and(eq(message.roomId, roomId), eq(message.authorId, userId), eq(message.nonce, input.nonce)));
    if (prior) return prior.sequence > start && prior.body === input.body ? ok : conflict;
    if (channel.lastSequence >= maximum) return limited;
    // withLiveWorkspace locks this actor's user row across rooms. Count new
    // sends across the instance, including tombstones, after matching retries.
    const [atLimit] = await tx.select({ sequence: message.sequence }).from(message)
      .where(and(eq(message.authorId, userId), gt(message.createdAt, sql`statement_timestamp() - interval '1 minute'`)))
      .offset(sendsPerMinute - 1).limit(1);
    if (atLimit) return limited;
    const sequence = channel.lastSequence + 1;
    await tx.update(room).set({ lastSequence: sequence }).where(eq(room.id, roomId));
    await tx.insert(message).values({ roomId, sequence, authorId: userId, githubId, body: input.body, nonce: input.nonce,
      createdAt: sql`statement_timestamp()` });
    return ok;
  }
  const target = and(eq(message.roomId, roomId), eq(message.sequence, input.sequence));
  const [entry] = await tx.select().from(message).where(target).for("update");
  const moderate = input.action === "delete" && channel.kind === "board" && canInWorkspace(role, "moderate");
  if (!entry || (entry.authorId !== userId && !moderate)) return denied;
  if (recipientUnavailable || entry.version !== input.version || entry.body === null) return conflict;
  if (entry.version >= maximum) return limited;
  await tx.update(message).set({ body: input.action === "edit" ? input.body : null,
    version: entry.version + 1, editedAt: sql`clock_timestamp()` }).where(target);
  return ok;
}

async function change(scope: BoardScope, input: BoardCommand): Promise<BoardResult> {
  const { tx } = scope;
  if (input.action === "create" || input.action === "direct" || input.action === "invite") {
    // Serialize new room slots and invitations within one connection. Sending
    // messages and changing existing rooms only require the room row lock.
    const key = `nutshell/chat/${scope.repositoryId}/${scope.connectionEpoch}`;
    await tx.execute(sql`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${key}, 0))`);
    if (input.action !== "invite") return open(scope, input);
  }
  const [channel] = await tx.select().from(room).where(and(namespace(scope), eq(room.id, input.roomId))).for("update");
  if (!channel) return denied;
  const [mine] = await tx.select().from(participant).where(seat(input.roomId, scope.userId)).for("update");
  switch (input.action) {
    case "send": case "edit": case "delete": case "read": return post(scope, channel, mine, input);
    default: return manage(scope, channel, mine, input);
  }
}

export async function changeBoard(headers: Headers, repositoryId: string, command: BoardCommand): Promise<BoardResult> {
  const parsed = boardCommandSchema.safeParse(command);
  const config = loadConfig();
  if (!parsed.success || headers.get("origin") !== config.origin) return denied;
  const input = parsed.data;
  const target = input.action === "direct" || input.action === "invite" ? input.userId
    : input.action === "send" || input.action === "edit" ? input.targetUserId : undefined;
  return await withLiveWorkspace<BoardResult>(headers, repositoryId, async scope => {
    if (!matchesAccountSession(config.authSecret, scope, headers.get("x-nutshell-session"))) return denied;
    return change(scope, input);
  }, false, target, "message") ?? denied;
}
