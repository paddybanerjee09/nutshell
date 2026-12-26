import { createHash, randomBytes, randomUUID } from "node:crypto";
import { agentCaptureSchema, agentEvidenceSchema, type AgentCapture, type AgentEvidence } from "@nutshell/core/snapshot";
import { canInWorkspace, type WorkspaceRole } from "@nutshell/core/workspace-access";
import { and, desc, eq, gt, isNull, not, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { screenshotDigest } from "./local-screenshot-store.ts";
import { InvalidRasterError, sanitizeRaster } from "./raster.ts";
import type { RepositoryTransaction } from "./runtime.ts";
import { account, agentCredential, agentImage, githubAcceptedChange, installation, membership, repository } from "./schema.ts";

// Constructed only by the runtime after provider verification. The caller holds the
// current account, repository, installation and membership locks until commit.
export type EvidenceScope = {
  tx: RepositoryTransaction;
  repositoryId: number;
  connectionEpoch: number;
  repositoryName: string;
  userId: string;
  githubId: string;
  role: WorkspaceRole;
};

type Upload = { repository: string; capture: AgentCapture; mimeType: string; bytes: Uint8Array };
const tokenPattern = /^nsa_[A-Za-z0-9_-]{43}$/u;
const assetPattern = /^asset_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function inScope(table: typeof agentCredential | typeof agentImage, scope: EvidenceScope) {
  return and(eq(table.repositoryId, scope.repositoryId), eq(table.connectionEpoch, scope.connectionEpoch));
}

export async function issueAgent(scope: EvidenceScope, name: string, days: number) {
  if (!canInWorkspace(scope.role, "manage-agents") || !Number.isInteger(days) || days < 1 || days > 30 ||
      typeof name !== "string" || !name.trim() || name.length > 80 || !name.isWellFormed() || /[\p{Cc}\p{Cf}]|nsa_/u.test(name)) return null;
  const { tx, repositoryId, connectionEpoch, userId, githubId } = scope;
  const [linked] = await tx.select({ id: account.id }).from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "github"), eq(account.accountId, githubId))).for("share");
  if (!linked) return null;
  const token = "nsa_" + randomBytes(32).toString("base64url");
  const [created] = await tx.insert(agentCredential).values({
    repositoryId, connectionEpoch, userId, githubId, accountRowId: linked.id, name: name.trim(),
    tokenDigest: digest(token), expiresAt: sql`now() + make_interval(hours => ${days * 24})`,
  }).returning({ id: agentCredential.id });
  return created ? { id: created.id, token } : null;
}

export async function revokeAgent(scope: EvidenceScope, id: string) {
  if (!canInWorkspace(scope.role, "manage-agents") || !z.uuid().safeParse(id).success) return false;
  const [updated] = await scope.tx.update(agentCredential)
    .set({ revokedAt: sql`clock_timestamp()`, revokedBy: scope.githubId })
    .where(and(inScope(agentCredential, scope), eq(agentCredential.id, id), isNull(agentCredential.revokedAt)))
    .returning({ id: agentCredential.id });
  return Boolean(updated);
}

function currentAgent(db: NodePgDatabase, repositoryId: number, token: string) {
  return db.select({
    id: agentCredential.id, userId: agentCredential.userId, githubId: agentCredential.githubId, epoch: agentCredential.connectionEpoch,
  }).from(agentCredential)
    .innerJoin(repository, and(eq(repository.id, agentCredential.repositoryId), eq(repository.active, true),
      eq(repository.connectionEpoch, agentCredential.connectionEpoch)))
    .innerJoin(installation, and(eq(installation.id, repository.installationId), eq(installation.active, true)))
    .innerJoin(membership, and(eq(membership.repositoryId, repository.id), eq(membership.active, true),
      eq(membership.role, "owner"), eq(membership.githubId, agentCredential.githubId), eq(membership.userId, agentCredential.userId)))
    .innerJoin(account, and(eq(account.id, agentCredential.accountRowId), eq(account.userId, agentCredential.userId),
      eq(account.providerId, "github"), eq(account.accountId, agentCredential.githubId)))
    .where(and(eq(agentCredential.repositoryId, repositoryId), eq(agentCredential.tokenDigest, digest(token)),
      isNull(agentCredential.revokedAt), gt(agentCredential.expiresAt, sql`clock_timestamp()`)));
}

// This lookup identifies whose GitHub grant to recheck. It grants no session or read access.
export async function findAgentOwner(db: NodePgDatabase, repositoryId: number, token: string) {
  if (!tokenPattern.test(token)) return null;
  const [agent] = await currentAgent(db, repositoryId, token);
  return agent ? { userId: agent.userId, githubId: agent.githubId } : null;
}

