import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createControlledDraft } from "../../../scripts/controlled-draft.ts";
import { createGitHubDraftAdapter, type GitHubDraftInput } from "./github-app-draft.ts";
import type { createGitHubAppRepository } from "./github-app-repository.ts";
import { GitHubTransportError, type GitHubAppTransport } from "./github-app-transport.ts";

const token = "controlled-user";
const identity = { id: 8123, installationId: 8484, ownerId: 8111, owner: "review-org",
  name: "review-project", nodeId: "R_reviewProject", defaultBranch: "main" };
const writer = { identity, userId: 7101, role: "write", canRead: true, canWrite: true, canConfigure: false } as const;
const path = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const base = "a".repeat(40);
const moved = "e".repeat(40);
const body = "# Étude\r\n\r\nPreserve ✨ and line endings.\n";
const proposed: GitHubDraftInput = {
  userId: writer.userId, ownerId: identity.ownerId, nodeId: identity.nodeId, defaultBranch: "main",
  proposalId: "eae1b586-4c39-84fe-abd5-582defcfe34c", path, baseRevision: base, changes: [{ path, body }],
};
const branch = "nutshell/draft-" + proposed.proposalId;
const link = "https://github.com/review-org/review-project/pull/93";
const credentials = [token, identity.installationId, identity.id] as const;

function scenario() {
  const forbidden = vi.fn(() => { throw new Error("Unexpected non-user authority."); });
  const provider = createControlledDraft();
  const state = { drop: "", revision: base };
  const send = async (auth: string, route: string, init?: RequestInit) => {
    expect(auth).toBe(token);
    const result = await provider(new Request("https://api.github.com" + route, init), state.revision);
    return await result.json();
  };
  const graph: GitHubAppTransport["userGraphql"] = async (auth, query, variables) => {
    const response = await send(auth, "/graphql", { method: "POST", body: JSON.stringify({ query, variables }) });
    if (state.drop && query.startsWith("mutation " + state.drop)) {
      state.drop = "";
      throw new Error("Uncertain provider response with private details");
    }
    return response.data;
  };
  const transport = {
    appId: 7111, appRequest: forbidden, installationRequest: forbidden, installationPages: forbidden,
    userPages: vi.fn<GitHubAppTransport["userPages"]>((auth, route) => send(auth, route)),
    userRequest: vi.fn<GitHubAppTransport["userRequest"]>((auth, route) => send(auth, route)),
    userGraphql: vi.fn(graph),
  } satisfies GitHubAppTransport;
  const repositories = {
    verifyCurrentUserAccess: vi.fn<ReturnType<typeof createGitHubAppRepository>["verifyCurrentUserAccess"]>().mockResolvedValue(writer),
  };
  const adapter = createGitHubDraftAdapter(transport, repositories);
  const open = (input = proposed) => adapter.openDraft(...credentials, input);
  const mutations = () => transport.userGraphql.mock.calls.filter(([, query]) => query.startsWith("mutation "));
  async function first() {
    const result = await open();
    expect(result).toMatchObject({ status: "open", url: link, number: 93, branch, mergeRevision: null });
    if (result.status !== "open") throw new Error("Expected a controlled draft.");
    return { ...proposed, expectedHead: result.head, pullNumber: result.number };
  }
  return { graph, send, adapter, repositories, transport, forbidden, mutations, open, first, state };
}

