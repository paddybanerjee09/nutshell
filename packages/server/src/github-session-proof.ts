import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { account, githubSessionProof, session, user } from "./schema.ts";

type Actor = { userId: string; sessionId: string };
type Rotation = { accountRowId: string; previous: Actor | null };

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
// been saved. Neither a previous login nor a password or Google session suffices.
export async function bindGitHubProof(db: NodePgDatabase, actor: Actor, githubId: string, rotation?: Rotation) {
  return db.transaction(async tx => {
    // Serialize with unlink and revocation. The initiating session may have
    // disappeared while Better Auth was preparing the replacement.
    const previous = rotation?.previous;
    if (rotation) {
      const [person] = await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.userId)).for("update");
      if (!person) return false;
    }
    if (previous) {
      if (previous.userId !== actor.userId || previous.sessionId === actor.sessionId) return false;
      const [prior] = await tx.select({ id: session.id }).from(session)
        .where(and(eq(session.id, previous.sessionId), eq(session.userId, actor.userId),
          gt(session.expiresAt, sql`clock_timestamp()`))).for("update");
      if (!prior) return false;
    }
    const [row] = await tx.select({ id: account.id }).from(session)
      .innerJoin(account, eq(account.userId, session.userId))
      .where(and(current(actor), eq(account.accountId, githubId))).for("share");
    if (!row || (rotation && row.id !== rotation.accountRowId)) return false;
    const result = await tx.insert(githubSessionProof)
      .values({ sessionId: actor.sessionId, accountRowId: row.id, githubId })
      .onConflictDoNothing().returning({ id: githubSessionProof.sessionId });
    if (result.length !== 1) return false;
    if (previous) await tx.delete(session).where(eq(session.id, previous.sessionId));
    return true;
  });
}
