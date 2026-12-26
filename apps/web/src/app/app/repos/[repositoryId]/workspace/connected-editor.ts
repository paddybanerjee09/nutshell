import type { ConnectedProposal, EditorAction } from "@nutshell/core/connected-editor";

export type EditorScope = { session: string; repositoryId: string; repositoryName: string; denied: () => void };
export type SavedDraft = { markdown: string; sourceRevision: string; version: number; sourceBlob?: string | null };
export type DraftConflict = { status: "conflict"; reason: "source" | "version"; currentRevision: string | null;
  draft: SavedDraft | null; source?: string | null; indexed?: boolean };
export type Editing = SavedDraft & { kind: "editing"; baseline: string; saving: boolean; conflict: DraftConflict | null; error: string | null };
export type Review = Omit<Extract<EditorAction, { action: "preview" }>, "action">;
export type Preview = { status: "ready"; files: { path: string; before: string | null; after: string }[]; digest: string };
export type ReviewIssue = { path: string; code: string; message: string };

export async function editorRequest(editor: EditorScope, url: string, init: RequestInit, request = fetch) {
  const endpoint = "/api/repos/" + encodeURIComponent(editor.repositoryId) + "/markdown";
  const route = url.split("?")[0];
  if (!/^[A-Za-z0-9_-]{43}$/u.test(editor.session) || (route !== endpoint && route !== endpoint + "-proposal")) {
    editor.denied();
    throw new Error("Editor access unavailable");
  }
  const headers = new Headers(init.headers);
  headers.set("x-nutshell-session", editor.session);
  const response = await request(url, { ...init, headers, cache: "no-store", credentials: "same-origin", redirect: "error" });
  if ([401, 403, 404].includes(response.status)) {
    editor.denied();
    throw new Error("Editor access unavailable");
  }
  return response;
}

export function draftBody(path: string, entry: Editing, approved?: DraftConflict) {
  const { markdown, version, sourceRevision, conflict } = entry;
  if (!approved) return conflict || markdown === entry.baseline ? null : { path, markdown, sourceRevision, version };
  if (approved !== conflict || approved.reason !== "source" || !approved.currentRevision || approved.indexed === false ||
    approved.source === undefined || (approved.source === null && !approved.draft) ||
    (approved.draft?.sourceBlob !== undefined && (approved.draft.sourceBlob === null) !== (approved.source === null))) return null;
  return { path, markdown, sourceRevision: approved.currentRevision, version: approved.draft?.version ?? 0, rebase: true };
}

export function proposalReview(path: string, draft: Editing | null, proposal: ConnectedProposal | null): Review | null {
  if (!draft || !draft.version || draft.conflict || draft.saving || draft.markdown !== draft.baseline) return null;
  if (proposal && proposal.status !== "closed" && proposal.draftVersion === draft.version &&
    proposal.baseRevision === draft.sourceRevision) return null;
  return { path, version: draft.version, sourceRevision: draft.sourceRevision,
    expectedHead: proposal?.status === "open" ? proposal.headRevision : null };
}

export function matchesReview(review: Review | null, expected: Review) {
  return review?.path === expected.path && review.version === expected.version &&
    review.sourceRevision === expected.sourceRevision && review.expectedHead === expected.expectedHead;
}

export function reviewedCommand(review: Review, preview?: Preview): EditorAction {
  return preview ? { ...review, action: "propose", digest: preview.digest } : { ...review, action: "preview" };
}

export function completePreview(preview: Preview, path: string, markdown: string) {
  return preview.status === "ready" && /^[0-9a-f]{64}$/u.test(preview.digest) && preview.files.length > 0
    && preview.files.some(file => file.path === path && file.after === markdown)
    && preview.files.every(file => typeof file.path === "string" && typeof file.after === "string"
      && (file.before === null || typeof file.before === "string"));
}

export function githubPullUrl(url: string) {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/u.test(url) && new URL(url).href === url ? url : null;
}
