import { notificationCommandSchema, type NotificationCommand, type TaskInbox } from "@nutshell/core/task-notifications";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { sessionReference } from "./account-controls.ts";
import { loadConfig } from "./config.ts";
import { withLiveWorkspace, type RepositoryTransaction } from "./runtime.ts";
import { accountPreferences, taskNotification as alert, taskNotificationPreferences as preference, teamTask, user } from "./schema.ts";

type Scope = { tx: RepositoryTransaction; repositoryId: number; connectionEpoch: number; userId: string; sessionId: string };
const pageSize = 30;

function recipient({ repositoryId, connectionEpoch, userId }: Scope) {
  return { repositoryId, connectionEpoch, userId };
}

function mine(scope: Scope) {
  return and(eq(alert.userId, scope.userId), eq(alert.repositoryId, scope.repositoryId),
    eq(alert.connectionEpoch, scope.connectionEpoch), eq(alert.hidden, false));
}

async function preferences(scope: Scope) {
  const [row] = await scope.tx.select({ email: preference.email, reminders: preference.reminders })
    .from(preference).where(and(eq(preference.userId, scope.userId), eq(preference.repositoryId, scope.repositoryId),
      eq(preference.connectionEpoch, scope.connectionEpoch)));
  return row ?? { email: true, reminders: true };
}

async function unread(scope: Scope) {
  const [total] = await scope.tx.select({ n: count() }).from(alert).where(and(mine(scope), isNull(alert.readAt)));
  return total!.n;
}

function reference(scope: Scope) {
  return sessionReference(loadConfig().authSecret, scope, scope.sessionId);
}

export function countUnreadTasks(headers: Headers, repositoryId: string) {
  return withLiveWorkspace(headers, repositoryId, unread);
}

export async function getTaskInbox(headers: Headers, repositoryId: string, cursor?: string): Promise<TaskInbox | null> {
  if (cursor !== undefined && !z.uuid().safeParse(cursor).success) return null;
  return withLiveWorkspace(headers, repositoryId, async scope => {
    const { tx, repositoryName, userId } = scope;
    if (cursor) {
      const [anchor] = await tx.select({ id: alert.id }).from(alert).where(and(mine(scope), eq(alert.id, cursor)));
      if (!anchor) return null;
    }
    // Compare native PostgreSQL timestamps to keep their full precision on page boundaries.
    const before = cursor ? sql`(${alert.createdAt}, ${alert.id}) < (SELECT created_at, id FROM task_notification
      WHERE id = ${cursor} AND user_id = ${userId} AND repository_id = ${scope.repositoryId}
        AND connection_epoch = ${scope.connectionEpoch} AND NOT hidden)` : undefined;
    const rows = await tx.select({
      id: alert.id, kind: alert.kind, createdAt: alert.createdAt, readAt: alert.readAt,
      taskId: alert.taskId, title: teamTask.title, mail: alert.mail,
    }).from(alert).leftJoin(teamTask, and(eq(teamTask.repositoryId, alert.repositoryId),
      eq(teamTask.connectionEpoch, alert.connectionEpoch), eq(teamTask.id, alert.taskId)))
      .where(and(mine(scope), before)).orderBy(desc(alert.createdAt), desc(alert.id)).limit(pageSize + 1);
    const [person] = await tx.select({ emailVerified: user.emailVerified, timeZone: accountPreferences.timeZone })
      .from(user).leftJoin(accountPreferences, eq(accountPreferences.userId, user.id)).where(eq(user.id, userId));
    return {
      repositoryName, sessionRef: reference(scope), unread: await unread(scope), preferences: await preferences(scope),
      emailVerified: Boolean(person?.emailVerified), timeZone: person?.timeZone ?? "UTC",
      entries: rows.slice(0, pageSize).map(({ createdAt, readAt, ...entry }) =>
        ({ ...entry, createdAt: createdAt.toISOString(), read: !!readAt })),
      next: rows.length > pageSize ? rows[pageSize - 1]!.id : null,
    };
  });
}

export async function changeTaskInbox(headers: Headers, repositoryId: string, command: NotificationCommand) {
  const parsed = notificationCommandSchema.safeParse(command);
  if (!parsed.success || headers.get("origin") !== loadConfig().origin) return "denied";
  const input = parsed.data;
  return await withLiveWorkspace<"ok" | "denied" | "conflict">(headers, repositoryId, async scope => {
    if (headers.get("x-nutshell-session") !== reference(scope)) return "denied";
    const { tx } = scope;
    if (input.action === "preferences") {
      const settings = { email: input.email, reminders: input.reminders };
      await tx.insert(preference).values({ ...recipient(scope), ...settings }).onConflictDoUpdate({
        target: [preference.repositoryId, preference.connectionEpoch, preference.userId], set: settings,
      });
      if (!input.email || !input.reminders) {
        await tx.update(alert).set({ mail: "off" }).where(and(mine(scope),
          inArray(alert.mail, ["failed", "unverified", "queued"]),
          input.email ? inArray(alert.kind, ["due-soon", "overdue"]) : undefined));
      }
      return "ok";
    }
    if (input.action === "retry") {
      const prefs = await preferences(scope);
      const [profile] = await tx.select({ verified: user.emailVerified }).from(user).where(eq(user.id, scope.userId));
      if (!prefs.email || !profile?.verified) return "conflict";
      const [retried] = await tx.update(alert).set({ mail: "queued", attempts: 0, nextAttemptAt: sql`clock_timestamp()` })
        .where(and(mine(scope), eq(alert.id, input.id), inArray(alert.mail, ["failed", "unverified"]),
          prefs.reminders ? undefined : sql`${alert.kind} NOT IN ('due-soon','overdue')`)).returning({ id: alert.id });
      return retried ? "ok" : "conflict";
    }
    const [changed] = await tx.update(alert).set({ readAt: sql`coalesce(${alert.readAt},clock_timestamp())` })
      .where(and(mine(scope), input.action === "read" ? eq(alert.id, input.id) : isNull(alert.readAt)))
      .returning({ id: alert.id });
    return changed || input.action === "read-all" ? "ok" : "denied";
  }) ?? "denied";
}
