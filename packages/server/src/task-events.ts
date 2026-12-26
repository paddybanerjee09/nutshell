import type { TaskEventKind } from "@nutshell/core/task-notifications";
import { and, eq, inArray, isNotNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { RepositoryTransaction } from "./runtime.ts";
import {
  account, accountPreferences, githubRepositoryAssociation, installation, membership, repository,
  taskNotification as alert, taskNotificationPreferences as preferences, teamTask,
} from "./schema.ts";

type Task = typeof teamTask.$inferSelect;
type Event = { userId: string; kind: TaskEventKind };

function changes(actor: string, before: Task | null, after: Task | null): Event[] {
  const events: Event[] = [];
  const notify = (kind: TaskEventKind, task: Task) => {
    for (const userId of new Set([task.creatorId, task.assigneeId])) {
      if (userId && userId !== actor) events.push({ userId, kind });
    }
  };
  if (!after) {
    if (before) notify("deleted", before);
    return events;
  }
  if (before?.assigneeId !== after.assigneeId) {
    if (before?.assigneeId && before.assigneeId !== actor) events.push({ userId: before.assigneeId, kind: "unassigned" });
    if (after.assigneeId) events.push({ userId: after.assigneeId, kind: "assigned" });
  }
  if (before && before.deadline !== after.deadline) notify("deadline", after);
  if (before && (before.status !== after.status || before.blocker !== after.blocker)) {
    notify(after.status === "done" ? "completed" : after.status === "blocked" ? "blocked" : "status", after);
  }
  return events;
}

async function cancelStale(tx: RepositoryTransaction, before: Task, after: Task | null) {
  const stale: SQL[] = [];
  if (after) {
    if (before.assigneeId !== after.assigneeId) {
      stale.push(eq(alert.kind, "assigned"));
      if (after.assigneeId) stale.push(and(eq(alert.kind, "unassigned"), eq(alert.userId, after.assigneeId))!);
      if (before.assigneeId && before.assigneeId !== before.creatorId) stale.push(eq(alert.userId, before.assigneeId));
    }
    if (before.deadline !== after.deadline) stale.push(eq(alert.kind, "deadline"));
    if (before.status !== after.status || before.blocker !== after.blocker) {
      stale.push(inArray(alert.kind, ["status", "completed", "blocked"]));
    }
    if (before.scheduleVersion !== after.scheduleVersion || after.status === "done") {
      stale.push(inArray(alert.kind, ["due-soon", "overdue"]));
    }
    if (!stale.length) return;
  }
  // Reminder versions advance at most once per task edit. Only supersede
  // earlier versions, so replaying a change never cancels its own new mail.
  await tx.update(alert).set({ mail: "cancelled" }).where(and(
    eq(alert.repositoryId, before.repositoryId), eq(alert.connectionEpoch, before.connectionEpoch),
    eq(alert.taskId, before.id), inArray(alert.mail, ["queued", "failed", "unverified"]),
    after ? and(lt(alert.taskVersion, after.version), or(...stale)) : ne(alert.kind, "deleted"),
  ));
}

// The task write, inbox entry and delivery request commit or roll back together.
export async function recordTaskEvents(tx: RepositoryTransaction, actor: string, before: Task | null, after: Task | null) {
  const task = after ?? before;
  if (!task || task.connectionEpoch <= 0) return;
  if (before) await cancelStale(tx, before, after);
  const events = changes(actor, before, after);
  if (!events.length) return;

  const { repositoryId, connectionEpoch, id: taskId, version: taskVersion, deadline } = task;
  const recipients = await tx.select({ userId: membership.userId, email: preferences.email }).from(membership)
    .innerJoin(account, and(eq(account.userId, membership.userId), eq(account.providerId, "github"),
      eq(account.accountId, membership.githubId), isNotNull(account.accessToken), isNotNull(account.refreshToken)))
    .leftJoin(preferences, and(eq(preferences.userId, membership.userId),
      eq(preferences.repositoryId, repositoryId), eq(preferences.connectionEpoch, connectionEpoch)))
    .where(and(eq(membership.repositoryId, repositoryId), eq(membership.active, true), ne(membership.role, "viewer"),
      inArray(membership.userId, events.map(event => event.userId))))
    .for("share", { of: [membership, account] });
  const rows = recipients.flatMap(recipient => events.filter(event => event.userId === recipient.userId)
    .map(event => ({ ...event, taskId, taskVersion, repositoryId, connectionEpoch, deadline,
      mail: recipient.email === false ? "off" as const : "queued" as const })));
  if (rows.length) await tx.insert(alert).values(rows).onConflictDoNothing();
}

// Compare local calendar dates, including across daylight-saving transitions.
// The optional instant keeps clock-boundary tests independent of the machine clock.
export async function enqueueDue(db: NodePgDatabase, at?: Date): Promise<number> {
  return db.transaction(async tx => {
    await tx.execute(sql`select set_config('lock_timeout','4s',true), set_config('statement_timeout','8s',true)`);
    // Lock the task and current access rows in the qualifying query. Busy rows
    // can wait for the next poll. Exclude prior reminders before applying the
    // batch limit so older overdue tasks cannot starve newer deadlines.
    const result = await tx.execute(sql`
      WITH due AS (
        SELECT t.repository_id, t.connection_epoch, t.assignee_id, t.id, t.schedule_version,
          event.kind, t.deadline, CASE WHEN p.email IS FALSE THEN 'off' ELSE 'queued' END AS mail
        FROM ${teamTask} t
        JOIN ${repository} r ON r.id = t.repository_id AND r.active AND r.connection_epoch = t.connection_epoch
        JOIN ${githubRepositoryAssociation} g ON g.repository_id = r.id
        JOIN ${installation} i ON i.id = r.installation_id AND i.active
        JOIN ${membership} m ON m.repository_id = r.id AND m.user_id = t.assignee_id AND m.active AND m.role <> 'viewer'
        JOIN ${account} a ON a.user_id = m.user_id AND a.provider_id = 'github' AND a.account_id = m.github_id
          AND a.access_token IS NOT NULL AND a.refresh_token IS NOT NULL
        LEFT JOIN ${preferences} p ON p.user_id = m.user_id AND p.repository_id = r.id AND p.connection_epoch = t.connection_epoch
        LEFT JOIN ${accountPreferences} profile ON profile.user_id = m.user_id
        CROSS JOIN LATERAL (
          SELECT coalesce(${at?.toISOString() ?? null}::timestamptz, statement_timestamp())
            AT TIME ZONE coalesce(profile.time_zone, 'UTC') AS local_now
        ) clock
        CROSS JOIN LATERAL (
          SELECT CASE WHEN clock.local_now::date = t.deadline - 1 AND clock.local_now::time >= time '09:00' THEN 'due-soon'
            WHEN clock.local_now >= t.deadline + interval '1 day 9 hours' THEN 'overdue' END AS kind
        ) event
        WHERE t.connection_epoch > 0 AND t.status <> 'done' AND t.deadline IS NOT NULL
          AND t.assignee_id IS NOT NULL AND p.reminders IS NOT FALSE AND event.kind IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM ${alert} n WHERE n.repository_id = t.repository_id AND n.connection_epoch = t.connection_epoch
              AND n.user_id = t.assignee_id AND n.task_id = t.id AND n.task_version = t.schedule_version AND n.kind = event.kind
          )
        ORDER BY t.deadline, t.id LIMIT 100
        FOR UPDATE OF t SKIP LOCKED FOR SHARE OF r, g, i, m, a SKIP LOCKED
      )
      INSERT INTO ${alert} (repository_id, connection_epoch, user_id, task_id, task_version, kind, deadline, mail)
        SELECT * FROM due ON CONFLICT DO NOTHING
    `);
    return result.rowCount ?? 0;
  });
}
