import {
  canInWorkspace, workspaceCommandSchema, type WorkspaceAccess, type WorkspaceCommand, type WorkspaceInvite,
  type WorkspaceResult, type WorkspaceRole,
} from "@nutshell/core/workspace-access";
import { and, eq, gt, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { GitHubLiveAssociation } from "./github-live-access.ts";
import { hasGitHubProof } from "./github-session-proof.ts";
import {
  account, githubRepositoryAssociation, installation, membership, repository, session,
  user, workspaceAudit, workspaceOffer,
} from "./schema.ts";

type Transaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];
type Offer = typeof workspaceOffer.$inferSelect;

// The runtime obtains these facts from the current request's provider check, never the browser.
export type WorkspaceActor = {
  userId: string;
  sessionId: string;
  accountRowId: string;
  githubId: string;
  admin: boolean;
  requireProof: boolean;
  association: GitHubLiveAssociation;
};

type VerifiedRecipient = Pick<WorkspaceActor, "userId" | "accountRowId">;

function offerScope({ association }: WorkspaceActor) {
  return and(eq(workspaceOffer.repositoryId, association.repositoryId), eq(workspaceOffer.connectionEpoch, association.connectionEpoch));
}

function activeMember(repositoryId: number, githubId: string) {
  return and(eq(membership.repositoryId, repositoryId), eq(membership.githubId, githubId), eq(membership.active, true));
}

function currentIssuer() {
  return and(eq(membership.repositoryId, workspaceOffer.repositoryId), eq(membership.githubId, workspaceOffer.issuerGithubId),
    eq(membership.active, true), eq(membership.role, "owner"));
}

// Serialize changes on the repository, including for recipients who have no membership row yet.
// Match the lock order of connection, account revocation and installation revocation.
async function lockScope(tx: Transaction, actor: WorkspaceActor, write: boolean,
  recipient?: VerifiedRecipient & { githubId: string }) {
  const { repositoryId, installationId, connectionEpoch, ownerId, repositoryNodeId } = actor.association;
  await tx.execute(sql`select set_config('lock_timeout', '4s', true), set_config('statement_timeout', '5s', true)`);
  const [person] = await tx.select({ id: user.id }).from(user).where(eq(user.id, actor.userId)).for("share");
  if (!person) return false;
  if (recipient) {
    // Unlink locks the GitHub account before repositories and deletes its
    // offers. A later relink must never inherit an in-flight invitation.
    const [binding] = await tx.select({ id: account.id }).from(account)
      .where(and(eq(account.id, recipient.accountRowId), eq(account.userId, recipient.userId),
        eq(account.providerId, "github"), eq(account.accountId, recipient.githubId),
        isNotNull(account.accessToken), isNotNull(account.refreshToken))).for("share");
    if (!binding) return false;
  }
  const [installed] = await tx.select({ id: installation.id }).from(installation)
    .where(and(eq(installation.id, installationId), eq(installation.active, true))).for("share");
  if (!installed) return false;
  const [connected] = await tx.select({ id: repository.id }).from(repository)
    .innerJoin(githubRepositoryAssociation, eq(githubRepositoryAssociation.repositoryId, repository.id))
    .where(and(eq(repository.id, repositoryId), eq(repository.installationId, installationId), eq(repository.active, true),
      eq(repository.connectionEpoch, connectionEpoch), eq(githubRepositoryAssociation.ownerId, ownerId),
      eq(githubRepositoryAssociation.repositoryNodeId, repositoryNodeId))).for(write ? "update" : "share");
  if (!connected) return false;

  const [linked] = await tx.select({ id: account.id }).from(session)
    .innerJoin(account, eq(account.userId, session.userId))
    .where(and(eq(session.id, actor.sessionId), eq(session.userId, actor.userId), gt(session.expiresAt, sql`clock_timestamp()`),
      eq(account.providerId, "github"), eq(account.accountId, actor.githubId), eq(account.id, actor.accountRowId))).for("share");
  return Boolean(linked) && (!actor.requireProof || await hasGitHubProof(tx, actor, true));
}

async function actorRole(tx: Transaction, actor: WorkspaceActor) {
  const [row] = await tx.select({ role: membership.role }).from(membership)
    .where(and(activeMember(actor.association.repositoryId, actor.githubId), eq(membership.userId, actor.userId))).for("share");
  return row?.role;
}

function invitation(offer: Offer): WorkspaceInvite {
  const { id, githubId, role, expiresAt } = offer;
  if (role === "owner") throw new Error("A transfer cannot be used as a workspace invitation.");
  return { id, githubId, role, expiresAt: expiresAt.toISOString() };
}

