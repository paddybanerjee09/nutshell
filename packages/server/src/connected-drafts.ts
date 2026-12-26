import { repositoryChangePolicyVersion, validateRepositoryChanges } from "@nutshell/core/change-validation";
import { connectedCreateSchema, connectedSaveSchema, isEditableVaultPath } from "@nutshell/core/connected-editor";
import { appendVaultCatalogNote } from "@nutshell/core/vault";
import { canInWorkspace, type WorkspaceRole } from "@nutshell/core/workspace-access";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { draftSourceBlob, draftTargetAbsent, maxNewDrafts, serializeDraft, starterMarkdown } from "./draft-content.ts";
import { readLiveAcceptedChanges } from "./github-live-sync.ts";
import type { RepositoryTransaction } from "./runtime.ts";
import { githubIndexState as index, githubMarkdownDraft as draft, githubSnapshot as snapshot } from "./schema.ts";

// Supplied by the runtime after checking current GitHub write access. The
// transaction pins the session, linked account, role, installation and epoch.
export type ConnectedDraftScope = {
  tx: RepositoryTransaction;
  repositoryId: number;
  connectionEpoch: number;
  userId: string;
  role: WorkspaceRole;
  canWrite: boolean;
  headRevision: string;
};

type Create = z.infer<typeof connectedCreateSchema>;
type Save = z.infer<typeof connectedSaveSchema>;
type Target = Pick<Save, "path" | "sourceRevision" | "version">;
type Tree = { paths: readonly string[]; files: readonly { path: string; body: string }[] };
type FileChange = { path: string; before: string | null; after: string };
const catalog = "nutshell-vault/_INDEX.md";
const forbidden = { status: "forbidden" } as const;
const invalid = { status: "invalid" } as const;
const unavailable = { status: "unavailable" } as const;

function permitted(scope: ConnectedDraftScope) {
  return scope.connectionEpoch > 0 && canInWorkspace(scope.role, "propose-change", { canWriteGitHub: scope.canWrite });
}

function author({ repositoryId, connectionEpoch, userId }: ConnectedDraftScope) {
  return and(eq(draft.repositoryId, repositoryId), eq(draft.connectionEpoch, connectionEpoch), eq(draft.userId, userId));
}

function target(scope: ConnectedDraftScope, path: string) {
  return and(author(scope), eq(draft.path, path));
}

function newPaths(scope: ConnectedDraftScope) {
  return scope.tx.select({ path: draft.path }).from(draft)
    .where(and(author(scope), isNull(draft.sourceBlob))).orderBy(draft.path).limit(maxNewDrafts);
}

export async function listConnectedDrafts(scope: ConnectedDraftScope) {
  if (!permitted(scope)) return forbidden;
  const rows = await newPaths(scope);
  return { status: "ready" as const, drafts: rows.filter(row => isEditableVaultPath(row.path)) };
}

// A retained snapshot is readable in the workspace but cannot be the base
// of an edit while the provider head is different or failed validation.
async function published(scope: ConnectedDraftScope, path: string) {
  const { tx, repositoryId, connectionEpoch, headRevision } = scope;
  const [row] = await tx.select({ source: sql<string | null>`(
    SELECT document ->> 'markdown' FROM jsonb_array_elements(${snapshot.projection} -> 'documents') AS document
    WHERE document ->> 'path' = ${path}
  )` }).from(index).innerJoin(snapshot, and(
    eq(snapshot.repositoryId, index.repositoryId), eq(snapshot.connectionEpoch, index.connectionEpoch),
    eq(snapshot.revision, index.indexedRevision), eq(snapshot.schemaVersion, index.indexedSchemaVersion),
    eq(snapshot.policyVersion, index.indexedPolicyVersion),
  )).where(and(eq(index.repositoryId, repositoryId), eq(index.connectionEpoch, connectionEpoch),
    eq(index.status, "current"), eq(index.headRevision, headRevision), eq(index.indexedRevision, headRevision),
    eq(index.indexedSchemaVersion, 1), eq(index.indexedPolicyVersion, repositoryChangePolicyVersion))).for("share");
  return row;
}

async function current(scope: ConnectedDraftScope, path: string, lock: "share" | "update") {
  const indexed = await published(scope, path);
  const [stored] = await scope.tx.select().from(draft).where(target(scope, path)).for(lock);
  const source = indexed?.source ?? null;
  const sourceBlob = source === null ? null : draftSourceBlob(source);
  const matches = !!indexed && (!stored || (stored.sourceRevision === scope.headRevision && stored.sourceBlob === sourceBlob));
  return { indexed: !!indexed, source, sourceBlob, stored, matches, currentRevision: scope.headRevision };
}

type Current = Awaited<ReturnType<typeof current>>;

function conflict({ currentRevision, indexed, source, stored }: Current, reason: "source" | "version" = "source") {
  return { status: "conflict" as const, reason, indexed, source, currentRevision, draft: stored ? serializeDraft(stored) : null };
}

export async function readConnectedDraft(scope: ConnectedDraftScope, path: string) {
  if (!permitted(scope)) return forbidden;
  if (!isEditableVaultPath(path)) return invalid;
  const state = await current(scope, path, "share");
  if (!state.stored && state.source === null) return unavailable;
  if (!state.matches) return conflict(state);
  return { status: "ready" as const, source: state.source ?? "", sourceRevision: scope.headRevision,
    draft: state.stored ? serializeDraft(state.stored) : null };
}

