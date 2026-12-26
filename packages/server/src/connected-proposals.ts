import { createHmac } from "node:crypto";
import { connectedProposalSchema, isEditableVaultPath, type ConnectedProposal, type EditorAction } from "@nutshell/core/connected-editor";
import { and, desc, eq } from "drizzle-orm";
import { loadConfig } from "./config.ts";
import { prepareConnectedDraft, readConnectedDraft } from "./connected-drafts.ts";
import type { GitHubDraftResult } from "./github-app-draft.ts";
import type { EditorScope } from "./runtime.ts";
import { githubDraftProposal as proposals, githubMarkdownDraft as drafts } from "./schema.ts";

type Record = typeof proposals.$inferSelect;
const unavailable = { status: "unavailable" } as const;
const invalid = { status: "invalid" } as const;

function summary(row: Record): ConnectedProposal {
  const { id, path, status, branch, baseRevision, draftVersion, headRevision, mergeRevision, url } = row;
  return { id, path, status, branch, baseRevision, draftVersion, headRevision, mergeRevision, url };
}

function author(scope: EditorScope, path: string) {
  const { repositoryId, connectionEpoch, userId } = scope;
  return { repositoryId, connectionEpoch, userId, path };
}

// The author row is locked by the runtime before a lookup. A lost commit
// response must lead back to the same branch, even after a database rollback.
function signature(value: unknown) {
  return createHmac("sha256", loadConfig().authSecret).update(JSON.stringify(value)).digest("hex");
}

function nextId(scope: EditorScope, path: string, previous: Record | undefined) {
  const hex = signature(["draft-id", author(scope, path), previous?.id ?? null]);
  return [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16), "a" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
}

async function latest(scope: EditorScope, path: string) {
  const [row] = await scope.tx.select().from(proposals).where(and(
    eq(proposals.repositoryId, scope.repositoryId), eq(proposals.connectionEpoch, scope.connectionEpoch),
    eq(proposals.userId, scope.userId), eq(proposals.path, path),
  )).orderBy(desc(proposals.createdAt), desc(proposals.id)).limit(1).for("update");
  return row;
}

async function conflict(scope: EditorScope, path: string, row: Record | undefined, reason: "source" | "head") {
  const draft = await readConnectedDraft(scope, path);
  return { status: "conflict" as const, reason, currentRevision: scope.headRevision,
    proposal: row ? summary(row) : null, source: "source" in draft ? draft.source : null, draft: "draft" in draft ? draft.draft : null };
}

function failure(scope: EditorScope, path: string, row: Record | undefined, result: Exclude<GitHubDraftResult, { number: number }>) {
  if (result.status === "forbidden" || result.status === "unavailable") return unavailable;
  return conflict(scope, path, row, result.status === "stale" ? "source" : "head");
}

// A PR status alone does not consume a draft. Wait for that exact merge to
// be indexed, and preserve any later draft version or changed merge text.
async function retireIndexed(scope: EditorScope, row: Record) {
  if (row.status !== "merged" || row.mergeRevision !== scope.headRevision) return;
  const state = await readConnectedDraft(scope, row.path);
  if (!("draft" in state) || !state.draft || state.source !== state.draft.markdown ||
      state.draft.sourceRevision !== row.baseRevision || state.draft.version !== row.draftVersion) return;
  await scope.tx.delete(drafts).where(and(eq(drafts.repositoryId, row.repositoryId),
    eq(drafts.connectionEpoch, row.connectionEpoch), eq(drafts.userId, row.userId), eq(drafts.path, row.path),
    eq(drafts.version, row.draftVersion), eq(drafts.sourceRevision, row.baseRevision)));
}

