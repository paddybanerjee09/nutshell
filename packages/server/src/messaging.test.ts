import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { BoardCommand } from "@nutshell/core/messaging";
import { downloadPageSchema } from "@nutshell/core/personal-download";
import type { WorkspaceRole } from "@nutshell/core/workspace-access";
import { and, eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceReference } from "./account-controls.ts";
import { requireLocalDatabaseUrl } from "./config.ts";
import { changeBoard, getBoard } from "./messaging.ts";
import { withLiveWorkspace } from "./runtime.ts";
import { readWorkspaceDownload } from "./workspace-download.ts";
import {
  account, chatParticipant, chatRoom, githubRepositoryAssociation, installation, membership, repository, user,
} from "./schema.ts";

const origin = "https://127.0.0.1:3443";
const authSecret = randomBytes(32).toString("base64url");
vi.mock("./runtime.ts", () => ({ withLiveWorkspace: vi.fn() }));
vi.mock("./config.ts", async original => ({
  ...await original<typeof import("./config.ts")>(), loadConfig: () => ({ authSecret, origin }),
}));

it("rejects invalid pages, identity injection and cross-origin commands before accessing a workspace", async () => {
  const roomId = randomUUID();
  const command = { action: "send", roomId, nonce: randomUUID(), body: "Text" } as const;
  expect(await getBoard(new Headers(), "123", undefined, 5)).toBeNull();
  expect(await getBoard(new Headers(), "123", roomId, -1)).toBeNull();
  expect(await changeBoard(new Headers({ origin: "https://other.example.test" }), "123", command)).toEqual({ status: "denied" });
  expect(await changeBoard(new Headers({ origin }), "123", { ...command, authorId: "other" } as BoardCommand))
    .toEqual({ status: "denied" });
  const headers = new Headers({ origin, "x-nutshell-session": "a".repeat(43) });
  expect(await readWorkspaceDownload(headers, "123", { kind: "tasks", creatorId: "other" })).toBeNull();
  expect(await readWorkspaceDownload(headers, "123", { kind: "messages", roomId: "not-an-id" })).toBeNull();
  expect(await readWorkspaceDownload(new Headers({ origin }), "123", { kind: "notes" })).toBeNull();
  headers.set("origin", "https://other.example.test");
  expect(await readWorkspaceDownload(headers, "123", { kind: "tasks" })).toBeNull();
  expect(withLiveWorkspace).not.toHaveBeenCalled();
});

function person(githubId: string, role: WorkspaceRole) {
  const actor = { sessionId: randomUUID(), userId: randomUUID(), githubId, role };
  return { ...actor, headers: new Headers({ origin }) };
}

type Actor = ReturnType<typeof person>;

