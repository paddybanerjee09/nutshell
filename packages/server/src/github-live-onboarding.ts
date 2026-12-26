import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { validGitHubAppToken } from "./github-app-auth.ts";
import type { GitHubAppUserTokenResult } from "./github-app-auth-tokens.ts";
import { isGitHubRepositoryAdmin, type GitHubAppRepository, type GitHubRepositoryAccess } from "./github-app-repository.ts";
import { GitHubTransportError } from "./github-app-transport.ts";
import { hasGitHubProof } from "./github-session-proof.ts";
import { account, githubRepositoryAssociation, installation, membership, repository, session, user, workspaceAudit } from "./schema.ts";

type Actor = { userId: string; sessionId: string };
type LinkedAccount = { id: string; accountId: string };
type Transaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];
type GitHub = {
  getAccessToken: (userId: string) => Promise<GitHubAppUserTokenResult>;
  repository: Pick<GitHubAppRepository, "discoverConnections" | "verifyCurrentUserAccess">;
};
type Discovery = Awaited<ReturnType<GitHub["repository"]["discoverConnections"]>>;
type Unavailable = { status: "unavailable" | "reauthorize" };
type ConnectFailure = Unavailable | { status: "denied" | "conflict" };
type Candidate = Discovery["candidates"][number] & { reconnectEpoch?: number };
export type GitHubConnectionsResult = { status: "ready"; installationUrl: string; candidates: Candidate[] } | Unavailable;
export type ConnectGitHubRepositoryInput = { repositoryId: number; installationId: number };
export type ReconnectGitHubRepositoryInput = ConnectGitHubRepositoryInput & { connectionEpoch: number };
export type ConnectGitHubRepositoryResult = { status: "connected"; repositoryId: string } | ConnectFailure;

class ConnectionConflict extends Error {}

function positiveId(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function linkedGitHubAccounts(db: Pick<NodePgDatabase, "select">, userId: string) {
  return db.select({ id: account.id, accountId: account.accountId }).from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "github"))).limit(2);
}

async function confirmActor(tx: Transaction, actor: Actor, prior: LinkedAccount): Promise<"ready" | Unavailable["status"]> {
  // Lock in parent-before-child order. An OAuth link cannot insert another account for this user while committing.
  const [person] = await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.userId)).for("update");
  if (!person) return "unavailable";
  const [signedIn] = await tx.select({ id: session.id }).from(session)
    .where(and(eq(session.id, actor.sessionId), eq(session.userId, actor.userId), gt(session.expiresAt, sql`clock_timestamp()`)))
    .for("share");
  if (!signedIn) return "unavailable";

  const [linked, duplicate] = await linkedGitHubAccounts(tx, actor.userId).for("share");
  return linked?.id === prior.id && linked.accountId === prior.accountId && !duplicate ? "ready" : "reauthorize";
}

function providerFailure(error: unknown): ConnectFailure["status"] {
  if (error instanceof ConnectionConflict) return "conflict";
  if (error instanceof GitHubTransportError) {
    if (error.code === "unauthenticated") return "reauthorize";
    if (error.code === "forbidden" || error.code === "not_found") return "denied";
  }
  return "unavailable";
}

async function lockConnection(tx: Transaction, repositoryId: number) {
  const lease = await tx.execute<{ locked: boolean }>(sql`select pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(${`nutshell/live-connection/${repositoryId}`}, 0)) as locked`);
  if (lease.rows[0]?.locked !== true) throw new ConnectionConflict();
}

async function createInstallation(tx: Transaction, installationId: number) {
  const [created] = await tx.insert(installation).values({ id: installationId }).onConflictDoNothing().returning({ id: installation.id });
  if (created) return;
  const [current] = await tx.select({ active: installation.active }).from(installation)
    .where(eq(installation.id, installationId)).for("update");
  if (!current?.active) throw new ConnectionConflict();
}

