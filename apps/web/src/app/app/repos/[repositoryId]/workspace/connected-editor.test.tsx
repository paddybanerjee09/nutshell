import { connectedProposalSchema, connectedSaveSchema, type ConnectedProposal } from "@nutshell/core/connected-editor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  completePreview, draftBody, editorRequest, githubPullUrl, matchesReview, proposalReview, reviewedCommand,
  type DraftConflict, type Editing, type Preview,
} from "./connected-editor";
import { ChangedFiles, ProposalStatus } from "./connected-review";
import { workspaceData } from "./workspace-data";
import { WorkspaceShell } from "./workspace-shell";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const session = "a".repeat(43);
const repository = { id: "71", name: "project" };
const path = "nutshell-vault/notes/Plan.md";
const revision = "1".repeat(40);
const head = "2".repeat(40);
const markdown = "# Plan\r\n\r\n<details>\r\n";
const entry: Editing = { kind: "editing", sourceRevision: revision, version: 2, baseline: markdown, markdown,
  conflict: null, saving: false, error: null };
const proposal: ConnectedProposal = { id: "first", path, status: "open", baseRevision: revision, draftVersion: 1,
  headRevision: head, mergeRevision: null, url: "https://github.com/orchard/project/pull/2", branch: "nutshell/note" };
const preview: Preview = { status: "ready", digest: "3".repeat(64), files: [
  { path, before: null, after: markdown },
  { path: "nutshell-vault/_INDEX.md", before: "Existing row", after: "Existing row\nPlan row" },
] };

function workspace(documentPath: string) {
  return workspaceData(repository, "reader", { status: "current", revision, headRevision: revision, snapshot: {
    config: { schema_version: 1, vault_root: "nutshell-vault", entity_kinds: [], coverage: { include: [], exclude: [] } },
    documents: [{ path: documentPath, markdown }], entities: [], changes: [],
  } }, true, "github");
}