async function persist(scope: ConnectedDraftScope, input: Save, sourceBlob: string | null) {
  const { tx, repositoryId, connectionEpoch, userId } = scope;
  const { path, sourceRevision, version, markdown } = input;
  const values = { markdown, sourceRevision, sourceBlob, version: version + 1 };
  const [saved] = version === 0
    ? await tx.insert(draft).values({ repositoryId, connectionEpoch, userId, path, ...values }).onConflictDoNothing().returning()
    : await tx.update(draft).set({ ...values, updatedAt: sql`clock_timestamp()` })
      .where(and(target(scope, path), eq(draft.version, version))).returning();
  if (!saved) return conflict(await current(scope, path, "share"), "version");
  return { status: "saved" as const, draft: serializeDraft(saved) };
}

export async function createConnectedDraft(scope: ConnectedDraftScope, input: Create, paths: readonly string[]) {
  if (!permitted(scope)) return forbidden;
  const parsed = connectedCreateSchema.safeParse(input);
  if (!parsed.success || !parsed.data.title.isWellFormed() ||
      /[\p{Cc}\u2028\u2029]/u.test(parsed.data.title)) return invalid;
  const { path, title, sourceRevision } = parsed.data;
  const state = await current(scope, path, "update");
  if (!state.matches || state.source !== null || sourceRevision !== scope.headRevision || !draftTargetAbsent(paths, path)) {
    return conflict(state);
  }
  if (state.stored) return conflict(state, "version");
  const existing = await newPaths(scope);
  if (existing.some(row => row.path === path)) return conflict(await current(scope, path, "share"), "version");
  if (existing.length >= maxNewDrafts || !draftTargetAbsent(existing, path)) return invalid;
  return persist(scope, { path, sourceRevision, markdown: starterMarkdown(path, title), version: 0 }, null);
}

export async function saveConnectedDraft(scope: ConnectedDraftScope, input: Save, paths?: readonly string[]) {
  if (!permitted(scope)) return forbidden;
  const parsed = connectedSaveSchema.safeParse(input);
  if (!parsed.success) return invalid;
  const { path, sourceRevision, rebase, version } = parsed.data;
  const state = await current(scope, path, "update");
  const { stored, sourceBlob } = state;
  if (!state.indexed || scope.headRevision !== sourceRevision || (!stored && sourceBlob === null)) return conflict(state);
  if (!state.matches && !rebase) return conflict(state);
  if ((stored?.version ?? 0) !== version) return conflict(state, "version");
  if (rebase && stored) {
    // Explicit reconciliation may move the base. It cannot recreate a
    // deleted note or adopt a newly published file as someone's private one.
    if ((stored.sourceBlob === null) !== (sourceBlob === null) ||
        (stored.sourceRevision === sourceRevision && !state.matches) ||
        (sourceBlob === null && (!paths || !draftTargetAbsent(paths, path)))) return conflict(state);
  }
  return persist(scope, parsed.data, sourceBlob);
}

function issue(path: string, code: string, message: string) {
  return { status: "invalid_candidate" as const, issues: [{ path, code, message }] };
}

// Both preview and submission reconstruct this exact candidate from the
// provider's immutable tree and the locked, persisted version, never client text.
export async function prepareConnectedDraft(scope: ConnectedDraftScope, input: Target, tree: Tree) {
  if (!permitted(scope)) return forbidden;
  const { path, version, sourceRevision } = input;
  if (!isEditableVaultPath(path) || !Number.isInteger(version) || version <= 0) return invalid;
  const state = await current(scope, path, "update");
  const { stored, source } = state;
  if (!state.matches || sourceRevision !== scope.headRevision) return conflict(state);
  if (!stored || stored.version !== version) return conflict(state, "version");

  const baseFiles = new Map(tree.paths.map(key => [key, ""]));
  const bodies = new Map(tree.files.map(file => [file.path, file.body]));
  if (baseFiles.size !== tree.paths.length || bodies.size !== tree.files.length) return invalid;
  for (const [key, body] of bodies) {
    if (!baseFiles.has(key)) return invalid;
    baseFiles.set(key, body);
  }
  const files: FileChange[] = [{ path, before: source, after: stored.markdown }];
  if (source === null) {
    if (!draftTargetAbsent(tree.paths, path)) return conflict(state);
    const before = bodies.get(catalog);
    if (!before || before !== (await published(scope, catalog))?.source) return conflict(state);
    const after = appendVaultCatalogNote(before, path, stored.markdown);
    if (!after) return issue(path, "draft-catalog-row", "The new note and its catalog row must be valid managed memory.");
    files.push({ path: catalog, before, after });
  } else {
    if (source !== bodies.get(path)) return conflict(state);
    if (source === stored.markdown) return issue(path, "draft-unchanged", "The draft matches the published note.");
  }
  const headFiles = new Map(baseFiles);
  for (const file of files) headFiles.set(file.path, file.after);
  const acceptedChanges = await readLiveAcceptedChanges(scope.tx, scope.repositoryId, scope.connectionEpoch);
  const result = validateRepositoryChanges({ baseFiles, headFiles, changedPaths: files.map(file => file.path), acceptedChanges });
  if (!result.ok) {
    const issues = result.issues.filter(entry => entry.severity === "error").slice(0, 32)
      .map(({ path, code, message }) => ({ path, code, message }));
    return { status: "invalid_candidate" as const, issues };
  }
  return { status: "prepared" as const, draft: serializeDraft(stored), files };
}
