import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { and, desc, eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import { withLiveWorkspace } from "./runtime.ts";
import { accountPreferences, installation, membership, repository, taskNotification as alert, teamTask, user } from "./schema.ts";
import { changeTaskInbox, countUnreadTasks, getTaskInbox } from "./task-notifications.ts";

const origin = "https://127.0.0.1:3443";
const authSecret = randomBytes(32).toString("base64url");
vi.mock("./runtime.ts", () => ({ withLiveWorkspace: vi.fn() }));
vi.mock("./config.ts", async original => ({
  ...await original<typeof import("./config.ts")>(), loadConfig: () => ({ authSecret, origin }),
}));

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("task inbox in PostgreSQL", () => {
  const schema = "inbox_test_" + randomBytes(12).toString("hex");
  const userId = randomUUID();
  const other = randomUUID();
  const connectionEpoch = 2;
  const repositoryName = "test/notifications";
  const read = new Headers();
  let db: NodePgDatabase;
  let pool: pg.Pool;
  let created = false;
  let repositoryId = 200;
  let taskId: string;
  let repo: string;
  let sessionId: string;
  let authorized: boolean;
  let headers: Headers;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    await db.insert(user).values([userId, other].map(id => ({
      id, email: id + "@example.test", name: "Participant", emailVerified: true,
    })));
    await db.insert(accountPreferences).values({ userId, timeZone: "Asia/Kolkata" });
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  beforeEach(async () => {
    authorized = true;
    taskId = randomUUID();
    sessionId = randomUUID();
    repo = String(++repositoryId);
    await db.insert(installation).values({ id: repositoryId });
    await db.insert(repository).values({ id: repositoryId, installationId: repositoryId, name: repositoryName,
      description: "", connectionEpoch });
    await db.insert(membership).values({ repositoryId, githubId: "7101", userId, role: "member" });
    await db.insert(teamTask).values({ repositoryId, connectionEpoch, id: taskId, creatorId: other,
      assigneeId: userId, title: "Plan the review" });
    vi.mocked(withLiveWorkspace).mockImplementation(async (_headers, id, run) => {
      if (!authorized || id !== repo) return null;
      return db.transaction(tx => run({ tx, userId, sessionId, githubId: "7101", role: "member", repositoryId,
        installationId: repositoryId, connectionEpoch, repositoryName }, null));
    });
    const inbox = await getTaskInbox(read, repo);
    if (!inbox) throw new Error("Missing test inbox.");
    headers = new Headers({ origin, "x-nutshell-session": inbox.sessionRef });
  });

  async function add(fields: Partial<typeof alert.$inferInsert> = {}) {
    const [entry] = await db.insert(alert).values({
      repositoryId, connectionEpoch, userId, taskId, taskVersion: 1, kind: "assigned", ...fields,
    }).returning();
    return entry!.id;
  }

  async function stored(id: string) {
    const [row] = await db.select().from(alert).where(eq(alert.id, id));
    return row!;
  }

  it("pages through ties and sub-millisecond timestamps without skipping, repeating or revealing foreign anchors", async () => {
    await db.execute(sql`INSERT INTO task_notification(repository_id, connection_epoch, user_id, task_id, task_version, kind, created_at)
      SELECT ${repositoryId}, ${connectionEpoch}, ${userId}, ${taskId}, n, 'status',
        timestamptz '2026-01-01 00:00:00+00' + (n / 2) * interval '1 microsecond' FROM generate_series(1, 33) n`);
    const ordered = await db.select({ id: alert.id }).from(alert).where(eq(alert.repositoryId, repositoryId))
      .orderBy(desc(alert.createdAt), desc(alert.id));
    const foreign = await add({ userId: other });
    const previous = await add({ connectionEpoch: 1 });
    const first = await getTaskInbox(read, repo);
    expect(first).toMatchObject({ unread: 33, repositoryName, timeZone: "Asia/Kolkata", emailVerified: true,
      preferences: { email: true, reminders: true }, next: ordered[29]!.id });
    expect(first!.entries).toHaveLength(30);
    await add({ createdAt: new Date("2030-01-01T00:00:00Z") });
    const second = await getTaskInbox(read, repo, first!.next!);
    expect(second).toMatchObject({ unread: 34, next: null });
    expect([...first!.entries, ...second!.entries].map(entry => entry.id)).toEqual(ordered.map(entry => entry.id));
    for (const cursor of [foreign, previous, "not-a-uuid", randomUUID()]) {
      expect(await getTaskInbox(read, repo, cursor)).toBeNull();
    }
  });

  it("marks one or all visible alerts read only for this connection and user", async () => {
    const first = await add();
    const second = await add({ kind: "deadline" });
    const foreign = await add({ userId: other });
    const previous = await add({ connectionEpoch: 1 });
    expect(await countUnreadTasks(read, repo)).toBe(2);
    for (const id of [foreign, previous]) {
      expect(await changeTaskInbox(headers, repo, { action: "read", id })).toBe("denied");
    }
    expect(await changeTaskInbox(headers, repo, { action: "read", id: first })).toBe("ok");
    const readAt = (await stored(first)).readAt;
    expect(readAt).toBeInstanceOf(Date);
    expect(await countUnreadTasks(read, repo)).toBe(1);
    expect((await getTaskInbox(read, repo))?.entries.find(entry => entry.id === second)?.read).toBe(false);
    expect(await changeTaskInbox(headers, repo, { action: "read-all" })).toBe("ok");
    expect(await countUnreadTasks(read, repo)).toBe(0);
    expect((await stored(first)).readAt).toEqual(readAt);
    for (const id of [foreign, previous]) expect((await stored(id)).readAt).toBeNull();
  });

  it("requires the original session, same origin and a new access check for every operation", async () => {
    const id = await add();
    const command = { action: "read", id } as const;
    const crossOrigin = new Headers(headers);
    crossOrigin.set("origin", "https://other.example.test");
    expect(await changeTaskInbox(crossOrigin, repo, command)).toBe("denied");
    expect(await changeTaskInbox(new Headers({ origin }), repo, command)).toBe("denied");
    sessionId = randomUUID();
    expect(await changeTaskInbox(headers, repo, command)).toBe("denied");
    const current = await getTaskInbox(read, repo);
    expect(current!.sessionRef).not.toBe(headers.get("x-nutshell-session"));
    expect(current!.sessionRef).not.toContain(sessionId);
    headers.set("x-nutshell-session", current!.sessionRef);
    authorized = false;
    expect(await getTaskInbox(read, repo)).toBeNull();
    expect(await countUnreadTasks(read, repo)).toBeNull();
    expect(await changeTaskInbox(headers, repo, command)).toBe("denied");
    expect((await stored(id)).readAt).toBeNull();
  });

  it("preserves in-app notices and captured mail while disabling future delivery and pending reminders", async () => {
    const assigned = await add();
    const due = await add({ kind: "due-soon", mail: "failed", attempts: 5 });
    const captured = await add({ kind: "status", mail: "captured" });
    const foreign = await add({ userId: other });
    const previous = await add({ connectionEpoch: 1 });
    const settings = { action: "preferences", email: true, reminders: false } as const;
    expect(await changeTaskInbox(headers, repo, settings)).toBe("ok");
    expect((await stored(due)).mail).toBe("off");
    expect((await stored(assigned)).mail).toBe("queued");
    expect(await changeTaskInbox(headers, repo, { ...settings, email: false })).toBe("ok");
    expect(await getTaskInbox(read, repo)).toMatchObject({ unread: 3, preferences: { email: false, reminders: false } });
    expect((await stored(assigned)).mail).toBe("off");
    expect((await stored(captured)).mail).toBe("captured");
    expect(await changeTaskInbox(headers, repo, { ...settings, reminders: true })).toBe("ok");
    expect(await changeTaskInbox(headers, repo, { action: "retry", id: due })).toBe("conflict");
    for (const id of [foreign, previous]) expect((await stored(id)).mail).toBe("queued");
  });

  it("allows a single retry after address verification and only for the current recipient", async () => {
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, userId));
    const id = await add({ mail: "unverified", attempts: 2, nextAttemptAt: new Date("2040-01-01T00:00:00Z") });
    const retry = { action: "retry", id } as const;
    expect(await changeTaskInbox(headers, repo, retry)).toBe("conflict");
    expect((await getTaskInbox(read, repo))?.emailVerified).toBe(false);
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
    const responses = await Promise.all([changeTaskInbox(headers, repo, retry), changeTaskInbox(headers, repo, retry)]);
    expect(responses.sort()).toEqual(["conflict", "ok"]);
    const row = await stored(id);
    expect(row).toMatchObject({ mail: "queued", attempts: 0 });
    expect(row.nextAttemptAt.getTime()).toBeLessThan(Date.now() + 5_000);
    const foreign = await add({ userId: other, mail: "failed" });
    expect(await changeTaskInbox(headers, repo, { action: "retry", id: foreign })).toBe("conflict");
    expect((await stored(foreign)).mail).toBe("failed");
  });

  it("resolves live titles and permanently hides old receipts after loss and restoration of membership", async () => {
    const first = await add();
    expect((await getTaskInbox(read, repo))?.entries).toMatchObject([{ title: "Plan the review" }]);
    await db.delete(teamTask).where(eq(teamTask.id, taskId));
    const deleted = await add({ kind: "deleted" });
    expect((await getTaskInbox(read, repo))?.entries).toMatchObject([{ title: null }, { title: null }]);
    const target = and(eq(membership.repositoryId, repositoryId), eq(membership.userId, userId));
    await db.update(membership).set({ active: false }).where(target);
    await db.update(membership).set({ active: true }).where(target);
    expect(await getTaskInbox(read, repo)).toMatchObject({ entries: [], unread: 0 });
    expect(await countUnreadTasks(read, repo)).toBe(0);
    expect(await getTaskInbox(read, repo, deleted)).toBeNull();
    expect(await changeTaskInbox(headers, repo, { action: "read", id: first })).toBe("denied");
    expect(await stored(first)).toMatchObject({ hidden: true, readAt: null, mail: "cancelled" });
  });
});