async function persistConnection(tx: Transaction, access: GitHubRepositoryAccess, actor: Actor,
  previousEpoch: number | undefined): Promise<ConnectGitHubRepositoryResult> {
  const { id: repositoryId, installationId, ownerId, nodeId, owner, name } = access.identity;
  const githubId = String(access.userId);
  const connected = { status: "connected", repositoryId: String(repositoryId) } as const;

  const [appInstallation] = await tx.select({ active: installation.active }).from(installation)
    .where(eq(installation.id, installationId)).for("update");
  const [stored] = await tx.select({ active: repository.active, installationId: repository.installationId, epoch: repository.connectionEpoch })
    .from(repository).where(eq(repository.id, repositoryId)).for("update");
  if (stored?.epoch !== previousEpoch || appInstallation?.active === false) return { status: "conflict" };

  let connectionEpoch: number;
  if (stored) {
    const [association] = await tx.select({ ownerId: githubRepositoryAssociation.ownerId, nodeId: githubRepositoryAssociation.repositoryNodeId })
      .from(githubRepositoryAssociation).where(eq(githubRepositoryAssociation.repositoryId, repositoryId)).for("share");
    if (!stored.active || !appInstallation?.active || stored.installationId !== installationId ||
        association?.ownerId !== ownerId || association.nodeId !== nodeId) return { status: "conflict" };

    const member = and(eq(membership.userId, actor.userId), eq(membership.repositoryId, repositoryId));
    const [existing] = await tx.select({ active: membership.active, githubId: membership.githubId, role: membership.role })
      .from(membership).where(member).for("update");
    if (!existing?.active || existing.githubId !== githubId) return { status: "denied" };
    if (existing.role !== "viewer" || !isGitHubRepositoryAdmin(access)) return connected;

    // Only a verified, pre-existing member can initialize a legacy workspace.
    // Losing an established owner must never reopen this path.
    const [priorOwner] = await tx.select({ id: membership.userId }).from(membership)
      .where(and(eq(membership.repositoryId, repositoryId), eq(membership.role, "owner"))).limit(1);
    const [bootstrap] = await tx.select({ id: workspaceAudit.repositoryId }).from(workspaceAudit)
      .where(and(eq(workspaceAudit.repositoryId, repositoryId), eq(workspaceAudit.action, "bootstrap"))).limit(1);
    if (priorOwner || bootstrap) return connected;
    await tx.update(membership).set({ role: "owner" }).where(member);
    connectionEpoch = stored.epoch;
  } else {
    if (!isGitHubRepositoryAdmin(access)) return { status: "denied" };
    if (!appInstallation) await createInstallation(tx, installationId);
    const [created] = await tx.insert(repository).values({ id: repositoryId, installationId, name: `${owner}/${name}`, description: "" })
      .onConflictDoNothing().returning({ epoch: repository.connectionEpoch });
    if (!created) throw new ConnectionConflict();
    const [associated] = await tx.insert(githubRepositoryAssociation).values({ repositoryId, ownerId, repositoryNodeId: nodeId })
      .onConflictDoNothing().returning({ id: githubRepositoryAssociation.repositoryId });
    // Roll back a newly inserted installation/repository if another repository already has this node ID.
    if (!associated) throw new ConnectionConflict();

    const [added] = await tx.insert(membership).values({ userId: actor.userId, repositoryId, role: "owner", githubId }).onConflictDoNothing()
      .returning({ id: membership.repositoryId });
    if (!added) throw new ConnectionConflict();
    connectionEpoch = created.epoch;
  }
  await tx.insert(workspaceAudit).values({ repositoryId, connectionEpoch, action: "bootstrap",
    actorGithubId: githubId, targetGithubId: githubId, role: "owner" });
  return connected;
}