// Internal candidates only. The runtime verifies current GitHub read access, then calls readPendingInvite.
export async function listPendingInvites(db: NodePgDatabase, githubId: string) {
  const rows = await db.select({ offer: workspaceOffer }).from(workspaceOffer)
    .innerJoin(membership, currentIssuer())
    .innerJoin(repository, and(eq(repository.id, workspaceOffer.repositoryId), eq(repository.active, true),
      eq(repository.connectionEpoch, workspaceOffer.connectionEpoch)))
    .innerJoin(githubRepositoryAssociation, eq(githubRepositoryAssociation.repositoryId, repository.id))
    .innerJoin(installation, and(eq(installation.id, repository.installationId), eq(installation.active, true)))
    .where(and(eq(workspaceOffer.githubId, githubId), ne(workspaceOffer.role, "owner"),
      gt(workspaceOffer.expiresAt, sql`clock_timestamp()`)))
    .orderBy(workspaceOffer.expiresAt, workspaceOffer.id).limit(100);
  return rows.map(({ offer }) => ({ ...invitation(offer), repositoryId: offer.repositoryId }));
}

export function readPendingInvite(db: NodePgDatabase, actor: WorkspaceActor, id: string): Promise<WorkspaceInvite | null> {
  return db.transaction(async tx => {
    if (!await lockScope(tx, actor, false)) return null;
    const [row] = await tx.select({ offer: workspaceOffer }).from(workspaceOffer)
      .innerJoin(membership, currentIssuer())
      .where(and(offerScope(actor), eq(workspaceOffer.id, id), eq(workspaceOffer.githubId, actor.githubId),
        ne(workspaceOffer.role, "owner"), gt(workspaceOffer.expiresAt, sql`clock_timestamp()`))).for("share");
    return row ? invitation(row.offer) : null;
  });
}

export function readWorkspaceAccess(db: NodePgDatabase, actor: WorkspaceActor): Promise<WorkspaceAccess | null> {
  return db.transaction(async tx => {
    if (!await lockScope(tx, actor, false)) return null;
    const role = await actorRole(tx, actor);
    if (!role) return null;
    const owner = canInWorkspace(role, "manage-access");
    const access: WorkspaceAccess = { role, githubId: actor.githubId, members: [], invites: [], transfer: null };
    if (owner) {
      const members = await tx.select({ githubId: membership.githubId, role: membership.role }).from(membership)
        .where(and(eq(membership.repositoryId, actor.association.repositoryId), eq(membership.active, true),
          isNotNull(membership.githubId))).orderBy(membership.githubId);
      for (const member of members) {
        if (member.githubId) access.members.push({ githubId: member.githubId, role: member.role });
      }
    }
    const rows = await tx.select({ offer: workspaceOffer }).from(workspaceOffer).innerJoin(membership, currentIssuer())
      .where(and(offerScope(actor), gt(workspaceOffer.expiresAt, sql`clock_timestamp()`),
        owner ? undefined : and(eq(workspaceOffer.role, "owner"), eq(workspaceOffer.githubId, actor.githubId))))
      .orderBy(workspaceOffer.expiresAt);
    for (const { offer } of rows) {
      if (offer.role === "owner") {
        access.transfer = { id: offer.id, githubId: offer.githubId, expiresAt: offer.expiresAt.toISOString() };
      } else {
        access.invites.push(invitation(offer));
      }
    }
    return access;
  });
}

function audit(actor: WorkspaceActor, action: WorkspaceCommand["action"], targetGithubId: string, role: WorkspaceRole | null, offerId?: string) {
  const { repositoryId, connectionEpoch } = actor.association;
  return { repositoryId, connectionEpoch, action, actorGithubId: actor.githubId, targetGithubId, role, offerId };
}

async function cancelOffers(tx: Transaction, actor: WorkspaceActor, target?: string) {
  const cancelled = await tx.delete(workspaceOffer)
    .where(and(offerScope(actor), target ? eq(workspaceOffer.githubId, target) : undefined)).returning();
  if (cancelled.length) await tx.insert(workspaceAudit).values(cancelled.map(offer =>
    audit(actor, offer.role === "owner" ? "cancel-transfer" : "revoke", offer.githubId, offer.role, offer.id)));
}

