import { and, asc, eq, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { MailDeferred } from "./mail-budget.ts";
import { getTaskDeliveryRuntime, type RepositoryTransaction } from "./runtime.ts";
import { account, accountPreferences, githubRepositoryAssociation, installation, membership, repository,
  taskNotification as alert, taskNotificationPreferences as preference, teamTask, user } from "./schema.ts";
import { enqueueDue } from "./task-events.ts";
import { sendTaskMail } from "./task-mail.ts";

type Job = typeof alert.$inferSelect;
type Task = typeof teamTask.$inferSelect;
type Verify = ReturnType<typeof getTaskDeliveryRuntime>["verify"];
type Sender = (payload: Parameters<typeof sendTaskMail>[1]) => Promise<void | "accepted">;
const delays = [5, 30, 120, 600];

function recipient(db: NodePgDatabase, job: Job) {
  return db.select({
    repositoryId: repository.id, connectionEpoch: repository.connectionEpoch, installationId: installation.id,
    ownerId: githubRepositoryAssociation.ownerId, repositoryNodeId: githubRepositoryAssociation.repositoryNodeId,
    githubId: account.accountId, accountRow: account.id,
  }).from(repository).innerJoin(installation, eq(installation.id, repository.installationId))
    .innerJoin(githubRepositoryAssociation, eq(githubRepositoryAssociation.repositoryId, repository.id))
    .innerJoin(membership, eq(membership.repositoryId, repository.id))
    .innerJoin(account, and(eq(account.userId, membership.userId), eq(account.accountId, membership.githubId)))
    .where(and(eq(repository.id, job.repositoryId), eq(repository.connectionEpoch, job.connectionEpoch),
      eq(installation.active, true), eq(repository.active, true), eq(membership.active, true),
      ne(membership.role, "viewer"), eq(membership.userId, job.userId), eq(account.providerId, "github"),
      isNotNull(account.accessToken), isNotNull(account.refreshToken)));
}

async function preflight(db: NodePgDatabase, job: Job, verify: Verify) {
  const [local] = await recipient(db, job);
  if (!local) return { status: "denied" as const };
  const { githubId, accountRow, ...association } = local;
  try {
    const status = await verify(job.userId, githubId, association);
    return { status, accountRow, association, githubId };
  } catch { return { status: "unavailable" as const }; }
}

// Do not send an out-of-date reminder after an outage or time zone change.
async function stillApplies(tx: RepositoryTransaction, job: Job, task: Task | undefined, timeZone: string) {
  if (!task) return job.kind === "deleted";
  const assigned = task.assigneeId === job.userId;
  switch (job.kind) {
    case "assigned": return assigned;
    case "unassigned": return !assigned;
    case "deleted": return false;
    case "due-soon": case "overdue": {
      if (!assigned || task.status === "done" || !task.deadline || job.deadline !== task.deadline ||
          task.scheduleVersion !== job.taskVersion) return false;
      const result = await tx.execute(sql`SELECT CASE WHEN ${job.kind} = 'due-soon'
        THEN local_now::date = ${task.deadline}::date - 1 AND local_now::time >= time '09:00'
        ELSE local_now >= ${task.deadline}::date + interval '1 day 9 hours' END AS eligible
        FROM (SELECT statement_timestamp() AT TIME ZONE ${timeZone} AS local_now) clock`);
      return result.rows[0]?.eligible === true;
    }
    default:
      if (!assigned && task.creatorId !== job.userId) return false;
      if (job.kind === "deadline") return task.deadline === job.deadline;
      if (job.kind === "completed") return task.status === "done";
      if (job.kind === "blocked") return task.status === "blocked";
      return task.status === "todo" || task.status === "in_progress";
  }
}

const pending = () => and(eq(alert.mail, "queued"), eq(alert.hidden, false), lte(alert.nextAttemptAt, sql`clock_timestamp()`));

export async function deliverNext(db: NodePgDatabase, verify: Verify, send?: Sender, signal?: AbortSignal) {
  if (signal?.aborted) return false;
  const [job] = await db.select().from(alert).where(pending()).orderBy(asc(alert.nextAttemptAt), asc(alert.id)).limit(1);
  if (!job) return false;
  // Network authorization runs outside the transaction. Pin the exact recipient
  // and current task before claiming the event, in task-write lock order.
  const access = await preflight(db, job, verify);
  if (signal?.aborted) return false;
  return db.transaction(async tx => {
    await tx.execute(sql`select set_config('statement_timeout','8s',true), set_config('lock_timeout','4s',true)`);
    const [person] = await tx.select({ email: user.email, verified: user.emailVerified }).from(user)
      .where(eq(user.id, job.userId)).for("share");
    const [local] = await recipient(tx, job).for("share");
    const [task] = await tx.select().from(teamTask).where(and(eq(teamTask.id, job.taskId),
      eq(teamTask.repositoryId, job.repositoryId), eq(teamTask.connectionEpoch, job.connectionEpoch))).for("share");
    const [locked] = await tx.select().from(alert).where(and(eq(alert.id, job.id), pending()))
      .for("update", { skipLocked: true });
    if (!locked || signal?.aborted) return false;
    const finish = async (mail: Job["mail"], attempts = locked.attempts, seconds = 0) => {
      await tx.update(alert).set({ mail, attempts, nextAttemptAt: sql`clock_timestamp() + ${seconds} * interval '1 second'` })
        .where(eq(alert.id, locked.id));
      return true;
    };
    const retry = (wait = 0) => {
      const delay = delays[locked.attempts];
      return delay === undefined ? finish("failed", delays.length + 1) : finish("queued", locked.attempts + 1, Math.max(delay, wait));
    };
    if (!local || access.status === "denied") return finish("cancelled");
    const [prefs] = await tx.select().from(preference).where(and(eq(preference.repositoryId, job.repositoryId),
      eq(preference.connectionEpoch, job.connectionEpoch), eq(preference.userId, job.userId)));
    if (prefs?.email === false || (prefs?.reminders === false && ["due-soon", "overdue"].includes(job.kind))) return finish("off");
    if (!person?.verified || person.email.toLowerCase().endsWith("@github.nutshell.invalid")) return finish("unverified");
    if (access.status !== "ready") return retry();
    if (local.accountRow !== access.accountRow || local.githubId !== access.githubId ||
        local.ownerId !== access.association.ownerId || local.repositoryNodeId !== access.association.repositoryNodeId ||
        local.installationId !== access.association.installationId) return finish("cancelled");
    const [profile] = await tx.select().from(accountPreferences).where(eq(accountPreferences.userId, job.userId));
    if (!await stillApplies(tx, locked, task, profile?.timeZone ?? "UTC")) return finish("cancelled");
    if (!send) return finish("failed");
    try {
      const outcome = await send({ id: job.id, kind: job.kind, email: person.email, taskId: job.taskId, repositoryId: String(job.repositoryId) });
      return finish(outcome === "accepted" ? "accepted" : "captured", locked.attempts + 1);
    } catch (error) { return retry(error instanceof MailDeferred ? error.seconds : 0); }
  });
}

export function createTaskProcessor() {
  const { db, verify, mail } = getTaskDeliveryRuntime();
  let scanAt = 0;
  return async (signal: AbortSignal) => {
    if (signal.aborted) return false;
    if (Date.now() >= scanAt) {
      scanAt = Date.now() + 60_000;
      if (await enqueueDue(db) === 100) scanAt = 0;
    }
    return deliverNext(db, verify, mail && (input => sendTaskMail(mail, input, db)), signal);
  };
}
