import { agentCaptureSchema, projectRepositoryTree } from "@nutshell/core/snapshot";
import { canInWorkspace } from "@nutshell/core/workspace-access";
import type { VisualHistory, VisualReview, VisualState } from "@nutshell/core/visual-history";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { workspaceReference } from "./account-controls.ts";
import {
  deletePendingEvidence, issueAgent, listAgentEvidence, readAgentImage, resolveAgentEvidence, revokeAgent, type EvidenceScope,
} from "./agent-evidence.ts";
import { loadConfig } from "./config.ts";
import { InvalidRasterError, sanitizeRaster } from "./raster.ts";
import { readLiveAcceptedChanges } from "./github-live-sync.ts";
import { readVisualCandidate, submitAgentUpload, withLiveWorkspace } from "./runtime.ts";
import { agentCredential, agentImage, githubAcceptedChange as event, githubIndexState as index, githubSnapshot as snapshot } from "./schema.ts";

const ownerCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("issue"), name: z.string().trim().min(1).max(64), days: z.int().min(1).max(30) }),
  z.strictObject({ action: z.literal("revoke"), id: z.uuid() }),
  z.strictObject({ action: z.literal("discard"), assetId: z.string().max(80) }),
]);
const upload = z.strictObject({
  repository: z.string().max(160).regex(/^[\w.-]+\/[\w.-]+$/u), capture: agentCaptureSchema,
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]), content: z.string().min(4).max(11_184_812),
});

export function listAgents(headers: Headers, id: string, cursor?: string) {
  return withLiveWorkspace(headers, id, async scope => {
    if (headers.get("x-nutshell-session") !== workspaceReference(loadConfig().authSecret, scope)) return null;
    return listAgentEvidence(scope, cursor);
  });
}

export async function manageAgent(headers: Headers, id: string, body: unknown) {
  const parsed = ownerCommand.safeParse(body);
  if (!parsed.success) return null;
  const command = parsed.data;
  return withLiveWorkspace(headers, id, async scope => {
    if (headers.get("x-nutshell-session") !== workspaceReference(loadConfig().authSecret, scope)) return null;
    if (command.action === "issue") return issueAgent(scope, command.name, command.days);
    const ok = command.action === "revoke" ? await revokeAgent(scope, command.id) : await deletePendingEvidence(scope, command.assetId);
    return ok ? { status: "ok" as const } : null;
  });
}

export async function uploadEvidence(id: string, token: string, body: unknown) {
  const parsed = upload.safeParse(body);
  if (!parsed.success) return null;
  const { content, ...input } = parsed.data;
  const bytes = Buffer.from(content, "base64");
  if (bytes.length > 8 * 1024 * 1024 || bytes.toString("base64") !== content) return null;
  return submitAgentUpload(id, token, { ...input, bytes });
}

export function getEvidenceImage(headers: Headers, id: string, assetId: string, size: "original" | "thumbnail" = "original") {
  return withLiveWorkspace(headers, id, async scope => {
    // Derive only from digest-verified bytes while the same access grant is pinned.
    const image = await readAgentImage(scope, assetId);
    if (!image || size === "original") return image;
    try {
      return await sanitizeRaster(image.bytes, image.mimeType, size);
    } catch (error) {
      if (error instanceof InvalidRasterError) return null;
      throw error;
    }
  });
}

function accepted(scope: EvidenceScope) {
  return and(eq(event.repositoryId, scope.repositoryId), eq(event.connectionEpoch, scope.connectionEpoch));
}

function originalSource(scope: EvidenceScope, revision: string) {
  return scope.tx.select().from(snapshot).where(and(eq(snapshot.repositoryId, scope.repositoryId),
    eq(snapshot.connectionEpoch, scope.connectionEpoch), eq(snapshot.revision, revision)))
    .orderBy(asc(snapshot.schemaVersion), asc(snapshot.policyVersion)).limit(1);
}

export function getOriginalMemory(headers: Headers, repositoryId: string, id: string, path: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(id) || !path || path.length > 512) return null;
  return withLiveWorkspace(headers, repositoryId, async scope => {
    const [row] = await scope.tx.select().from(event).where(and(accepted(scope), eq(event.id, id)));
    if (!row?.payload.memory_paths.includes(path)) return null;
    const [source] = await originalSource(scope, row.sourceRevision);
    const note = source?.projection.documents.find(document => document.path === path);
    return note ? { path, markdown: note.markdown, sourceRevision: row.sourceRevision } : null;
  });
}

export function getVisualHistory(headers: Headers, repositoryId: string, before?: string, entity?: string) {
  return withLiveWorkspace(headers, repositoryId, (scope, head) => readHistory(scope, head, before, entity), true);
}