function ownedConnections(tx: Transaction, actor: Actor, githubId: string, ids: number[]) {
  return tx.select({
    id: repository.id, epoch: repository.connectionEpoch, installationId: repository.installationId,
    active: repository.active, installationActive: installation.active,
    ownerId: githubRepositoryAssociation.ownerId, nodeId: githubRepositoryAssociation.repositoryNodeId,
  }).from(repository)
    .innerJoin(installation, eq(installation.id, repository.installationId))
    .innerJoin(githubRepositoryAssociation, eq(githubRepositoryAssociation.repositoryId, repository.id))
    .innerJoin(membership, eq(membership.repositoryId, repository.id))
    .where(and(inArray(repository.id, ids),
      eq(membership.active, true), eq(membership.role, "owner"),
      eq(membership.userId, actor.userId), eq(membership.githubId, githubId)));
}

function needsReconnect(stored: { active: boolean; installationActive: boolean; installationId: number }, installationId: number) {
  // Manual sync can observe a replacement installation before any revocation arrives.
  return !stored.active || !stored.installationActive || stored.installationId !== installationId;
}

async function restoreConnection(tx: Transaction, access: GitHubRepositoryAccess, actor: Actor,
  prior: { epoch: number; installationId: number }): Promise<ConnectGitHubRepositoryResult> {
  const { id: repositoryId, installationId, ownerId, nodeId, owner, name } = access.identity;
  const githubId = String(access.userId);
  // Follow revocation's installation-before-repository lock order, including
  // a reinstall where both the old and replacement installations still exist.
  const installations = await tx.select().from(installation).where(inArray(installation.id, [prior.installationId, installationId]))
    .orderBy(asc(installation.id)).for("update");
  const [stored] = await ownedConnections(tx, actor, githubId, [repositoryId]).for("update");
  if (!stored || !needsReconnect(stored, installationId) || stored.epoch !== prior.epoch || stored.installationId !== prior.installationId ||
      stored.ownerId !== ownerId || stored.nodeId !== nodeId) return { status: "conflict" };

  const destination = installations.find(row => row.id === installationId);
  if (!destination) await createInstallation(tx, installationId);
  // Never revive a different account or a fixture through an installation
  // shared with the selected repository. Roll back any new installation too.
  const [unrelated] = await tx.select({ id: repository.id }).from(repository)
    .leftJoin(githubRepositoryAssociation, eq(githubRepositoryAssociation.repositoryId, repository.id))
    .where(and(eq(repository.installationId, installationId),
      or(isNull(githubRepositoryAssociation.repositoryId), ne(githubRepositoryAssociation.ownerId, ownerId)))).limit(1);
  if (unrelated) throw new ConnectionConflict();
  if (stored.active && stored.installationId !== installationId) {
    // Retire the selected workspace while it still belongs to the old installation.
    // Swapping IDs directly would bypass withdrawal of offers, credentials and mail.
    await tx.update(repository).set({ active: false }).where(eq(repository.id, repositoryId));
  }
  if (destination?.active === false) {
    // Installation revocation can leave repository.active true. Turn off
    // every such association before restoring the shared installation.
    await tx.update(repository).set({ active: false })
      .where(and(eq(repository.installationId, installationId), eq(repository.active, true)));
    await tx.update(installation).set({ active: true }).where(eq(installation.id, installationId));
  }
  // Membership predates connection epochs. Also retire grants left behind
  // by a revocation that occurred before the withdrawal trigger existed.
  await tx.update(membership).set({ active: false }).where(and(eq(membership.repositoryId, repositoryId),
    eq(membership.active, true), ne(membership.userId, actor.userId)));
  const [restored] = await tx.update(repository).set({ active: true, installationId, name: `${owner}/${name}`, description: "" })
    .where(eq(repository.id, repositoryId)).returning({ epoch: repository.connectionEpoch });
  if (!restored || restored.epoch <= prior.epoch) throw new ConnectionConflict();
  await tx.insert(workspaceAudit).values({ repositoryId, connectionEpoch: restored.epoch, action: "reconnect",
    actorGithubId: githubId, targetGithubId: githubId, role: "owner" });
  return { status: "connected", repositoryId: String(repositoryId) };
}

