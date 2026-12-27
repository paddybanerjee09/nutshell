import { randomUUID } from "node:crypto";
import { symmetricEncrypt } from "better-auth/crypto";
import { and, eq, gt, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { validGitHubAppToken } from "./github-app-auth.ts";
import type { ConfirmedGitHubIdentity } from "./github-identity-flow.ts";
import { allowNewGitHubAccount, type Enrollment } from "./hosted-policy.ts";
import { account, session, user } from "./schema.ts";

type Actor = { userId: string; sessionId: string };
type Confirmation = { status: "ready"; userId: string; accountRowId: string } | { status: "conflict" | "unavailable" };
class BindingConflict extends Error {}

export async function confirmGitHubIdentity(db: NodePgDatabase, actor: Actor | null, identity: ConfirmedGitHubIdentity,
  key: Parameters<typeof symmetricEncrypt>[0]["key"], enrollment?: Enrollment): Promise<Confirmation> {
  try {
    const { githubId, login, tokens } = identity;
    if (actor !== null && (!actor.userId || !actor.sessionId) ||
        !/^[1-9]\d{0,15}$/u.test(githubId) || !Number.isSafeInteger(Number(githubId)) ||
        !/^[a-z\d][a-z\d_-]{0,99}$/iu.test(login) || tokens.tokenType !== "bearer" ||
        !validGitHubAppToken(tokens.accessToken, "access") || !validGitHubAppToken(tokens.refreshToken, "refresh") ||
        !(tokens.refreshTokenExpiresAt > tokens.accessTokenExpiresAt && tokens.accessTokenExpiresAt > new Date())) {
      return { status: "unavailable" };
    }
    const [accessToken, refreshToken] = await Promise.all([
      symmetricEncrypt({ key, data: tokens.accessToken }), symmetricEncrypt({ key, data: tokens.refreshToken }),
    ]);
    const credentials = {
      accessToken, refreshToken, accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt, scope: tokens.scopes.join(",") || null,
      idToken: null, updatedAt: sql`clock_timestamp()`,
    };

    return await db.transaction<Confirmation>(async (tx) => {
      // Serialize first claims even before an account row exists. Lock the user
      // before its account, in the same order as GitHub access revocation.
      await tx.execute(sql`SELECT pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(${"nutshell/github-identity/" + githubId}, 0))`);
      const provider = eq(account.providerId, "github");
      const target = eq(account.accountId, githubId);
      const [known] = await tx.select({ userId: account.userId }).from(account).where(and(provider, target)).limit(1);
      const userId = actor?.userId ?? known?.userId ?? randomUUID();
      if (actor || known) {
        const [owner] = await tx.select({ verified: user.emailVerified }).from(user).where(eq(user.id, userId)).for("update");
        if (!owner) return { status: "unavailable" };
        const [bound, duplicate] = await tx.select({ id: account.id, userId: account.userId, githubId: account.accountId })
          .from(account).where(and(provider, or(target, eq(account.userId, userId)))).limit(2).for("update");
        if (actor) {
          const [current] = await tx.select({ id: session.id }).from(session)
            .where(and(eq(session.userId, userId), eq(session.id, actor.sessionId), gt(session.expiresAt, sql`clock_timestamp()`)))
            .for("share");
          if (!current) return { status: "unavailable" };
        }
        if (duplicate || (bound && (bound.userId !== userId || bound.githubId !== githubId))) return { status: "conflict" };
        // A concurrent unlink or replacement can complete during provider verification.
        if (actor && (bound?.id ?? null) !== identity.expectedAccountRowId) return { status: "unavailable" };
        if (bound) {
          await tx.update(account).set(credentials).where(eq(account.id, bound.id));
          return { status: "ready", userId, accountRowId: bound.id };
        }
        if (known || !actor || !owner.verified) return { status: "unavailable" };
      } else {
        if (!allowNewGitHubAccount(enrollment, githubId)) return { status: "unavailable" };
        // A GitHub handle and email are never account lookup keys, even on first sign-in.
        const [created] = await tx.insert(user).values({
          id: userId, email: "github-" + githubId + "@github.nutshell.invalid", emailVerified: false, name: login,
        }).onConflictDoNothing().returning({ id: user.id });
        if (!created) return { status: "conflict" };
      }
      const [linked] = await tx.insert(account).values({
        id: randomUUID(), userId, providerId: "github", accountId: githubId, ...credentials,
      }).onConflictDoNothing().returning({ id: account.id });
      if (!linked) throw new BindingConflict(); // Roll back any newly inserted user as well.
      return { status: "ready", userId, accountRowId: linked.id };
    });
  } catch (error) {
    return { status: error instanceof BindingConflict ? "conflict" : "unavailable" };
  }
}
