import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { TaskEventKind } from "@nutshell/core/task-notifications";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import { MailDeferred } from "./mail-budget.ts";
import {
  account, githubRepositoryAssociation, installation, membership, repository,
  taskNotification as alert, taskNotificationPreferences as preferences, teamTask, user,
} from "./schema.ts";
import { deliverNext } from "./task-delivery.ts";

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("task delivery in PostgreSQL", () => {
  const schema = "task_delivery_test_" + randomBytes(12).toString("hex");
  let pool: pg.Pool;
  let db: NodePgDatabase;
  let created = false;
  const creatorId = randomUUID();
  const deadline = "2000-01-01";
  const verify = vi.fn<Parameters<typeof deliverNext>[1]>();
  const send = vi.fn<NonNullable<Parameters<typeof deliverNext>[2]>>();
  let repositoryId = 8100;
  let userId: string;
  let taskId: string;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    await db.insert(user).values({ id: creatorId, name: "Creator", email: "creator@example.test", emailVerified: true });
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  beforeEach(async () => {
    verify.mockReset().mockResolvedValue("ready");
    send.mockReset().mockResolvedValue(undefined);
    repositoryId++;
    userId = randomUUID();
    taskId = randomUUID();
    const githubId = String(repositoryId + 100);
    await db.insert(user).values({ id: userId, name: "Member", email: userId + "@example.test", emailVerified: true });
    await db.insert(account).values({ id: randomUUID(), userId, providerId: "github", accountId: githubId,
      accessToken: randomUUID(), refreshToken: randomUUID() });
    await db.insert(installation).values({ id: repositoryId });
    await db.insert(repository).values({ id: repositoryId, installationId: repositoryId, name: "private/tasks", description: "" });
    await db.insert(githubRepositoryAssociation).values({ repositoryId, ownerId: 11, repositoryNodeId: "R_" + repositoryId });
    await db.insert(membership).values([
      { userId, githubId, repositoryId, role: "member" },
      { userId: creatorId, githubId: "10", repositoryId, role: "owner" },
    ]);
    await db.insert(teamTask).values({ id: taskId, repositoryId, connectionEpoch: 1, creatorId, assigneeId: userId,
      title: "Private task", description: "Private description", deadline });
  });

  afterEach(async () => {
    // The worker polls the whole queue, including entries left due by cancellation tests.
    await db.delete(alert).where(eq(alert.repositoryId, repositoryId));
  });

  async function queue(kind: TaskEventKind = "assigned") {
    const [entry] = await db.insert(alert).values({
      userId, repositoryId, connectionEpoch: 1, taskId, taskVersion: 1, deadline, kind,
    }).returning();
    return entry!;
  }

  async function state() {
    const rows = await db.select().from(alert).where(eq(alert.taskId, taskId));
    expect(rows).toHaveLength(1);
    return rows[0]!;
  }

  async function makeDue() {
    await db.update(alert).set({ nextAttemptAt: new Date(0) }).where(eq(alert.taskId, taskId));
  }

  it("prevents duplicate events and skips a concurrent claim while delivering only the authorized envelope", async () => {
    const entry = await queue();
    expect(await db.insert(alert).values({ ...entry, id: randomUUID() }).onConflictDoNothing().returning()).toHaveLength(0);
    // Run the second worker on another connection while the first holds the job lock.
    let concurrent: boolean | undefined;
    send.mockImplementationOnce(async () => { concurrent = await deliverNext(db, verify, send); });
    expect(await deliverNext(db, verify, send)).toBe(true);
    expect(concurrent).toBe(false);
    expect(await deliverNext(db, verify, send)).toBe(false);
    expect(verify).toHaveBeenCalledWith(userId, String(repositoryId + 100), {
      repositoryId, installationId: repositoryId, ownerId: 11, connectionEpoch: 1, repositoryNodeId: "R_" + repositoryId,
    });
    expect(send.mock.calls).toEqual([[{
      id: entry.id, kind: "assigned", email: userId + "@example.test", repositoryId: String(repositoryId), taskId,
    }]]);
    expect(await state()).toMatchObject({ mail: "captured", attempts: 1, readAt: null, hidden: false });
  });

  it("records provider acceptance once and keeps the independent inbox unread", async () => {
    await queue();
    send.mockResolvedValueOnce("accepted");
    expect(await deliverNext(db, verify, send)).toBe(true);
    expect(await state()).toMatchObject({ mail: "accepted", attempts: 1, readAt: null, hidden: false });
    expect(await deliverNext(db, verify, send)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("backs off and exhausts five attempts without duplicating the unread event or storing a transport error", async () => {
    const entry = await queue();
    send.mockRejectedValue(new Error("Private failure detail"));
    for (const [index, delay] of [5, 30, 120, 600].entries()) {
      const [clock] = await db.select({ start: sql<Date>`clock_timestamp()` }).from(alert).where(eq(alert.id, entry.id));
      expect(await deliverNext(db, verify, send)).toBe(true);
      const row = await state();
      expect(row).toMatchObject({ id: entry.id, mail: "queued", attempts: index + 1, readAt: null });
      expect(row.nextAttemptAt.valueOf()).toBeGreaterThanOrEqual(new Date(clock!.start).valueOf() + delay * 1000);
      expect(await deliverNext(db, verify, send)).toBe(false);
      await makeDue();
    }
    expect(await deliverNext(db, verify, send)).toBe(true);
    expect(await deliverNext(db, verify, send)).toBe(false);
    expect(send.mock.calls.map(([event]) => event.id)).toEqual(Array(5).fill(entry.id));
    expect(verify).toHaveBeenCalledTimes(5);
    const failed = await state();
    expect(failed).toMatchObject({ mail: "failed", attempts: 5, readAt: null, hidden: false });
    expect(JSON.stringify(failed)).not.toMatch(/Private failure detail|example\.test|Private task/u);
  });

  it("rechecks provider access after an outage and retries without sending on inconclusive results", async () => {
    await queue();
    verify.mockRejectedValueOnce(new Error("Provider offline")).mockResolvedValueOnce("unavailable").mockResolvedValueOnce("reauthorize");
    for (let attempts = 1; attempts <= 3; attempts++) {
      await deliverNext(db, verify, send);
      expect(await state()).toMatchObject({ mail: "queued", attempts });
      expect(send).not.toHaveBeenCalled();
      await makeDue();
    }
    await deliverNext(db, verify, send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await state()).toMatchObject({ mail: "captured", attempts: 4 });
  });

  it("does not disclose or retry a provider denial", async () => {
    await queue();
    verify.mockResolvedValueOnce("denied");
    await deliverNext(db, verify, send);
    expect(await state()).toMatchObject({ mail: "cancelled", attempts: 0 });
    expect(await deliverNext(db, verify, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("preserves an unread alert while quota is exhausted and rechecks access when the deferral ends", async () => {
    await queue();
    send.mockRejectedValueOnce(new MailDeferred(3600));
    const start = Date.now();
    await deliverNext(db, verify, send);
    const deferred = await state();
    expect(deferred).toMatchObject({ mail: "queued", attempts: 1, readAt: null, hidden: false });
    expect(deferred.nextAttemptAt.valueOf()).toBeGreaterThanOrEqual(start + 3599_000);
    expect(await deliverNext(db, verify, send)).toBe(false);
    await makeDue();
    verify.mockResolvedValueOnce("denied");
    await deliverNext(db, verify, send);
    expect(await state()).toMatchObject({ mail: "cancelled", readAt: null });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(["membership", "installation", "epoch", "owner", "account", "token"])(
    "rechecks %s after the provider call even if it reported success", async changed => {
      await queue();
      let retired: Awaited<ReturnType<typeof state>> | undefined;
      verify.mockImplementationOnce(async () => {
        if (changed === "membership") {
          await db.update(membership).set({ active: false }).where(eq(membership.userId, userId));
          await db.update(membership).set({ active: true }).where(eq(membership.userId, userId));
        } else if (changed === "installation") {
          await db.update(installation).set({ active: false }).where(eq(installation.id, repositoryId));
          // Retiring the whole installation must hide the notice before the worker resumes.
          retired = await state();
        } else if (changed === "epoch") {
          await db.update(repository).set({ connectionEpoch: 2 }).where(eq(repository.id, repositoryId));
        } else if (changed === "owner") {
          await db.update(githubRepositoryAssociation).set({ ownerId: 12 }).where(eq(githubRepositoryAssociation.repositoryId, repositoryId));
        } else if (changed === "account") {
          await db.update(account).set({ id: randomUUID() }).where(eq(account.userId, userId));
        } else {
          await db.update(account).set({ refreshToken: null }).where(eq(account.userId, userId));
        }
        return "ready";
      });
      await deliverNext(db, verify, send);
      if (changed === "installation") expect(retired).toMatchObject({ mail: "cancelled", attempts: 0, hidden: true });
      expect(await state()).toMatchObject({
        mail: "cancelled", attempts: 0, hidden: changed === "membership" || changed === "installation",
      });
      expect(await deliverNext(db, verify, send)).toBe(false);
      expect(send).not.toHaveBeenCalled();
    });

  it.each([false, true])("withholds mail from unverified or internal addresses (verified %s)", async emailVerified => {
    await queue();
    await db.update(user).set({ emailVerified, email: emailVerified ? "github-42@github.nutshell.invalid" : "reader@example.test" })
      .where(eq(user.id, userId));
    await deliverNext(db, verify, send);
    expect(await state()).toMatchObject({ mail: "unverified", attempts: 0, readAt: null, hidden: false });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["assigned", "deleted"] as const)("requires the current task state for %s when deletion overlaps authorization", async kind => {
    await queue(kind);
    verify.mockImplementationOnce(async () => {
      await db.delete(teamTask).where(eq(teamTask.id, taskId));
      return "ready";
    });
    await deliverNext(db, verify, send);
    expect(await state()).toMatchObject({ mail: kind === "deleted" ? "captured" : "cancelled" });
    expect(send).toHaveBeenCalledTimes(kind === "deleted" ? 1 : 0);
  });

  it.each(["assigned", "deadline", "overdue"] as const)("suppresses %s for a former assignee", async kind => {
    await queue(kind);
    verify.mockImplementationOnce(async () => {
      await db.update(teamTask).set({ assigneeId: creatorId }).where(eq(teamTask.id, taskId));
      return "ready";
    });
    await deliverNext(db, verify, send);
    expect(await state()).toMatchObject({ mail: "cancelled", attempts: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["completed", "rescheduled", "expired", "disabled", "current"])("rechecks %s reminders after an outage", async condition => {
    await queue(condition === "expired" ? "due-soon" : "overdue");
    const scope = eq(teamTask.id, taskId);
    if (condition === "completed") await db.update(teamTask).set({ status: "done" }).where(scope);
    if (condition === "rescheduled") {
      await db.update(teamTask).set({ deadline: "2000-01-02" }).where(scope);
      await db.update(teamTask).set({ deadline }).where(scope);
    }
    if (condition === "disabled") await db.insert(preferences).values({ repositoryId, userId, connectionEpoch: 1, reminders: false });
    await deliverNext(db, verify, send);
    const mail = condition === "current" ? "captured" : condition === "disabled" ? "off" : "cancelled";
    expect(await state()).toMatchObject({ mail });
    expect(send).toHaveBeenCalledTimes(condition === "current" ? 1 : 0);
  });

  it("keeps an aborted preflight available for the next worker and reports missing mail configuration", async () => {
    await queue();
    const controller = new AbortController();
    verify.mockImplementationOnce(async () => { controller.abort(); return "ready"; });
    expect(await deliverNext(db, verify, send, controller.signal)).toBe(false);
    expect(await state()).toMatchObject({ mail: "queued", attempts: 0 });
    expect(await deliverNext(db, verify)).toBe(true);
    expect(await state()).toMatchObject({ mail: "failed", attempts: 0, readAt: null });
    expect(send).not.toHaveBeenCalled();
  });
});
