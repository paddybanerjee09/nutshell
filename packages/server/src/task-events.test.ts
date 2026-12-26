import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import {
  account, accountPreferences, githubRepositoryAssociation, installation, membership, repository,
  taskNotification as alert, taskNotificationPreferences as preferences, teamTask, user,
} from "./schema.ts";
import { enqueueDue } from "./task-events.ts";
import { withTeamAccess } from "./team-access.ts";
import { createTeamTask, deleteTeamTask, updateTeamTask, type TeamTask } from "./team-tasks.ts";

vi.mock("./team-access.ts", () => ({ withTeamAccess: vi.fn() }));

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("connected task events in PostgreSQL", () => {
  const schema = "task_events_test_" + randomBytes(12).toString("hex");
  let pool: pg.Pool;
  let db: NodePgDatabase;
  let created = false;
  const owner = randomUUID();
  const manager = randomUUID();
  const member = randomUUID();
  const viewer = randomUUID();
  let actor: string;
  let repositoryId = 100;
  const headers = new Headers();

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    for (const [index, id] of [owner, manager, member, viewer].entries()) {
      await db.insert(user).values({ id, name: "Recipient", email: id + "@example.test", emailVerified: true });
      await db.insert(account).values({ id: randomUUID(), userId: id, providerId: "github", accountId: String(7100 + index),
        accessToken: randomUUID(), refreshToken: randomUUID() });
    }
    await db.insert(accountPreferences).values({ userId: member, timeZone: "America/New_York" });
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  beforeEach(async () => {
    actor = owner;
    repositoryId++;
    await db.insert(installation).values({ id: repositoryId });
    await db.insert(repository).values({ id: repositoryId, installationId: repositoryId, name: "test/tasks", description: "" });
    await db.insert(githubRepositoryAssociation).values({ repositoryId, repositoryNodeId: randomUUID(), ownerId: 11 });
    for (const [index, userId] of [owner, manager, member, viewer].entries()) {
      const role = (["owner", "manager", "member", "viewer"] as const)[index]!;
      await db.insert(membership).values({ repositoryId, userId, role, githubId: String(7100 + index) });
    }
    // Only the provider/session boundary is controlled. Use the production
    // transaction, task service, optimistic writes, triggers and notification rows.
    vi.mocked(withTeamAccess).mockImplementation((_headers, _id, run, target) => db.transaction(tx => run({
      tx, repositoryId, installationId: repositoryId, connectionEpoch: 1, epoch: 1, userId: actor,
      canWrite: true, canConfigure: false, role: actor === owner ? "owner" : "manager", verifiedTarget: target ?? undefined,
    })));
  });

  afterEach(async () => {
    await db.update(installation).set({ active: false }).where(eq(installation.id, repositoryId));
  });

  async function create(assigneeId?: string | null, deadline?: string) {
    const result = await createTeamTask(headers, String(repositoryId), { title: "Plan", assigneeId, deadline });
    if (result.status !== "created") throw new Error("Expected a new task.");
    expect(result.task).not.toHaveProperty("scheduleVersion");
    return result.task;
  }

  async function edit(task: TeamTask, changes: Partial<TeamTask>) {
    const result = await updateTeamTask(headers, String(repositoryId), task.id, { version: task.version, changes });
    if (result.status !== "updated") throw new Error("Expected an updated task.");
    return result.task;
  }

  function inbox(task: TeamTask) {
    return db.select().from(alert).where(eq(alert.taskId, task.id)).orderBy(alert.taskVersion, alert.kind);
  }

  it("queues self-assignment once and keeps task writes atomic with their alerts", async () => {
    const task = await create();
    const changed = await edit(task, { deadline: "2027-01-01", status: "blocked", blocker: "Needs review" });
    expect(await updateTeamTask(headers, String(repositoryId), task.id, { version: 1, changes: { assigneeId: member } }))
      .toMatchObject({ status: "conflict" });
    expect(await inbox(task)).toMatchObject([{ userId: owner, taskVersion: 1, kind: "assigned", mail: "queued" }]);
    actor = manager;
    await edit(changed, { status: "done" });
    expect(await inbox(task)).toMatchObject([{ kind: "assigned" }, { userId: owner, taskVersion: 3, kind: "completed" }]);

    await pool.query("ALTER TABLE task_notification ADD CONSTRAINT reject_new_events CHECK (false) NOT VALID");
    try {
      await expect(create(member)).rejects.toThrow();
      expect(await db.select().from(teamTask).where(eq(teamTask.repositoryId, repositoryId))).toHaveLength(1);
    } finally {
      await pool.query("ALTER TABLE task_notification DROP CONSTRAINT reject_new_events");
    }
  });

  it("replaces stale mail, preserves the inbox and sends changes only to eligible recipients", async () => {
    await db.insert(preferences).values({ repositoryId, connectionEpoch: 1, userId: manager, email: false });
    const task = await create(member);
    await db.update(alert).set({ mail: "failed", nextAttemptAt: new Date("2040-01-01") }).where(eq(alert.taskId, task.id));
    const reassigned = await edit(task, { assigneeId: manager, deadline: "2027-04-11" });
    expect(await inbox(task)).toMatchObject([
      { kind: "assigned", userId: member, mail: "cancelled" },
      { kind: "assigned", userId: manager, mail: "off" },
      { kind: "deadline", userId: manager, mail: "off" },
      { kind: "unassigned", userId: member, mail: "queued" },
    ]);
    actor = manager;
    const blocked = await edit(reassigned, { status: "blocked", blocker: "Needs review" });
    const amended = await edit(blocked, { blocker: "Waiting on review" });
    const resumed = await edit(amended, { status: "in_progress" });
    expect((await inbox(task)).slice(4)).toMatchObject([
      { kind: "blocked", userId: owner, mail: "cancelled" },
      { kind: "blocked", userId: owner, mail: "cancelled" },
      { kind: "status", userId: owner, mail: "queued" },
    ]);
    expect(await deleteTeamTask(headers, String(repositoryId), task.id, { version: resumed.version })).toMatchObject({ status: "deleted" });
    expect((await inbox(task)).filter(entry => entry.mail === "queued")).toMatchObject([{ kind: "deleted", userId: owner }]);
  });

  it("uses the local day across DST, deduplicates concurrent polls and reschedules only for relevant changes", async () => {
    // March 8 starts daylight time in New York. 09:00 is 13:00 UTC.
    const task = await create(member, "2026-03-09");
    const at = new Date("2026-03-08T13:00:00Z");
    expect(await enqueueDue(db, new Date(at.valueOf() - 1))).toBe(0);
    expect((await Promise.all([enqueueDue(db, at), enqueueDue(db, at)])).sort()).toEqual([0, 1]);
    const renamed = await edit(task, { title: "Revised plan" });
    expect(await enqueueDue(db, at)).toBe(0);
    const moved = await edit(renamed, { deadline: "2026-03-10" });
    expect((await inbox(task)).find(entry => entry.kind === "due-soon")?.mail).toBe("cancelled");
    const restored = await edit(moved, { deadline: "2026-03-09" });
    expect(await enqueueDue(db, new Date("2026-03-09T04:00:00Z"))).toBe(0);
    expect(await enqueueDue(db, new Date("2026-03-10T12:59:59Z"))).toBe(0);
    expect(await enqueueDue(db, new Date("2026-03-10T13:00:00Z"))).toBe(1);
    const done = await edit(restored, { status: "done" });
    expect((await inbox(task)).find(entry => entry.kind === "overdue")?.mail).toBe("cancelled");
    const later = new Date("2026-03-12T02:00:00Z");
    expect(await enqueueDue(db, later)).toBe(0);
    const reopened = await edit(done, { status: "todo" });
    expect(await enqueueDue(db, later)).toBe(1);
    const movedAgain = await edit(reopened, { assigneeId: manager });
    expect(await enqueueDue(db, later)).toBe(1);
    expect((await inbox(task)).filter(entry => entry.kind === "overdue" && entry.mail === "queued"))
      .toMatchObject([{ userId: manager }]);
    await edit(movedAgain, { assigneeId: null });
    expect(await enqueueDue(db, later)).toBe(0);
  });

  it("skips locked tasks, inactive memberships, viewers, fixtures and disabled reminders", async () => {
    const task = await create(member, "2026-03-09");
    await db.insert(preferences).values({ repositoryId, connectionEpoch: 1, userId: manager, reminders: false });
    const base = { title: "Other", repositoryId, creatorId: owner, assigneeId: manager, deadline: "2026-03-09", connectionEpoch: 1 };
    await db.insert(teamTask).values([ { ...base, id: randomUUID() }, { ...base, id: randomUUID(), assigneeId: viewer },
      { ...base, id: randomUUID(), assigneeId: owner, connectionEpoch: 0 }, { ...base, id: randomUUID(), assigneeId: owner, connectionEpoch: 2 } ]);
    const instant = new Date("2026-03-08T14:00:00Z");
    await db.transaction(async tx => {
      await tx.select().from(teamTask).where(eq(teamTask.id, task.id)).for("update");
      expect(await enqueueDue(db, instant)).toBe(0);
    });
    expect(await enqueueDue(db, instant)).toBe(1);
    await db.update(membership).set({ active: false }).where(and(eq(membership.repositoryId, repositoryId), eq(membership.userId, member)));
    expect(await enqueueDue(db, new Date("2026-03-11T14:00:00Z"))).toBe(0);
    expect(await inbox(task)).toMatchObject([{ hidden: true, mail: "cancelled" }, { hidden: true, mail: "cancelled" }]);
  });

  it("keeps the overdue scan bounded and advances past deduplicated rows", async () => {
    await db.execute(sql`INSERT INTO team_task(id, repository_id, connection_epoch, title, creator_id, assignee_id, deadline)
      SELECT gen_random_uuid(), ${repositoryId}, 1, 'Plan', ${owner}, ${member}, date '2026-01-01' FROM generate_series(1, 101)`);
    const at = new Date("2026-01-06T13:00:00Z");
    expect(await enqueueDue(db, at)).toBe(100);
    expect(await enqueueDue(db, at)).toBe(1);
    expect(await enqueueDue(db, at)).toBe(0);
  });
});