export function createGitHubLiveOnboarding(db: NodePgDatabase, github: GitHub, { requireProof = false } = {}) {
  async function credentials(actor: Actor) {
    if (requireProof && !await hasGitHubProof(db, actor)) return { status: "reauthorize" } as const;
    const [linked, duplicate] = await linkedGitHubAccounts(db, actor.userId);
    if (!linked || duplicate || !/^[1-9]\d{0,15}$/u.test(linked.accountId) || !positiveId(Number(linked.accountId))) {
      return { status: "reauthorize" } as const;
    }
    const token = await github.getAccessToken(actor.userId);
    if (token.status !== "ready") return { status: token.status };
    if (token.accountId !== linked.accountId || !validGitHubAppToken(token.accessToken, "access")) return { status: "reauthorize" } as const;
    return { status: "ready", linked, token: token.accessToken } as const;
  }

  function withCurrentActor<Result>(actor: Actor, linked: LinkedAccount, proceed: (tx: Transaction) => Promise<Result>): Promise<Result | Unavailable> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '5s'`);
      const status = await confirmActor(tx, actor, linked);
      if (status !== "ready") return { status };
      if (requireProof && !await hasGitHubProof(tx, actor, true)) return { status: "reauthorize" } as const;
      return proceed(tx);
    });
  }

  async function establish(actor: Actor, { repositoryId, installationId }: ConnectGitHubRepositoryInput,
    reconnect: { connectionEpoch: number } | null): Promise<ConnectGitHubRepositoryResult> {
    if (!positiveId(repositoryId) || !positiveId(installationId) ||
        (reconnect && (!positiveId(reconnect.connectionEpoch) || reconnect.connectionEpoch >= 2_147_483_647))) return { status: "denied" };
    try {
      const identity = await credentials(actor);
      if (identity.status !== "ready") return identity;
      const [previous] = await db.select({ epoch: repository.connectionEpoch, installationId: repository.installationId })
        .from(repository).where(eq(repository.id, repositoryId));
      const access = await github.repository.verifyCurrentUserAccess(identity.token, installationId, repositoryId);
      if (!access || access.canRead !== true || String(access.userId) !== identity.linked.accountId ||
          access.identity.id !== repositoryId || access.identity.installationId !== installationId ||
          (reconnect && !isGitHubRepositoryAdmin(access))) return { status: "denied" };
      return await withCurrentActor<ConnectGitHubRepositoryResult>(actor, identity.linked, async tx => {
        await lockConnection(tx, repositoryId);
        if (!reconnect) return persistConnection(tx, access, actor, previous?.epoch);
        if (!previous || previous.epoch !== reconnect.connectionEpoch) return { status: "conflict" };
        return restoreConnection(tx, access, actor, previous);
      });
    } catch (error) {
      return { status: providerFailure(error) };
    }
  }

  return {
    async list(actor: Actor): Promise<GitHubConnectionsResult> {
      try {
        const identity = await credentials(actor);
        if (identity.status !== "ready") return identity;
        const { userId, installationUrl, candidates } = await github.repository.discoverConnections(identity.token);
        if (String(userId) !== identity.linked.accountId) return { status: "reauthorize" };
        return await withCurrentActor(actor, identity.linked, async tx => {
          const rows = await ownedConnections(tx, actor, identity.linked.accountId, candidates.map(row => row.repositoryId));
          const owned = new Map(rows.map(row => [row.id, row]));
          const choices = candidates.map(row => {
            const stored = owned.get(row.repositoryId);
            return stored && needsReconnect(stored, row.installationId) ? { ...row, reconnectEpoch: stored.epoch } : row;
          });
          return { status: "ready", installationUrl, candidates: choices } as const;
        });
      } catch (error) {
        return { status: providerFailure(error) === "reauthorize" ? "reauthorize" : "unavailable" };
      }
    },

    connect(actor: Actor, input: ConnectGitHubRepositoryInput) {
      return establish(actor, input, null);
    },

    reconnect(actor: Actor, input: ReconnectGitHubRepositoryInput) {
      return establish(actor, input, { connectionEpoch: input.connectionEpoch });
    },
  };
}