export async function observeProposal(scope: EditorScope, path: string) {
  if (!isEditableVaultPath(path)) return invalid;
  let row = await latest(scope, path);
  if (row?.status === "open") {
    if (row.defaultBranch !== scope.defaultBranch) return conflict(scope, path, row, "source");
    const result = await scope.readPull({ proposalId: row.id, path, baseRevision: row.baseRevision,
      expectedHead: row.headRevision, pullNumber: row.pullNumber });
    if (!("number" in result)) return failure(scope, path, row, result);
    if (result.number !== row.pullNumber || result.head !== row.headRevision || result.branch !== row.branch) {
      return conflict(scope, path, row, "head");
    }
    if (result.status !== row.status || result.url !== row.url) {
      [row] = await scope.tx.update(proposals).set({ status: result.status, mergeRevision: result.mergeRevision, url: result.url })
        .where(eq(proposals.id, row.id)).returning();
      if (!row) return unavailable;
    }
  }
  if (row) await retireIndexed(scope, row);
  return { status: "ready" as const, proposal: row ? summary(row) : null };
}

export async function reviewProposal(scope: EditorScope, request: EditorAction) {
  const parsed = connectedProposalSchema.safeParse(request);
  if (!parsed.success) return invalid;
  const input = parsed.data;
  const { path, sourceRevision, version, expectedHead } = input;
  const last = await latest(scope, path);
  const open = last?.status === "open" ? last : undefined;
  if (input.action === "propose" && last?.digest === input.digest && last.baseRevision === sourceRevision &&
      last.draftVersion === version) {
    const observed = await observeProposal(scope, path);
    if (observed.status !== "ready" || !observed.proposal) return observed;
    return { status: observed.proposal.status, proposal: observed.proposal };
  }
  if (expectedHead !== (open?.headRevision ?? null)) return conflict(scope, path, last, "head");
  if (sourceRevision !== scope.headRevision || (open && (open.baseRevision !== sourceRevision ||
      open.defaultBranch !== scope.defaultBranch))) return conflict(scope, path, last, "source");

  const candidate = await prepareConnectedDraft(scope, input, await scope.readTree());
  if (candidate.status === "conflict") return { ...candidate, proposal: last ? summary(last) : null };
  if (candidate.status !== "prepared") return candidate;
  const { files } = candidate;
  const id = open?.id ?? nextId(scope, path, last);
  const digest = signature(["review", id, author(scope, path), scope.defaultBranch, sourceRevision, version, expectedHead, files]);
  if (input.action === "preview") {
    if (open) {
      const checked = await observeProposal(scope, path);
      if (checked.status !== "ready") return checked;
      if (checked.proposal?.status !== "open") return conflict(scope, path, await latest(scope, path), "head");
    }
    return { status: "ready" as const, digest, files };
  }
  if (input.digest !== digest) return conflict(scope, path, last, "head");
  if (open?.draftVersion === version) {
    const observed = await observeProposal(scope, path);
    if (observed.status !== "ready" || !observed.proposal) return observed;
    return { status: observed.proposal.status, proposal: observed.proposal };
  }
  const result = await scope.writePull({ proposalId: id, path, baseRevision: sourceRevision,
    ...(open && { expectedHead: open.headRevision, pullNumber: open.pullNumber }),
    changes: files.map(file => ({ path: file.path, body: file.after })) });
  if (!("number" in result)) return failure(scope, path, last, result);
  if (result.status !== "open" || (open && (result.number !== open.pullNumber || result.branch !== open.branch))) {
    return conflict(scope, path, last, "head");
  }
  const values = { draftVersion: version, headRevision: result.head, digest, url: result.url };
  const [saved] = open
    ? await scope.tx.update(proposals).set(values).where(and(eq(proposals.id, id), eq(proposals.headRevision, open.headRevision))).returning()
    : await scope.tx.insert(proposals).values({ ...author(scope, path), id, ...values, defaultBranch: scope.defaultBranch,
      baseRevision: sourceRevision, branch: result.branch, pullNumber: result.number, status: "open" }).returning();
  if (!saved) throw new Error("Proposal record changed.");
  return { status: "open" as const, proposal: summary(saved) };
}
