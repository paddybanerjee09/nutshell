import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { accountCommandSchema, type AccountCommand, type AccountStatus } from "@nutshell/core/account-controls";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isConfiguredSecret } from "./github-app-settings.ts";
import { hasGitHubProof } from "./github-session-proof.ts";
import { accountEmailChallenge as challenge, user } from "./schema.ts";

type Actor = { userId: string; sessionId: string };
type EmailCommand = Extract<AccountCommand, { action: "send-code" | "verify-email" }>;
const maxAttempts = 3;

// These codes cannot complete a Better Auth sign-in. Each digest belongs to
// one user, proven session, destination and operation.
function digest(secret: string, actor: Actor, email: string, code: string) {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["nutshell/verify-email", actor.userId, actor.sessionId, email, code]))
    .digest("base64url");
}

export async function accountEmail(db: NodePgDatabase, actor: Actor, command: EmailCommand,
  secret: string, send: (email: string, code: string) => Promise<void>): Promise<AccountStatus> {
  const parsed = accountCommandSchema.safeParse(command);
  if (!parsed.success || (parsed.data.action !== "send-code" && parsed.data.action !== "verify-email")) return "invalid";
  if (!actor.userId || !actor.sessionId) return "denied";
  if (!isConfiguredSecret(secret, 32)) return "unavailable";
  const input = parsed.data;
  const { email } = input;
  const mine = eq(challenge.userId, actor.userId);
  const owner = eq(user.id, actor.userId);
  try {
    return await db.transaction<AccountStatus>(async tx => {
      await tx.execute(sql`select set_config('statement_timeout','8s',true), set_config('lock_timeout','4s',true)`);
      // Serialize sends and attempts with identity changes, in the same lock
      // order as GitHub confirmation. Proof includes the live session check.
      const [profile] = await tx.select({ email: user.email, verified: user.emailVerified })
        .from(user).where(owner).for("update");
      if (!profile || profile.verified || !/^github-[1-9]\d{0,15}@github\.nutshell\.invalid$/u.test(profile.email)
          || !await hasGitHubProof(tx, actor, true)) return "denied";
      const [pending] = await tx.select({
        sessionId: challenge.sessionId, email: challenge.email, digest: challenge.digest, attempts: challenge.attempts,
        recent: sql<boolean>`${challenge.createdAt} > clock_timestamp() - interval '1 minute'`,
        expired: sql<boolean>`${challenge.expiresAt} <= clock_timestamp()`,
      }).from(challenge).where(mine).for("update");

      if (input.action === "send-code") {
        if (pending?.recent) return "limited";
        let code: string;
        do {
          code = randomInt(1_000_000).toString().padStart(6, "0");
        } while (pending && digest(secret, actor, email, code) === pending.digest);
        const values = {
          sessionId: actor.sessionId, email, digest: digest(secret, actor, email, code), attempts: 0,
          createdAt: sql`statement_timestamp()`, expiresAt: sql`statement_timestamp() + interval '5 minutes'`,
        };
        await tx.insert(challenge).values({ userId: actor.userId, ...values })
          .onConflictDoUpdate({ target: challenge.userId, set: values });
        try {
          await send(email, code);
          return "sent";
        } catch {
          // A failed acknowledgement can follow a successful local capture.
          // Disable that code while retaining the per-user resend limit.
          await tx.update(challenge).set({ attempts: maxAttempts }).where(mine);
          return "unavailable";
        }
      }

      if (!pending || pending.sessionId !== actor.sessionId || pending.email !== email || pending.expired) return "invalid";
      if (pending.attempts >= maxAttempts) return "limited";
      const actual = Buffer.from(digest(secret, actor, email, input.code));
      const expected = Buffer.from(pending.digest);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        const attempts = pending.attempts + 1;
        await tx.update(challenge).set({ attempts }).where(mine);
        return attempts === maxAttempts ? "limited" : "invalid";
      }

      // Disclose a collision only after proof of the destination. The unique
      // index also covers a concurrent independent signup. A savepoint lets
      // us consume this challenge even if that signup wins the race.
      await tx.update(challenge).set({ attempts: maxAttempts }).where(mine);
      const [claimed] = await tx.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${email}`).limit(1);
      if (claimed) return "conflict";
      try {
        await tx.transaction(async savepoint => {
          await savepoint.update(user).set({ email, emailVerified: true, updatedAt: sql`clock_timestamp()` }).where(owner);
        });
      } catch (error) {
        const cause = error instanceof Error ? error.cause : undefined;
        if (cause instanceof Error && "code" in cause && cause.code === "23505") return "conflict";
        throw error;
      }
      await tx.delete(challenge).where(mine);
      return "ok";
    });
  } catch {
    return "unavailable";
  }
}