describe("connected Markdown editor", () => {
  it("offers safe editable documents only to the live writer session and keeps simulated actions out", () => {
    const data = workspace(path);
    const allowed = renderToStaticMarkup(<WorkspaceShell data={data} editorSession={session} />);
    expect(allowed).toContain("New Markdown note");
    expect(allowed).toContain("Edit draft");
    expect(allowed).not.toMatch(/Simulate|Upload screenshot|Propose change/u);
    expect(allowed).not.toContain(session);
    expect(renderToStaticMarkup(<WorkspaceShell data={data} />)).not.toMatch(/Edit draft|New Markdown note/u);
    expect(renderToStaticMarkup(<WorkspaceShell data={{ ...data, canEdit: false }} editorSession={session} />))
      .not.toMatch(/Edit draft|New Markdown note/u);
    expect(renderToStaticMarkup(<WorkspaceShell data={workspace("nutshell-vault/CURRENT_TASK.md")}
      editorSession={session} />)).not.toContain("Edit draft");
    const fixture = renderToStaticMarkup(<WorkspaceShell data={{ ...data, provider: "fixture" }} />);
    expect(fixture).toContain("Edit draft");
    expect(fixture).not.toContain("Checking pull request");
  });

  it("sends the original session only in headers, disables caches and hides the editor on lost access", async () => {
    const editor = { repositoryId: "71", repositoryName: repository.name, session, denied: vi.fn() };
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("private", { status: 404 }));
    const endpoint = "/api/repos/71/markdown?path=" + encodeURIComponent(path);
    await expect(editorRequest(editor, endpoint, {}, request)).rejects.toThrow("Editor access unavailable");
    expect(editor.denied).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({
      cache: "no-store", redirect: "error", credentials: "same-origin",
    }));
    expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("x-nutshell-session")).toBe(session);
    await expect(editorRequest(editor, "/api/repos/72/markdown", {}, request)).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    expect(editor.denied).toHaveBeenCalledTimes(2);
    editor.denied.mockClear();
    request.mockResolvedValueOnce(Response.json({ status: "unavailable" }, { status: 503 }));
    expect((await editorRequest(editor, endpoint, {}, request)).status).toBe(503);
    expect(editor.denied).not.toHaveBeenCalled();
  });

  it("keeps the editor bytes, requires explicit conflict approval and pins the latest private version", () => {
    const conflict: DraftConflict = { status: "conflict", reason: "source", currentRevision: head, source: "New source",
      draft: { markdown: "Another draft", version: 4, sourceRevision: revision } };
    const local = { ...entry, conflict, baseline: "Old" };
    expect(draftBody(path, local)).toBeNull();
    expect(draftBody(path, local, { ...conflict })).toBeNull();
    expect(connectedSaveSchema.parse(draftBody(path, local, conflict))).toEqual({
      path, markdown, sourceRevision: head, version: 4, rebase: true,
    });
    expect(draftBody(path, { ...local, conflict: null })).toEqual({ path, markdown, sourceRevision: revision, version: 2 });
    const stale = { ...conflict, indexed: false };
    expect(draftBody(path, { ...local, conflict: stale }, stale)).toBeNull();
    const unsaved = { ...conflict, draft: null };
    expect(draftBody(path, { ...local, conflict: unsaved }, unsaved)).toMatchObject({ version: 0, rebase: true });
    const appeared = { ...conflict, draft: { ...entry, sourceBlob: null } };
    expect(draftBody(path, { ...local, conflict: appeared }, appeared)).toBeNull();
    const absent = { ...appeared, source: null };
    expect(draftBody(path, { ...local, conflict: absent }, absent)).toMatchObject({ rebase: true });
  });

  it("separates review from publication and invalidates stale, unsaved or mismatched previews", () => {
    const review = proposalReview(path, entry, proposal)!;
    expect(connectedProposalSchema.parse(reviewedCommand(review))).toEqual({
      action: "preview", path, version: 2, sourceRevision: revision, expectedHead: head,
    });
    expect(connectedProposalSchema.parse(reviewedCommand(review, preview))).toEqual({
      ...review, action: "propose", digest: preview.digest,
    });
    expect(proposalReview(path, { ...entry, saving: true }, null)).toBeNull();
    expect(proposalReview(path, { ...entry, markdown: "Unsaved" }, null)).toBeNull();
    expect(proposalReview(path, entry, { ...proposal, status: "closed" })?.expectedHead).toBeNull();
    expect(matchesReview(review, { ...review, expectedHead: null })).toBe(false);
    expect(matchesReview(review, { ...review, version: 3 })).toBe(false);
    expect(completePreview(preview, path, markdown)).toBe(true);
    expect(completePreview(preview, path, "Different")).toBe(false);
  });

  it("renders both changed files as escaped text and accepts only GitHub pull request links", () => {
    const html = renderToStaticMarkup(<ChangedFiles preview={preview} />);
    for (const expected of ["2 changed files", path, "nutshell-vault/_INDEX.md", "File absent", "&lt;details&gt;", "Plan row"]) {
      expect(html).toContain(expected);
    }
    const status = renderToStaticMarkup(<ProposalStatus proposal={proposal} indexedRevision={revision} />);
    expect(status).toContain("Pull request open");
    expect(status).toContain(head);
    expect(status).toContain(proposal.url);
    const merged = { ...proposal, status: "merged" as const, mergeRevision: head };
    expect(renderToStaticMarkup(<ProposalStatus proposal={merged} indexedRevision={revision} />)).not.toContain("Change indexed");
    expect(renderToStaticMarkup(<ProposalStatus proposal={merged} indexedRevision={head} />)).toContain("Change indexed");
    expect(githubPullUrl("https://github.com@other.example/t/p/pull/1")).toBeNull();
    expect(githubPullUrl("javascript:alert(1)")).toBeNull();
  });
});