async function readHistory(scope: EvidenceScope, head: string | null, before?: string, entity?: string): Promise<VisualHistory | null> {
  const [state] = await scope.tx.select().from(index).where(and(eq(index.repositoryId, scope.repositoryId),
    eq(index.connectionEpoch, scope.connectionEpoch)));
  const revision = state?.indexedRevision ?? null;
  const status = state?.status === "invalid" && state.headRevision === head ? "invalid"
    : !revision ? "pending" : head === revision ? "current" : "stale";
  const missingUpdates = state?.mappedSources?.filter(row => row.gap && (!entity || row.id === entity)).map(row => row.id) ?? null;
  const history: VisualHistory = { repositoryName: scope.repositoryName, revision, status, missingUpdates, entries: [], truncated: false };
  if (!revision) return history;
  // A stable ID cursor preserves timestamp precision across database and browser boundaries.
  for (const key of [before, entity]) if (key !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(key)) return null;
  const cursor = before ? scope.tx.select({ time: event.observedAt }).from(event)
    .where(and(accepted(scope), eq(event.id, before))) : null;
  const rows = await scope.tx.select().from(event).where(and(accepted(scope),
    entity ? sql`(${event.payload} -> 'entity_ids') ? ${entity}` : undefined,
    cursor ? sql`(${event.observedAt}, ${event.id}) < ((${cursor}), ${before})` : undefined))
    .orderBy(desc(event.observedAt), desc(event.id)).limit(101);
  history.truncated = rows.length > 100;
  const page = rows.slice(0, 100);
  if (!page.length) return history;
  // One projection per revision, and only the labels this page references. Never read raster bytes in a list.
  const labels = new Map<string, { id: string; title: string; kind: string }>();
  const sourceLabels = await scope.tx.execute<{ revision: string; id: string; title: string; kind: string }>(sql`
    select distinct on (s.revision, e->>'id') s.revision, e->>'id' as id, e->>'title' as title, e->>'kind' as kind
    from ${snapshot} s cross join lateral jsonb_array_elements(s.projection->'entities') e
    where s.repository_id = ${scope.repositoryId} and s.connection_epoch = ${scope.connectionEpoch}
    and s.revision in ${[...new Set(page.map(r => r.sourceRevision))]}
    and e->>'id' in (select jsonb_array_elements_text(${JSON.stringify([...new Set(page.flatMap(r => r.payload.entity_ids))])}::jsonb))
    order by s.revision, e->>'id', s.schema_version, s.policy_version`);
  for (const { revision, id, title, kind } of sourceLabels.rows) labels.set(revision + ":" + id, { id, title, kind });
  const assets = await scope.tx.select({ id: agentImage.id, name: agentCredential.name, changeId: event.id })
    .from(event).innerJoin(agentImage, and(eq(agentImage.repositoryId, event.repositoryId),
      eq(agentImage.connectionEpoch, event.connectionEpoch),
      sql`exists (select 1 from jsonb_array_elements(${event.payload}->'evidence') e where e = ${agentImage.evidence})`))
    .innerJoin(agentCredential, eq(agentCredential.id, agentImage.agentId))
    .where(and(accepted(scope), inArray(event.id, page.map(row => row.id)),
      inArray(agentImage.id, page.flatMap(row => row.payload.evidence.map(shot => shot.asset_id)))));
  const agents = new Map(assets.map(row => [row.changeId + ":" + row.id, row.name]));
  for (const row of page) {
    const entities = row.payload.entity_ids.map(id => labels.get(row.sourceRevision + ":" + id) ?? { id, title: id, kind: "unknown" });
    const visuals: VisualState[] = [];
    for (const evidence of row.payload.evidence) {
      const agentName = agents.get(row.id + ":" + evidence.asset_id) ?? null;
      const status = !agentName || !("source_digest" in evidence) ? "unavailable" : !row.sourceDigest ? "unverified"
        : evidence.source_digest === row.sourceDigest ? "matched" : "stale";
      visuals.push({ evidence, status, agentName });
    }
    history.entries.push({ id: row.id, change: row.payload, observedAt: row.observedAt.toISOString(),
      sourceRevision: row.sourceRevision, precedingGaps: row.precedingGaps, entities, visuals });
  }
  return history;
}

export async function getVisualReview(headers: Headers, repositoryId: string, pullNumber: number) {
  if (!Number.isSafeInteger(pullNumber) || pullNumber < 1) return null;
  const candidate = await readVisualCandidate(headers, repositoryId, pullNumber);
  if (!candidate) return null;
  const { baseRevision, headRevision, headFiles, headSourceDigest } = candidate;
  const observedAt = new Date().toISOString();
  // Re-authorize after network reads. The session reference binds this browser
  // to the same connection, including after a disconnect and reinstall.
  return withLiveWorkspace(headers, repositoryId, async (scope, head): Promise<VisualReview | null> => {
    if (!canInWorkspace(scope.role, "manage-agents") || head !== baseRevision ||
        headers.get("x-nutshell-session") !== workspaceReference(loadConfig().authSecret, scope)) return null;
    const history = await readHistory(scope, head);
    if (!history || history.status !== "current") return null;
    const acceptedChanges = await readLiveAcceptedChanges(scope.tx, scope.repositoryId, scope.connectionEpoch);
    const projection = projectRepositoryTree(headFiles, { acceptedChanges });
    if (!projection.ok) return null;
    const proposed = projection.snapshot.changes.filter(change => !acceptedChanges.has(change.id));
    if (proposed.length > 20 || proposed.reduce((total, change) => total + change.evidence.length, 0) > 64) return null;
    const proposals: VisualReview["proposals"] = [];
    for (const change of proposed) {
      const visuals: VisualState[] = [];
      for (const evidence of change.evidence) {
        const agent = "agent_id" in evidence ? await resolveAgentEvidence(scope, evidence) : null;
        const status = !agent || !("source_digest" in evidence) ? "unavailable" : !headSourceDigest ? "unverified"
          : evidence.source_digest === headSourceDigest ? "matched" : "stale";
        visuals.push({ evidence, status, agentName: agent?.name ?? null });
      }
      const entities = projection.snapshot.entities.filter(entity => change.entity_ids.includes(entity.id))
        .map(({ id, title, kind }) => ({ id, title, kind }));
      const precedingGaps = change.entity_ids.filter(id => !history.missingUpdates || history.missingUpdates.includes(id));
      proposals.push({ id: change.id, sourceRevision: headRevision, observedAt, entities, change, visuals, precedingGaps });
    }
    return { pullNumber, baseRevision, headRevision, proposals, history };
  }, true);
}
