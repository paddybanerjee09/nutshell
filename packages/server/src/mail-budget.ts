import { createHash, createHmac } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { hostedMailAttempt as attempt, user } from "./schema.ts";

export type MailPurpose = typeof attempt.$inferInsert.purpose;

export class MailDeferred extends Error {
  readonly seconds: number;
  constructor(seconds: number) {
    super("SMTP delivery deferred.");
    this.seconds = seconds;
  }
}

// Seconds until the Nth newest reservation expires, or NULL when below the limit.
// Rolling windows also protect accounts whose provider reset time differs from ours.
function waitFor(hours: number, limit: number, scope = sql`true`) {
  return sql`(select extract(epoch from reserved_at + ${hours} * interval '1 hour' - statement_timestamp())
    from hosted_mail_attempt where ${scope} and reserved_at > statement_timestamp() - ${hours} * interval '1 hour'
    order by reserved_at desc limit 1 offset ${limit - 1})`;
}

// Use the pool, never the caller's task/challenge transaction. SMTP can succeed
// even when that transaction rolls back or the web/worker process dies.
export async function reserveMail(db: NodePgDatabase, purpose: MailPurpose, email: string, key: string, message: string) {
  const task = purpose === "task";
  const recipientKey = createHmac("sha256", key).update("nutshell/mail/" + email).digest("hex");
  // A task's random event ID is stable even if the template changes. Account
  // messages include the specific one-use token. Store neither address nor URL.
  const deliveryKey = createHash("sha256").update(JSON.stringify([purpose, message])).digest("hex");
  return db.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '3s'`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('nutshell/hosted-mail', 0))`);
    if (task || purpose === "reset") {
      const [row] = await tx.select({ verified: user.emailVerified }).from(user)
        .where(eq(user.email, email));
      if (!row?.verified) throw new Error("Invalid recipient.");
    }
    const previous = await tx.select({ outcome: attempt.outcome }).from(attempt)
      .where(sql`${attempt.deliveryKey} = ${deliveryKey} and (${attempt.outcome} = 'accepted'
        or (${attempt.outcome} = 'pending' and ${attempt.reservedAt} > statement_timestamp() - interval '1 minute'))`);
    if (previous.some(row => row.outcome === "accepted")) return null;
    if (previous.length) throw new MailDeferred(60);

    const category = task ? sql`purpose = 'task'` : sql`purpose <> 'task'`;
    const perRecipient = sql`recipient_key = ${recipientKey} and ${category}`;
    const budget = await tx.execute(sql`select ceil(greatest(0,
      ${waitFor(24, 100)}, ${waitFor(744, 3000)},
      ${task ? waitFor(24, 80, category) : 0}, ${task ? waitFor(744, 2400, category) : 0},
      ${waitFor(1, task ? 10 : 4, perRecipient)}))::integer as seconds`);
    const seconds = budget.rows[0]?.seconds;
    if (typeof seconds !== "number") throw new Error("Mail budget unavailable.");
    if (seconds > 0) throw new MailDeferred(seconds);
    const [row] = await tx.insert(attempt).values({ purpose, deliveryKey, recipientKey }).returning({ id: attempt.id });
    return { deliveryKey, settle: async (outcome: "accepted" | "failed") => {
      await db.update(attempt).set({ outcome }).where(eq(attempt.id, row!.id));
    } };
  }, { isolationLevel: "read committed" });
}