describe("user-authorized Markdown proposals", () => {
  it("creates and revises the same draft PR using a guarded branch ID and only the checked bytes", async () => {
    const { adapter, first, mutations, open, repositories, forbidden } = scenario();
    const update = await first();
    expect(repositories.verifyCurrentUserAccess).toHaveBeenCalledWith(...credentials, expect.any(AbortSignal));
    expect(mutations()[0]?.[2]).toEqual({ input: {
      name: "refs/heads/" + branch, repositoryId: identity.nodeId, oid: base,
    } });
    expect(mutations()[1]?.[2]).toMatchObject({ input: {
      branch: { id: "REF_" + branch }, expectedHeadOid: base,
      fileChanges: { additions: [{ path, contents: Buffer.from(body).toString("base64") }] },
    } });
    expect(mutations()[2]?.[2]).toMatchObject({ input: { baseRefName: "main", headRefName: branch, draft: true } });
    await expect(open()).resolves.toMatchObject({ status: "open", head: update.expectedHead });
    await expect(open(update)).resolves.toMatchObject({ status: "open", head: update.expectedHead });
    const other = "nutshell-vault/features/elsewhere/CONTEXT.md";
    await expect(open({ ...update, path: other, changes: [{ path: other, body }] })).resolves.toEqual({ status: "conflict" });
    expect(mutations()).toHaveLength(3);
    const next = await open({ ...update, changes: [{ path, body: body + "Changes" }] });
    if (next.status !== "open") throw new Error("Expected a revision.");
    expect(next).toMatchObject({ number: 93, branch, url: link });
    expect(next.head).not.toBe(update.expectedHead);
    expect(mutations()[3]?.[2]).toMatchObject({ input: { expectedHeadOid: update.expectedHead } });
    expect(mutations()).toHaveLength(4);
    await expect(adapter.readDraft(...credentials, update)).resolves.toEqual({ status: "conflict" });
    await expect(adapter.readDraft(...credentials, { ...update, expectedHead: next.head })).resolves.toEqual(next);
    expect(forbidden).not.toHaveBeenCalled();
  });

  it.each(["CreateDraftRef", "CommitDraftFiles", "OpenDraftPull"])("recovers a lost %s response without a second write", async drop => {
    const { state, open, mutations } = scenario();
    state.drop = drop;
    await expect(open()).resolves.toEqual({ status: "unavailable" });
    await expect(open()).resolves.toMatchObject({ status: "open", branch, number: 93 });
    expect(mutations()).toHaveLength(3);
  });

  it("allows only the identical revision and parent on a retry after a lost commit response", async () => {
    const { state, first, open, mutations } = scenario();
    const update = await first();
    state.drop = "CommitDraftFiles";
    const revised = { ...update, changes: [{ path, body: body + "Revised" }] };
    await expect(open(revised)).resolves.toEqual({ status: "unavailable" });
    await expect(open(update)).resolves.toEqual({ status: "conflict" });
    await expect(open({ ...revised, expectedHead: moved })).resolves.toEqual({ status: "conflict" });
    await expect(open(revised)).resolves.toMatchObject({ status: "open", number: 93 });
    expect(mutations()).toHaveLength(4);
  });

  it("denies mismatched user, installation, repository, node, owner, branch and permissions before transport", async () => {
    const { repositories, open, transport } = scenario();
    for (const change of [{ id: 23 }, { nodeId: "other" }, { installationId: 42 }, { ownerId: 54 }]) {
      repositories.verifyCurrentUserAccess.mockResolvedValueOnce({ ...writer, identity: { ...identity, ...change } });
      await expect(open()).resolves.toEqual({ status: "unavailable" });
    }
    await expect(open({ ...proposed, userId: 999 })).resolves.toEqual({ status: "unavailable" });
    await expect(open({ ...proposed, defaultBranch: "next" })).resolves.toEqual({ status: "stale" });
    repositories.verifyCurrentUserAccess.mockResolvedValueOnce({ ...writer, canWrite: false });
    await expect(open()).resolves.toEqual({ status: "forbidden" });
    expect(transport.userPages).not.toHaveBeenCalled();
    expect(transport.userGraphql).not.toHaveBeenCalled();
  });

  it("rejects invalid file scope, unrelated additions and unbound branch targets", async () => {
    const { open, mutations } = scenario();
    for (const key of ["AGENTS.md", ".github/workflows/run.yml", "nutshell-vault/../README.md",
      "nutshell-vault/archive/old.md", "nutshell-vault/.git/config.md", "nutshell-vault/%2e%2e/out.md",
      "nutshell-vault/workflows/FLOW.md", "nutshell-vault/policies/edit.md", "nutshell-vault/notes/AGENTS.md",
      "nutshell-vault/_INDEX.md", "nutshell-vault/CURRENT_TASK.md"]) {
      await expect(open({ ...proposed, path: key, changes: [{ path: key, body }] })).resolves.toEqual({ status: "conflict" });
    }
    for (const override of [{ changes: [] }, { changes: [{ path, body }, { path: "README.md", body }] },
      { changes: [{ path, body: "\0" }] }, { expectedHead: moved }, { pullNumber: 2 }, { proposalId: "main" },
      { defaultBranch: branch }]) {
      await expect(open({ ...proposed, ...override })).resolves.toEqual({ status: "conflict" });
    }
    expect(mutations()).toHaveLength(0);
  });

  it("checks the base before each mutation and never falls back to another authority", async () => {
    const { graph, state, open, mutations, transport, forbidden } = scenario();
    transport.userGraphql.mockImplementation(async (...args) => {
      const result = await graph(...args);
      if (args[1].startsWith("mutation CreateDraftRef")) state.revision = moved;
      return result;
    });
    await expect(open()).resolves.toEqual({ status: "stale" });
    expect(mutations()).toHaveLength(1);
    transport.userGraphql.mockRejectedValueOnce(new GitHubTransportError("forbidden"));
    await expect(open()).resolves.toEqual({ status: "forbidden" });
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("rejects a changed author, parent, unrelated file, or mismatched blob on recovery", async () => {
    const { first, mutations, open, send, transport } = scenario();
    const { expectedHead } = await first();
    const original = await send(token, "/repos/review-org/review-project/commits/" + expectedHead);
    for (const override of [{ author: { id: 22 } }, { parents: [{ sha: moved }] },
      { files: [...original.files, { ...original.files[0], filename: "README.md" }] },
      { files: [{ ...original.files[0], sha: moved }] }]) {
      transport.userRequest.mockResolvedValueOnce({ ...original, ...override });
      await expect(open()).resolves.toEqual({ status: "conflict" });
    }
    expect(mutations()).toHaveLength(3);
  });

  it("rejects unrelated pulls and reports a merge after the base moved and branch was deleted", async () => {
    const { adapter, first, mutations, open, send, state, transport } = scenario();
    const update = await first();
    const original = await send(token, "/repos/review-org/review-project/pulls/93");
    for (const override of [{ body: "Not a Nutshell proposal" }, { number: 42 }, { user: { id: 11 } },
      { head: { ...original.head, repo: { id: 111 } } }, { head: { ...original.head, sha: moved } },
      { base: { ...original.base, ref: "other" } }, { state: "closed" }]) {
      transport.userPages.mockResolvedValueOnce([{ ...original, ...override }]);
      await expect(open(update)).resolves.toEqual({ status: "conflict" });
    }
    transport.userPages.mockResolvedValueOnce([original, original]);
    await expect(open(update)).resolves.toEqual({ status: "conflict" });
    expect(mutations()).toHaveLength(3);
    state.revision = moved;
    await expect(adapter.readDraft(...credentials, update)).resolves.toEqual({ status: "stale" });
    transport.userGraphql.mockClear();
    const closed = { ...original, state: "closed", merge_commit_sha: moved };
    transport.userRequest.mockResolvedValueOnce(closed).mockResolvedValueOnce({ ...closed, merged_at: "2026-10-01T00:00:00Z" });
    await expect(adapter.readDraft(...credentials, update)).resolves.toMatchObject({ status: "closed", mergeRevision: null });
    await expect(adapter.readDraft(...credentials, update)).resolves.toMatchObject({ status: "merged", mergeRevision: moved });
    expect(transport.userGraphql).not.toHaveBeenCalled();
  });

  it("requires both the new note and its generated catalog row in one commit", async () => {
    const { graph, open, transport } = scenario();
    const note = "nutshell-vault/features/new/CONTEXT.md";
    const catalog = "nutshell-vault/_INDEX.md";
    const changes = [{ path: note, body }, { path: catalog, body: "Catalog\n" }];
    const oid = "d".repeat(40);
    const current = { id: "REF_draft", name: branch, prefix: "refs/heads/", target: { oid } };
    const node = { id: identity.nodeId, defaultBranchRef: { ...current, id: "main", name: "main", target: { oid: base } }, ref: current };
    let written = false;
    transport.userGraphql.mockImplementation(async (...args) => {
      if (args[1].startsWith("mutation CommitDraftFiles")) {
        const input = args[2]?.input as { message: { headline: string; body: string } };
        expect(input).toMatchObject({ fileChanges: { additions: changes.map(({ path, body }) =>
          ({ path, contents: Buffer.from(body).toString("base64") })) } });
        written = true;
        transport.userRequest.mockResolvedValueOnce({
          sha: oid, parents: [{ sha: base }], author: { id: 7101 },
          commit: { message: input.message.headline + "\n\n" + input.message.body },
          files: changes.map(({ path, body }, index) => ({ filename: path, status: index ? "modified" : "added",
            sha: createHash("sha1").update("blob " + Buffer.byteLength(body) + "\0" + body).digest("hex") })),
        });
        return { createCommitOnBranch: { commit: { oid } } };
      }
      if (args[1].startsWith("mutation OpenDraftPull")) {
        const data = args[2]?.input as { body: string };
        const repo = { id: identity.id };
        transport.userPages.mockResolvedValueOnce([{ state: "open", number: 93, html_url: link, user: { id: 7101 },
          body: data.body, merged_at: null, head: { sha: oid, ref: branch, repo }, base: { sha: base, ref: "main", repo } }]);
        return { createPullRequest: { pullRequest: { number: 93, url: link, state: "OPEN",
          baseRefName: "main", headRefName: branch, headRefOid: oid, baseRepository: { id: node.id }, headRepository: { id: node.id } } } };
      }
      if (args[1].startsWith("query DraftRefs")) return { node: written ? node : { ...node, ref: { ...current, target: { oid: base } } } };
      return graph(...args);
    });
    await expect(open({ ...proposed, path: note, changes })).resolves.toMatchObject({ status: "open", head: oid });
  });
});
