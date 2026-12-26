import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { accountCommandSchema, type AccountCommand, type AccountStatus } from "@nutshell/core/account-controls";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isConfiguredSecret } from "./github-app-settings.ts";
import { hasGitHubProof } from "./github-session-proof.ts";
import { accountEmailChallenge as challenge, user } from "./schema.ts";

type Actor = { userId: string; sessionId: string };
type EmailCommand = Extract<AccountCommand, { action: "send-link" | "verify-email" }>;
// Only the user and session that requested the address can redeem its link.
// Bind the normalized destination here so a confirmation accepts no user-supplied address.
function digest(secret: string, actor: Actor, email: string, token: string) {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["nutshell/address-link", actor.userId, actor.sessionId, email, token]))
    .digest("base64url");
}

export async function accountEmail(db: NodePgDatabase, actor: Actor, command: EmailCommand,
  secret: string, origin: string, send: (email: string, purpose: "address", url: string) => Promise<void>): Promise<AccountStatus> {
  const parsed = accountCommandSchema.safeParse(command);
  if (!parsed.success || (parsed.data.action !== "send-link" && parsed.data.action !== "verify-email")) return "invalid";
  if (!actor.userId || !actor.sessionId) return "denied";
  if (!isConfiguredSecret(secret, 32)) return "unavailable";
  const input = parsed.data;
  const host = URL.parse(origin);
  if (!host || host.origin !== origin || host.protocol !== "https:") return "unavailable";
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
        sessionId: challenge.sessionId, email: challenge.email, digest: challenge.digest,
        recent: sql<boolean>`${challenge.createdAt} > clock_timestamp() - interval '1 minute'`,
        expired: sql<boolean>`${challenge.expiresAt} <= clock_timestamp()`,
      }).from(challenge).where(mine).for("update");

      if (input.action === "send-link") {
        if (pending?.recent) return "limited";
        const { email } = input;
        const token = randomBytes(32).toString("base64url");
        const values = {
          sessionId: actor.sessionId, email, digest: digest(secret, actor, email, token),
          createdAt: sql`statement_timestamp()`, expiresAt: sql`statement_timestamp() + interval '5 minutes'`,
        };
        await tx.insert(challenge).values({ userId: actor.userId, ...values })
          .onConflictDoUpdate({ target: challenge.userId, set: values });
        try {
          await send(email, "address", origin + "/app/account#verify-address=" + token);
          return "sent";
        } catch {
          // Keep the cooldown, even after the mail provider loses its acknowledgement.
          await tx.update(challenge).set({ digest: randomBytes(32).toString("base64url") }).where(mine);
          return "unavailable";
        }
      }

      if (!pending || pending.sessionId !== actor.sessionId || pending.expired) return "invalid";
      const { email } = pending;
      const actual = Buffer.from(digest(secret, actor, email, input.token));
      const expected = Buffer.from(pending.digest);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return "invalid";

      // Consume the link even if a concurrent signup has just claimed the
      // destination. Never reveal the conflict before mailbox proof.
      await tx.delete(challenge).where(mine);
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
      return "ok";
    });
  } catch {
    return "unavailable";
  }
}