export async function uploadAgentEvidence(scope: EvidenceScope, token: string, input: Upload): Promise<AgentEvidence | null> {
  if (!canInWorkspace(scope.role, "submit-evidence") || !tokenPattern.test(token) ||
      typeof input.repository !== "string" || input.repository.toLowerCase() !== scope.repositoryName.toLowerCase() ||
      !(input.bytes instanceof Uint8Array)) return null;
  const parsed = agentCaptureSchema.safeParse(input.capture);
  if (!parsed.success || JSON.stringify(parsed.data).includes(token)) return null;
  const capture = parsed.data;
  let image;
  try {
    image = await sanitizeRaster(input.bytes, input.mimeType);
  } catch (error) {
    if (error instanceof InvalidRasterError) return null;
    throw error;
  }
  if (capture.viewport.width !== image.width || capture.viewport.height !== image.height) return null;
  const { tx, repositoryId, connectionEpoch } = scope;
  // Take the grant lock after decoding, so revocation or expiry during decode wins.
  const [agent] = await currentAgent(tx, repositoryId, token).for("share", { of: [agentCredential] });
  if (!agent || agent.userId !== scope.userId || agent.githubId !== scope.githubId || agent.epoch !== connectionEpoch) return null;

  const sha256 = screenshotDigest(image.bytes);
  const requestDigest = digest(JSON.stringify([capture, image.mimeType, sha256]));
  const id = "asset_" + randomUUID();
  const evidence = agentEvidenceSchema.parse({
    ...capture, kind: "screenshot", agent_id: agent.id, asset_id: id, capture_ref: "capture_" + randomUUID(), sha256,
  });
  const [created] = await tx.insert(agentImage).values({
    id, repositoryId, connectionEpoch, agentId: agent.id, requestDigest, evidence, mimeType: image.mimeType, bytes: image.bytes,
  }).onConflictDoNothing({ target: [agentImage.agentId, agentImage.requestDigest] }).returning({ id: agentImage.id });
  if (created) return evidence;

  // The conflicting transaction may have committed after INSERT took its snapshot.
  const [existing] = await tx.select({ evidence: agentImage.evidence, bytes: agentImage.bytes }).from(agentImage)
    .where(and(inScope(agentImage, scope), eq(agentImage.agentId, agent.id), eq(agentImage.requestDigest, requestDigest))).for("share");
  return existing && existing.evidence.sha256 === sha256 && existing.bytes.equals(image.bytes) ? existing.evidence : null;
}

// Match the entire declaration, not just a guessed asset ID or a copied capture reference.
function accepted() {
  return sql`exists (
    select 1 from ${githubAcceptedChange} as event
    cross join lateral jsonb_array_elements(event.payload -> 'evidence') as item(value)
    where event.repository_id = ${agentImage.repositoryId} and event.connection_epoch = ${agentImage.connectionEpoch}
      and item.value = ${agentImage.evidence}
  )`;
}

export async function listAgentEvidence(scope: EvidenceScope) {
  if (!canInWorkspace(scope.role, "manage-agents")) return null;
  const agents = await scope.tx.select({
    id: agentCredential.id, name: agentCredential.name, expiresAt: agentCredential.expiresAt,
    revoked: sql<boolean>`${agentCredential.revokedAt} is not null or ${agentCredential.accountRowId} is null`,
  }).from(agentCredential).where(inScope(agentCredential, scope)).orderBy(desc(agentCredential.createdAt), agentCredential.id);
  const pending = await scope.tx.select({ evidence: agentImage.evidence }).from(agentImage)
    .where(and(inScope(agentImage, scope), not(accepted()))).orderBy(desc(agentImage.createdAt), agentImage.id);
  return {
    agents: agents.map(agent => ({ ...agent, expiresAt: agent.expiresAt.toISOString() })),
    pending: pending.map(row => row.evidence),
  };
}

export async function deletePendingEvidence(scope: EvidenceScope, assetId: string) {
  if (!canInWorkspace(scope.role, "manage-agents") || !assetPattern.test(assetId)) return false;
  const [removed] = await scope.tx.delete(agentImage)
    .where(and(inScope(agentImage, scope), eq(agentImage.id, assetId), not(accepted()))).returning({ id: agentImage.id });
  return Boolean(removed);
}

function readable(scope: EvidenceScope, assetId: string) {
  return and(inScope(agentImage, scope), eq(agentImage.id, assetId),
    canInWorkspace(scope.role, "manage-agents") ? undefined : accepted());
}

// History needs only the identity and exact stored metadata. Verify the raster when it is requested.
export async function resolveAgentEvidence(scope: EvidenceScope, evidence: AgentEvidence) {
  if (!canInWorkspace(scope.role, "read-shared") || !assetPattern.test(evidence.asset_id)) return null;
  const [match] = await scope.tx.select({ name: agentCredential.name }).from(agentImage)
    .innerJoin(agentCredential, eq(agentCredential.id, agentImage.agentId))
    .where(and(readable(scope, evidence.asset_id), eq(agentImage.evidence, evidence)));
  return match ?? null;
}

export async function readAgentImage(scope: EvidenceScope, assetId: string) {
  if (!canInWorkspace(scope.role, "read-shared") || !assetPattern.test(assetId)) return null;
  const [row] = await scope.tx.select({
    bytes: agentImage.bytes, mimeType: agentImage.mimeType, evidence: agentImage.evidence,
  }).from(agentImage).where(readable(scope, assetId));
  if (!row || !agentEvidenceSchema.safeParse(row.evidence).success || screenshotDigest(row.bytes) !== row.evidence.sha256) return null;
  return { bytes: row.bytes, mimeType: row.mimeType };
}