function selectWorkspace(actor: Actor, repositoryId: string, connectionEpoch = 1) {
  actor.headers.set("x-nutshell-session", workspaceReference(authSecret, { ...actor, repositoryId: Number(repositoryId), connectionEpoch }));
}

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("repository conversations in PostgreSQL", () => {
  const schema = "messaging_test_" + randomBytes(12).toString("hex");
  const owner = person("7101", "owner");
  const manager = person("7102", "manager");
  const member = person("7103", "member");
  const artist = person("7104", "member");
  const viewer = person("7105", "viewer");
  const actors = [owner, manager, member, artist, viewer];
  const denied = { status: "denied" };
  const conflict = { status: "conflict" };
  const ok = { status: "ok" };
  let nextId = 100;
  let repo: string;
  let board: string;
  let db: NodePgDatabase;
  let pool: pg.Pool;
  let created = false;
  let unavailable: string | undefined;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    await db.insert(user).values(actors.map(({ userId }) => ({ id: userId, email: userId + "@example.test", name: "Person" })));
    await db.insert(account).values(actors.map(({ userId, githubId }) => ({ id: randomUUID(), providerId: "github",
      accountId: githubId, userId, accessToken: randomUUID(), refreshToken: randomUUID() })));
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  async function connect() {
    const id = ++nextId;
    await db.insert(installation).values({ id });
    await db.insert(repository).values({ id, installationId: id, name: "test/team", description: "" });
    await db.insert(githubRepositoryAssociation).values({ repositoryId: id, repositoryNodeId: randomUUID(), ownerId: 11 });
    await db.insert(membership).values(actors.map(({ userId, githubId, role }) => ({ userId, githubId, role, repositoryId: id })));
    return String(id);
  }

  beforeEach(async () => {
    repo = await connect();
    for (const actor of actors) selectWorkspace(actor, repo);
    unavailable = undefined;
    // Control only current GitHub proof and access. Exercise production room
    // filtering, identities, transactions and database departure triggers.
    vi.mocked(withLiveWorkspace).mockImplementation(async (headers, id, run, _head, target, purpose) => {
      const actor = actors.find(person => person.headers === headers);
      if (!actor || actor.userId === unavailable) return null;
      const repositoryId = Number(id);
      const [connection] = await db.select().from(repository).where(eq(repository.id, repositoryId));
      if (!connection?.active) return null;
      const roster = await db.select().from(membership).where(and(eq(membership.repositoryId, repositoryId), eq(membership.active, true)));
      const me = roster.find(entry => entry.userId === actor.userId);
      if (!me) return null;
      const verified = purpose === "message" && target !== unavailable && roster.some(entry => entry.userId === target && entry.role !== "viewer");
      return db.transaction(tx => run({ tx, userId: actor.userId, sessionId: actor.sessionId, role: me.role, githubId: actor.githubId,
        repositoryId, repositoryName: connection.name, connectionEpoch: connection.connectionEpoch, installationId: repositoryId,
        verifiedTarget: verified && target ? target : undefined }, null));
    });
    const view = await getBoard(member.headers, repo);
    if (!view || view.room.kind !== "board") throw new Error("Missing provisioned board.");
    board = view.room.id;
  });

  function run(actor: Actor, command: BoardCommand, id = repo) {
    return changeBoard(actor.headers, id, command);
  }

  function view(actor: Actor, id?: string, before?: number) {
    return getBoard(actor.headers, repo, id, before);
  }

  async function open(actor: Actor, command: BoardCommand, id = repo) {
    const result = await run(actor, command, id);
    if (result.status !== "ok" || !result.roomId) throw new Error("Could not open room: " + result.status);
    return result.roomId;
  }

  const send = (roomId: string, body: string, targetUserId?: string) =>
    ({ action: "send", roomId, nonce: randomUUID(), body, targetUserId } as const);

  async function groupSend(actor: Actor, roomId: string, body: string) {
    const participationId = (await view(actor, roomId))?.participationId;
    if (!participationId) throw new Error("Missing group participation.");
    return { ...send(roomId, body), participationId };
  }

  it("pages only work created by the requester in this connection, even for an Owner", async () => {
    const id = Number(repo);
    const other = await connect();
    const ids = Array.from({ length: 103 }, () => randomUUID()).sort().reverse();
    await pool.query(`INSERT INTO team_task (id, repository_id, connection_epoch, creator_id, assignee_id, title, created_at)
      SELECT id, $1, 1, $2, CASE WHEN n = 1 THEN $2 ELSE $3 END, 'Task ' || n,
        CASE WHEN n <= 101 THEN '2030-03-01 12:00:00.000008+00'::timestamptz ELSE '2030-03-01 12:00:00.000007+00'::timestamptz END
      FROM unnest($4::uuid[]) WITH ORDINALITY AS seed(id, n)`, [id, owner.userId, member.userId, ids]);
    await db.execute(sql`INSERT INTO team_task (id, repository_id, connection_epoch, creator_id, assignee_id, title) VALUES
      (gen_random_uuid(), ${id}, 1, ${member.userId}, ${owner.userId}, 'Assigned, not mine'),
      (gen_random_uuid(), ${id}, 2, ${owner.userId}, NULL, 'Different connection'),
      (gen_random_uuid(), ${Number(other)}, 1, ${owner.userId}, NULL, 'Different repository')`);
    await db.execute(sql`INSERT INTO team_note (id, repository_id, connection_epoch, creator_id, title, content)
      SELECT gen_random_uuid(), ${id}, CASE WHEN n = 43 THEN 2 ELSE 1 END,
        CASE WHEN n = 42 THEN ${member.userId} ELSE ${owner.userId} END, 'Note ' || n,
        '{"schemaVersion":1,"doc":{"type":"doc","content":[{"type":"paragraph"}]}}'::jsonb
      FROM generate_series(1,43) n`);
    const first = downloadPageSchema.parse(await readWorkspaceDownload(owner.headers, repo, { kind: "tasks" }));
    if (first.kind !== "tasks" || !first.nextCursor) throw new Error("Expected a task cursor");
    expect(first.records).toHaveLength(100);
    expect(first.records[0]?.assignedToMe).toBe(true);
    expect(first.records[1]?.assignedToMe).toBe(false);
    const cursor = first.nextCursor;
    const more = { kind: "tasks", cursor };
    const second = downloadPageSchema.parse(await readWorkspaceDownload(owner.headers, repo, more));
    if (second.kind !== "tasks") throw new Error("Expected tasks");
    expect(second.nextCursor).toBeUndefined();
    expect([...first.records, ...second.records].map(row => row.title)).toEqual(ids.map((_, i) => "Task " + (i + 1)));
    const notes = downloadPageSchema.parse(await readWorkspaceDownload(owner.headers, repo, { kind: "notes" }));
    if (notes.kind !== "notes" || !notes.nextCursor) throw new Error("Expected a note cursor");
    const rest = downloadPageSchema.parse(await readWorkspaceDownload(owner.headers, repo, { kind: "notes", cursor: notes.nextCursor }));
    if (rest.kind !== "notes") throw new Error("Expected notes");
    expect(notes.records).toHaveLength(40);
    expect(rest.records).toHaveLength(1);
    expect(new Set([...notes.records, ...rest.records].map(row => row.title))).toEqual(
      new Set(Array.from({ length: 41 }, (_, i) => "Note " + (i + 1))));

    expect(await readWorkspaceDownload(owner.headers, repo, { kind: "notes", cursor })).toBeNull();
    expect(await readWorkspaceDownload(owner.headers, repo, { kind: "tasks", cursor: cursor.slice(1) })).toBeNull();
    expect(await readWorkspaceDownload(member.headers, repo, more)).toBeNull();
    expect(await readWorkspaceDownload(owner.headers, other, { kind: "tasks" })).toBeNull();
    selectWorkspace(owner, other);
    expect(await readWorkspaceDownload(owner.headers, other, more)).toBeNull();
    selectWorkspace(owner, repo);
    owner.sessionId = randomUUID();
    expect(await readWorkspaceDownload(owner.headers, repo, { kind: "tasks" })).toBeNull();
    selectWorkspace(owner, repo);
    expect(await readWorkspaceDownload(owner.headers, repo, more)).toBeNull();
    unavailable = owner.userId;
    expect(await readWorkspaceDownload(owner.headers, repo, { kind: "notes" })).toBeNull();
  });

  it("downloads only the author's visible messages without advancing the read marker", async () => {
    await db.execute(sql`INSERT INTO chat_message(room_id, sequence, author_id, github_id, nonce, body, created_at)
      SELECT ${board}, n, ${member.userId}, ${member.githubId}, gen_random_uuid(), 'Post ' || n, now() - interval '1 hour'
      FROM generate_series(1,102) n`);
    await db.update(chatRoom).set({ lastSequence: 102 }).where(eq(chatRoom.id, board));
    expect(await run(member, { action: "delete", roomId: board, sequence: 1, version: 1 })).toEqual(ok);
    expect(await run(artist, send(board, "Peer"))).toEqual(ok);
    const request = { kind: "messages", roomId: board };
    const first = downloadPageSchema.parse(await readWorkspaceDownload(member.headers, repo, request));
    if (first.kind !== "messages" || !first.nextCursor) throw new Error("Expected a message cursor");
    expect(first.records.map(row => row.body)).toEqual(Array.from({ length: 100 }, (_, i) => "Post " + (102 - i)));
    expect(await run(member, send(board, "Newer"))).toEqual(ok);
    const more = { ...request, cursor: first.nextCursor };
    expect(await readWorkspaceDownload(member.headers, repo, more)).toMatchObject({ conversation: "board", records: [{ body: "Post 2" }] });
    expect((await view(member))?.room.unread).toBe(1);
    const roomId = await open(member, { action: "direct", userId: artist.userId });
    expect(await run(artist, send(roomId, "From someone else", member.userId))).toEqual(ok);
    expect(await run(member, send(roomId, "My reply", artist.userId))).toEqual(ok);
    const dm = { kind: "messages", roomId };
    expect(await readWorkspaceDownload(member.headers, repo, dm)).toMatchObject({ conversation: "direct", records: [{ body: "My reply" }] });
    expect(await readWorkspaceDownload(member.headers, repo, { ...more, roomId })).toBeNull();
    expect(await readWorkspaceDownload(owner.headers, repo, dm)).toBeNull();
    await db.update(membership).set({ active: false }).where(and(eq(membership.repositoryId, Number(repo)), eq(membership.userId, member.userId)));
    expect(await readWorkspaceDownload(member.headers, repo, more)).toBeNull();
    expect(await readWorkspaceDownload(artist.headers, repo, dm)).toBeNull();
  });

  it("provisions one board, restricts Viewers to reading, and prevents stale-session or revoked writes", async () => {
    const shared = await view(viewer);
    expect(shared).toMatchObject({ room: { id: board, name: "Repository board" }, people: [], invitations: [] });
    expect(shared?.rooms).toHaveLength(1);
    expect(shared).not.toHaveProperty("participationId");
    expect(await run(viewer, send(board, "No"))).toEqual(denied);
    expect(await run(viewer, { action: "create", name: "Private", nonce: randomUUID() })).toEqual(denied);
    expect(await run(member, { action: "direct", userId: viewer.userId })).toEqual(denied);
    expect(await run(member, { action: "direct", userId: randomUUID() })).toEqual(denied);
    const stale = person("7999", "member");
    selectWorkspace(stale, repo);
    const current = member.headers.get("x-nutshell-session")!;
    member.headers.set("x-nutshell-session", stale.headers.get("x-nutshell-session")!);
    try {
      expect(await run(member, send(board, "No"))).toEqual(denied);
    } finally {
      member.headers.set("x-nutshell-session", current);
    }
    expect(await run(member, send(board, "Welcome"))).toEqual(ok);
    expect(await run(viewer, { action: "read", roomId: board, sequence: 1 })).toEqual(ok);
    expect((await view(viewer))?.room.unread).toBe(0);
    unavailable = member.userId;
    expect(await view(member)).toBeNull();
    expect(await run(member, send(board, "No"))).toEqual(denied);
    expect(await db.select().from(chatRoom).where(eq(chatRoom.repositoryId, Number(repo)))).toHaveLength(1);
  });

  it("serializes sends, deduplicates per sender and guards edits, moderation, tombstones and read positions", async () => {
    const first = send(board, "First");
    expect(await Promise.all([run(member, first), run(member, first)])).toEqual([ok, ok]);
    expect(await run(member, { ...first, body: "Changed" })).toEqual(conflict);
    expect(await run(artist, { ...first, body: "Second" })).toEqual(ok);
    expect((await view(member))?.room.unread).toBe(1);
    const edit = { action: "edit", roomId: board, body: "Updated", sequence: 1, version: 1 } as const;
    expect(await run(owner, edit)).toEqual(denied);
    expect(await run(member, edit)).toEqual(ok);
    expect(await run(member, edit)).toEqual(conflict);
    const remove = { action: "delete", roomId: board, sequence: 1, version: 2 } as const;
    expect(await run(artist, remove)).toEqual(denied);
    expect(await run(manager, remove)).toEqual(ok);
    expect(await run(member, { ...edit, version: 3 })).toEqual(conflict);
    const snapshot = await view(viewer);
    expect(snapshot?.messages).toMatchObject([
      { sequence: 1, version: 3, body: null, githubId: member.githubId },
      { sequence: 2, version: 1, body: "Second", githubId: artist.githubId },
    ]);
    expect(snapshot?.room.unread).toBe(1);
    for (const sequence of [2, 1]) expect(await run(viewer, { action: "read", roomId: board, sequence })).toEqual(ok);
    expect(await run(viewer, { action: "read", roomId: board, sequence: 3 })).toEqual(denied);
    expect(await view(viewer)).toMatchObject({ readThrough: 2, room: { unread: 0 } });
  });

  it("returns older pages in order with exclusive boundaries while new posts arrive", async () => {
    await db.execute(sql`INSERT INTO chat_message(room_id, sequence, author_id, github_id, nonce, body, created_at)
      SELECT ${board}, n, ${member.userId}, ${member.githubId}, gen_random_uuid(), 'Post', now() - interval '1 hour'
      FROM generate_series(1,54) n`);
    await db.update(chatRoom).set({ lastSequence: 54 }).where(eq(chatRoom.id, board));
    const current = await view(artist, board);
    expect(current?.before).toBe(5);
    expect(current?.messages).toHaveLength(50);
    expect((await view(artist, board, 55))?.messages).toEqual(current!.messages);
    expect(await view(artist, board, 56)).toBeNull();
    expect(await run(member, send(board, "Later"))).toEqual(ok);
    const older = await view(artist, board, current!.before!);
    expect(older?.before).toBeNull();
    expect([...older!.messages, ...current!.messages].map(entry => entry.sequence))
      .toEqual(Array.from({ length: 54 }, (_, index) => index + 1));
    expect((await view(artist, board, 55))?.messages).toEqual(current!.messages);
    expect((await view(artist))?.messages.at(-1)?.sequence).toBe(55);
  });

  it("counts new sends across rooms and preserves safe retries while throttled", async () => {
    await db.execute(sql`INSERT INTO chat_message(room_id, sequence, author_id, github_id, nonce, body)
      SELECT ${board}, n, ${owner.userId}, ${owner.githubId}, gen_random_uuid(), 'Recent' FROM generate_series(1,59) n`);
    await db.update(chatRoom).set({ lastSequence: 59 }).where(eq(chatRoom.id, board));
    const group = await open(owner, { action: "create", name: "Design", nonce: randomUUID() });
    const last = await groupSend(owner, group, "Last");
    expect(await run(owner, last)).toEqual(ok);
    expect(await run(owner, send(board, "Throttled"))).toEqual({ status: "limited" });
    expect(await run(owner, last)).toEqual(ok);
    expect((await view(owner, group))?.messages).toHaveLength(1);
    await db.execute(sql`UPDATE chat_message SET created_at = now() - interval '2 minutes' WHERE room_id = ${board}`);
    expect(await run(owner, send(board, "Next"))).toEqual(ok);
  });

  it("opens exactly one DM per pair and repository, even on simultaneous opposite requests", async () => {
    const direct = { action: "direct", userId: artist.userId } as const;
    const [roomId, reverse] = await Promise.all([open(member, direct), open(artist, { action: "direct", userId: member.userId })]);
    expect(reverse).toBe(roomId);
    const other = await connect();
    expect(await run(member, direct, other)).toEqual(denied);
    selectWorkspace(member, other);
    const otherId = await open(member, direct, other);
    expect(otherId).not.toBe(roomId);
    expect(await view(member, otherId)).toBeNull();
    expect(await run(member, send(roomId, "Wrong repository", artist.userId), other)).toEqual(denied);
    selectWorkspace(member, repo);
    expect(await run(member, send(roomId, "Unverified"))).toEqual(denied);
    expect(await run(member, send(roomId, "Wrong peer", manager.userId))).toEqual(denied);
    expect(await run(member, send(roomId, "Private", artist.userId))).toEqual(ok);
    const edit = { action: "edit", roomId, sequence: 1, version: 1, body: "Corrected", targetUserId: artist.userId } as const;
    unavailable = artist.userId;
    expect(await run(member, direct)).toEqual(conflict);
    expect(await run(member, edit)).toEqual(conflict);
    expect(await run(member, send(roomId, "Denied", artist.userId))).toEqual(conflict);
    expect(await run(manager, send(roomId, "Denied", artist.userId))).toEqual(denied);
    expect(await run(member, send(roomId, "Denied", randomUUID()))).toEqual(denied);
    unavailable = undefined;
    expect(await run(member, edit)).toEqual(ok);
    expect(await view(artist, roomId)).toMatchObject({ room: { unread: 1, name: "GitHub user 7103" },
      messages: [{ body: "Corrected", own: false }] });
    expect((await view(artist, roomId))?.members).toHaveLength(2);
    expect(await view(artist, roomId)).not.toHaveProperty("participationId");
    expect((await getBoard(member.headers, other, otherId))?.messages).toEqual([]);
    for (const observer of [owner, manager, viewer]) {
      expect((await view(observer))?.rooms).toHaveLength(1);
      expect(await view(observer, roomId)).toBeNull();
      expect(await run(observer, { action: "delete", roomId, sequence: 1, version: 2 })).toEqual(denied);
    }
  });

  it("requires an explicit group invitation and starts each membership after prior history, including edits", async () => {
    const create = { action: "create", name: "Design", nonce: randomUUID() } as const;
    const roomId = await open(member, create);
    expect(await open(member, create)).toBe(roomId);
    const invite = { action: "invite", roomId, userId: artist.userId } as const;
    expect(await run(member, send(roomId, "Missing participation"))).toEqual(conflict);
    expect(await run(member, await groupSend(member, roomId, "Old"))).toEqual(ok);
    expect(await run(owner, invite)).toEqual(denied);
    expect(await run(artist, { action: "accept", roomId })).toEqual(denied);
    unavailable = artist.userId;
    expect(await run(member, invite)).toEqual(conflict);
    expect(await run(owner, invite)).toEqual(denied);
    expect(await run(member, { ...invite, userId: randomUUID() })).toEqual(denied);
    unavailable = undefined;
    expect(await run(member, invite)).toEqual(ok);
    expect(await view(artist)).toMatchObject({ invitations: [{ roomId, name: "Design" }] });
    expect(await view(artist, roomId)).toBeNull();
    expect(await run(artist, { action: "accept", roomId })).toEqual({ ...ok, roomId });
    expect(await run(member, { action: "edit", roomId, body: "Still old", sequence: 1, version: 1 })).toEqual(ok);
    expect(await view(artist, roomId)).toMatchObject({ messages: [], room: { unread: 0 }, readThrough: 1, lead: false });
    expect(await view(artist, roomId, 1)).toBeNull();
    expect(await run(artist, { action: "rename", roomId, name: "Other" })).toEqual(denied);
    expect(await run(member, { action: "rename", roomId, name: "Review" })).toEqual(ok);
    expect(await run(artist, await groupSend(artist, roomId, "New"))).toEqual(ok);
    const unsent = await groupSend(artist, roomId, "Old draft");
    const download = { kind: "messages", roomId, participationId: unsent.participationId };
    expect(await readWorkspaceDownload(artist.headers, repo, { kind: "messages", roomId })).toBeNull();
    expect(await readWorkspaceDownload(artist.headers, repo, download)).toMatchObject({ conversation: "group", records: [{ body: "New" }] });
    const remove = { action: "remove", roomId, userId: artist.userId, expectedState: "joined" } as const;
    expect(await run(member, { ...remove, expectedState: "invited" })).toEqual(conflict);
    expect(await view(artist, roomId)).not.toBeNull();
    expect(await run(member, remove)).toEqual(ok);
    expect(await view(artist, roomId)).toBeNull();
    expect(await run(member, invite)).toEqual(ok);
    expect(await run(member, remove)).toEqual(conflict);
    expect(await run(artist, { action: "accept", roomId })).toMatchObject(ok);
    expect((await view(artist, roomId))?.participationId).not.toBe(unsent.participationId);
    expect(await readWorkspaceDownload(artist.headers, repo, download)).toBeNull();
    expect(await readWorkspaceDownload(artist.headers, repo, {
      ...download, participationId: (await view(artist, roomId))?.participationId,
    })).toMatchObject({ conversation: "group", records: [] });
    expect(await run(artist, unsent)).toEqual(conflict);
    expect(await run(artist, { action: "delete", roomId, sequence: 2, version: 1 })).toEqual(denied);
    expect((await view(artist, roomId))?.messages).toHaveLength(0);
    expect(await run(member, { ...invite, userId: manager.userId })).toEqual(ok);
    expect((await view(artist, roomId))?.invited).toEqual([]);
    expect((await view(member, roomId))?.invited).toMatchObject([{ userId: manager.userId }]);
    expect(await run(manager, { action: "decline", roomId })).toEqual(ok);
    expect(await run(member, { ...invite, userId: manager.userId })).toEqual(ok);
    expect(await run(member, { action: "leave", roomId })).toEqual(ok);
    expect(await view(artist, roomId)).toMatchObject({ lead: true, invited: [], room: { name: "Review" } });
    expect((await view(manager))?.invitations).toEqual([]);
    expect(await run(artist, { action: "leave", roomId })).toEqual(ok);
    expect(await db.select().from(chatRoom).where(eq(chatRoom.id, roomId))).toMatchObject([{ closed: true }]);
  }, 20_000);

  it("expires private access after workspace demotion and isolates a replacement connection", async () => {
    const direct = { action: "direct", userId: artist.userId } as const;
    const dm = await open(member, direct);
    const group = await open(member, { action: "create", name: "Private", nonce: randomUUID() });
    expect(await run(member, { action: "invite", roomId: group, userId: artist.userId })).toEqual(ok);
    expect(await run(member, send(dm, "Old private history", artist.userId))).toEqual(ok);
    const target = and(eq(membership.repositoryId, Number(repo)), eq(membership.userId, artist.userId));
    await db.update(membership).set({ role: "viewer" }).where(target);
    await db.update(membership).set({ role: "member" }).where(target);
    expect(await view(artist, dm)).toBeNull();
    expect(await view(member, dm)).toBeNull();
    expect(await db.select().from(chatParticipant).where(eq(chatParticipant.roomId, dm))).toEqual([]);
    expect((await view(artist))?.invitations).toEqual([]);
    const replacement = await open(member, direct);
    expect(replacement).not.toBe(dm);
    expect((await view(artist, replacement))?.messages).toHaveLength(0);
    await db.update(repository).set({ active: false }).where(eq(repository.id, Number(repo)));
    await db.update(repository).set({ active: true }).where(eq(repository.id, Number(repo)));
    expect(await view(member, replacement)).toBeNull();
    expect(await view(member)).toBeNull();
    const fresh = await view(owner);
    expect(fresh?.room.kind).toBe("board");
    expect(fresh?.room.id).not.toBe(board);
    const create = { action: "create", name: "Reconnected", nonce: randomUUID() } as const;
    expect(await run(owner, create)).toEqual(denied);
    owner.headers.set("x-nutshell-session", fresh!.sessionRef);
    expect(await run(owner, create)).toMatchObject(ok);
    await db.update(membership).set({ active: true }).where(and(
      eq(membership.repositoryId, Number(repo)), eq(membership.userId, member.userId)));
    expect((await view(member))?.room.id).toBe(fresh!.room.id);
    expect(await view(member, replacement)).toBeNull();
  });
});