async function manageMember(tx: Transaction, actor: WorkspaceActor,
  command: Extract<WorkspaceCommand, { githubId: string }>, recipient?: VerifiedRecipient): Promise<WorkspaceResult> {
  const { repositoryId, connectionEpoch } = actor.association;
  const { action, githubId } = command;
  if (githubId === actor.githubId) return { status: "denied" };
  const target = activeMember(repositoryId, githubId);
  const [member] = await tx.select({ role: membership.role, userId: membership.userId })
    .from(membership).where(target).for("update");
  if (member?.role === "owner") return { status: "denied" };
  if (action === "invite" || action === "transfer") {
    if (!recipient) return { status: "denied" };
    if (action === "invite" ? Boolean(member) : !member) return { status: "conflict" };
    if (action === "invite") {
      // Acceptance can only reactivate the original identity. Do not issue
      // an unusable offer or expose the recipient's former GitHub ID.
      const [previous] = await tx.select({ githubId: membership.githubId }).from(membership)
        .where(and(eq(membership.repositoryId, repositoryId), eq(membership.userId, recipient.userId))).for("update");
      if (previous && previous.githubId !== githubId) return { status: "denied" };
    } else if (member?.userId !== recipient.userId) return { status: "denied" };
    const role = action === "invite" ? command.role : "owner";
    await tx.delete(workspaceOffer).where(and(offerScope(actor), lte(workspaceOffer.expiresAt, sql`clock_timestamp()`)));
    const [offer] = await tx.insert(workspaceOffer)
      .values({ repositoryId, connectionEpoch, issuerGithubId: actor.githubId, githubId, role })
      .onConflictDoNothing().returning({ id: workspaceOffer.id });
    if (!offer) return { status: "conflict" };
    await tx.insert(workspaceAudit).values(audit(actor, action, githubId, role, offer.id));
  } else {
    if (!member || (action === "role" && command.role === member.role)) return { status: "conflict" };
    if (action === "remove") await cancelOffers(tx, actor, githubId);
    await tx.update(membership).set(action === "remove" ? { active: false } : { role: command.role }).where(target);
    await tx.insert(workspaceAudit).values(audit(actor, action, githubId, action === "role" ? command.role : null));
  }
  return { status: "ok" };
}

async function resolveOffer(tx: Transaction, actor: WorkspaceActor, role: WorkspaceRole | undefined,
  command: Extract<WorkspaceCommand, { id: string }>): Promise<WorkspaceResult> {
  const { repositoryId } = actor.association;
  const { action, id } = command;
  const recipient = action === "accept" || action === "decline" || action === "accept-transfer";
  const transfer = action === "accept-transfer" || action === "cancel-transfer";
  if (action === "accept-transfer" && (!actor.admin || !role || role === "owner")) return { status: "denied" };
  const [row] = await tx.select({ offer: workspaceOffer, expired: sql<boolean>`${workspaceOffer.expiresAt} <= clock_timestamp()` })
    .from(workspaceOffer).innerJoin(membership, currentIssuer())
    .where(and(offerScope(actor), eq(workspaceOffer.id, id),
      eq(recipient ? workspaceOffer.githubId : workspaceOffer.issuerGithubId, actor.githubId),
      transfer ? eq(workspaceOffer.role, "owner") : ne(workspaceOffer.role, "owner"))).for("update");
  if (!row) return { status: "denied" };
  if (row.expired) return { status: "expired" };
  const { offer } = row;
  if (action === "accept") {
    // Only a fresh invitation for the original identity may reactivate a removed membership.
    const [joined] = await tx.insert(membership)
      .values({ userId: actor.userId, repositoryId, githubId: actor.githubId, role: offer.role })
      .onConflictDoUpdate({ target: [membership.userId, membership.repositoryId],
        set: { active: true, role: offer.role },
        setWhere: and(eq(membership.active, false), eq(membership.githubId, actor.githubId)) })
      .returning({ id: membership.userId });
    if (!joined) return { status: "conflict" };
  }
  await tx.delete(workspaceOffer).where(eq(workspaceOffer.id, id));
  if (action === "accept-transfer") {
    // Demote first to preserve the unique owner constraint. Both changes commit together.
    await tx.update(membership).set({ role: "manager" }).where(activeMember(repositoryId, offer.issuerGithubId));
    await tx.update(membership).set({ role: "owner" }).where(activeMember(repositoryId, actor.githubId));
    await cancelOffers(tx, actor);
  }
  await tx.insert(workspaceAudit).values(audit(actor, action, offer.githubId, offer.role, id));
  return { status: "ok" };
}

export async function applyWorkspaceCommand(db: NodePgDatabase, actor: WorkspaceActor, command: WorkspaceCommand,
  recipient?: VerifiedRecipient): Promise<WorkspaceResult> {
  const parsed = workspaceCommandSchema.safeParse(command);
  if (!parsed.success) return { status: "denied" };
  const { action } = parsed.data;
  let target: (VerifiedRecipient & { githubId: string }) | undefined;
  if (action === "invite" || action === "transfer") {
    if (!recipient?.userId || !recipient.accountRowId) return { status: "denied" };
    target = { ...recipient, githubId: parsed.data.githubId };
  }
  try {
    return await db.transaction(async (tx): Promise<WorkspaceResult> => {
      if (!await lockScope(tx, actor, true, target)) return { status: "denied" };
      const role = await actorRole(tx, actor);
      if (action !== "accept" && action !== "decline" && action !== "accept-transfer"
        && (!role || !canInWorkspace(role, "manage-access"))) return { status: "denied" };
      return "id" in parsed.data ? resolveOffer(tx, actor, role, parsed.data) : manageMember(tx, actor, parsed.data, target);
    });
  } catch {
    return { status: "unavailable" };
  }
}
