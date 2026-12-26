import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { account, githubSessionProof, session } from "./schema.ts";

type Actor = { userId: string; sessionId: string };

function current(actor: Actor) {
  return and(eq(session.id, actor.sessionId), eq(session.userId, actor.userId),
    gt(session.expiresAt, sql`clock_timestamp()`), eq(account.providerId, "github"),
    isNotNull(account.accessToken), isNotNull(account.refreshToken));
}

export async function hasGitHubProof(db: NodePgDatabase, actor: Actor, lock = false) {
  const query = db.select({ id: githubSessionProof.sessionId }).from(session)
    .innerJoin(account, eq(account.userId, session.userId))
    .innerJoin(githubSessionProof, and(eq(githubSessionProof.sessionId, session.id),
      eq(githubSessionProof.accountRowId, account.id), eq(githubSessionProof.githubId, account.accountId)))
    .where(current(actor));
  const [row] = await (lock ? query.for("share") : query);
  return Boolean(row);
}

// Mint proof only on a newly rotated session after the confirmed identity has
// been saved. Neither a previous login nor possession of an email code suffices.
export async function bindGitHubProof(db: NodePgDatabase, actor: Actor, githubId: string) {
  return db.transaction(async tx => {
    const [row] = await tx.select({ id: account.id }).from(session)
      .innerJoin(account, eq(account.userId, session.userId))
      .where(and(current(actor), eq(account.accountId, githubId))).for("share");
    if (!row) return false;
    const result = await tx.insert(githubSessionProof)
      .values({ sessionId: actor.sessionId, accountRowId: row.id, githubId })
      .onConflictDoNothing().returning({ id: githubSessionProof.sessionId });
    return result.length === 1;
  });
}
