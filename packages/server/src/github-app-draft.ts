import { createHash } from "node:crypto";
import { isEditableVaultPath } from "@nutshell/core/connected-editor";
import { z } from "zod";
import { createGitHubAppRepository, isGitHubBranch, type GitHubRepositoryIdentity } from "./github-app-repository.ts";
import {
  createGitHubProposalWriter, directedPullUrl, matchesScope, refSchema, restRepository, revisionSchema,
} from "./github-app-setup.ts";
import { GitHubTransportError, type GitHubAppTransport } from "./github-app-transport.ts";

export type GitHubDraftInput = {
  userId: number; ownerId: number; nodeId: string; defaultBranch: string;
  proposalId: string; path: string; baseRevision: string; expectedHead?: string; pullNumber?: number;
  changes: readonly { path: string; body: string }[];
};
export type GitHubDraftReadInput = Omit<GitHubDraftInput, "changes">;
type DraftPull = {
  status: "open" | "closed" | "merged"; number: number; url: string; branch: string; head: string; mergeRevision: string | null;
};
export type GitHubDraftResult = DraftPull | { status: "conflict" | "stale" | "forbidden" | "unavailable" };
type RepositoryAccess = Pick<ReturnType<typeof createGitHubAppRepository>, "verifyCurrentUserAccess">;
const title = "Propose a Nutshell note update";
const catalogPath = "nutshell-vault/_INDEX.md";
const numeric = z.int().positive();
const repo = z.object({ id: numeric });
const refs = z.object({ node: z.object({
  id: z.string(), defaultBranchRef: refSchema, ref: refSchema.nullable(),
}) });
const refsDocument = `query DraftRefs($repositoryId: ID!, $qualifiedName: String!) {
  node(id: $repositoryId) {
    ... on Repository {
      id defaultBranchRef { id name prefix target { oid } }
      ref(qualifiedName: $qualifiedName) { id name prefix target { oid } }
    }
  }
}`;
const endpoint = z.object({ ref: z.string(), sha: revisionSchema, repo });
const pull = z.object({
  user: repo, number: numeric, html_url: z.string(), state: z.enum(["open", "closed"]), body: z.string(),
  head: endpoint, base: endpoint, merged_at: z.iso.datetime({ offset: true }).nullable(),
  merge_commit_sha: revisionSchema.nullish(),
});
const commit = z.object({
  author: repo, sha: revisionSchema, parents: z.tuple([z.object({ sha: revisionSchema })]),
  commit: z.object({ message: z.string() }),
  files: z.array(z.object({ filename: z.string(), sha: revisionSchema, status: z.enum(["added", "modified"]) })).min(1).max(2),
});
const conflict = { status: "conflict" } as const;
const stale = { status: "stale" } as const;
const unavailable = { status: "unavailable" } as const;
const forbidden = { status: "forbidden" } as const;

function valid(input: GitHubDraftReadInput) {
  const { path, baseRevision, expectedHead, pullNumber } = input;
  return z.uuid().safeParse(input.proposalId).success && isGitHubBranch(input.defaultBranch) &&
    revisionSchema.safeParse(baseRevision).success && (expectedHead === undefined ? pullNumber === undefined :
      revisionSchema.safeParse(expectedHead).success && expectedHead !== baseRevision && numeric.safeParse(pullNumber).success) &&
    typeof path === "string" && isEditableVaultPath(path);
}

function candidate({ path, changes }: GitHubDraftInput) {
  return Array.isArray(changes) && changes[0]?.path === path &&
    (changes.length === 1 || (changes.length === 2 && changes[1]?.path === catalogPath)) &&
    changes.every(file => typeof file.body === "string" && file.body.isWellFormed() && !file.body.includes("\0") &&
      Buffer.byteLength(file.body) <= 256 * 1024);
}

function blobId(body: string, revision: string) {
  const bytes = Buffer.from(body);
  return createHash(revision.length === 40 ? "sha1" : "sha256")
    .update("blob " + bytes.length + "\0").update(bytes).digest("hex");
}

function failure(error: unknown): GitHubDraftResult {
  if (error instanceof GitHubTransportError) {
    if (error.code === "forbidden") return forbidden;
    if (error.code === "conflict") return conflict;
  }
  return unavailable;
}

function draftScope(transport: GitHubAppTransport, token: string, identity: GitHubRepositoryIdentity,
  input: GitHubDraftReadInput, signal: AbortSignal) {
  const { userId, baseRevision, proposalId, pullNumber } = input;
  const branch = "nutshell/draft-" + proposalId;
  const marker = "Nutshell draft: " + identity.id + "/" + proposalId + " at " + baseRevision;
  const description = marker + "\n\nReview this Markdown proposal before merging it into the default branch.";
  const base = restRepository(identity);
  const get = (path: string) => transport.userRequest(token, base + path, { signal });
  const writer = createGitHubProposalWriter(transport, token, identity, "Draft", signal);

  function parsePull(raw: unknown) {
    const parsed = pull.safeParse(raw);
    if (!parsed.success) return null;
    const pr = parsed.data;
    if (pr.user.id !== userId || (pullNumber !== undefined && pr.number !== pullNumber) ||
        pr.base.repo.id !== identity.id || pr.head.repo.id !== identity.id || pr.head.ref !== branch ||
        pr.base.ref !== identity.defaultBranch || pr.body.replaceAll("\r\n", "\n") !== description ||
        (pr.merged_at && (pr.state !== "closed" || !pr.merge_commit_sha))) return null;
    const result: DraftPull = {
      status: pr.merged_at ? "merged" : pr.state, number: pr.number, branch, head: pr.head.sha,
      url: directedPullUrl(identity, pr.number, pr.html_url), mergeRevision: pr.merged_at ? pr.merge_commit_sha! : null,
    };
    return { result, base: pr.base.sha };
  }

  async function branches() {
    const reply = refs.safeParse(await transport.userGraphql(token, refsDocument, {
      repositoryId: identity.nodeId, qualifiedName: "refs/heads/" + branch,
    }, signal));
    if (!reply.success) return conflict;
    const { id, defaultBranchRef: main, ref } = reply.data.node;
    if (id !== identity.nodeId || (ref && (ref.name !== branch || ref.id === main.id))) return conflict;
    if (main.name !== identity.defaultBranch || main.target.oid !== baseRevision) return stale;
    return { status: "ready" as const, ref };
  }

  async function observe() {
    // Include closed and retargeted pulls. Never update a branch attached to
    // a second pull, or recreate a closed one after an uncertain response.
    const query = new URLSearchParams({ state: "all", head: identity.owner + ":" + branch, per_page: "100" });
    const rows = await transport.userPages(token, base + "/pulls?" + query, {
      repositoryId: identity.id, maxPages: 1, maxItems: 100, signal,
    });
    if (rows.length > 1 || (pullNumber && !rows.length)) return conflict;
    const found = rows.length ? parsePull(rows[0]) : null;
    if (rows.length && (!found || found.result.status !== "open")) return conflict;
    if (found && found.base !== baseRevision) return stale;
    const state = await branches();
    if (state.status !== "ready") return state;
    if (found && found.result.head !== state.ref?.target.oid) return conflict;
    return { ...state, pr: found?.result };
  }

  async function read(): Promise<GitHubDraftResult> {
    if (!pullNumber) return conflict;
    const found = parsePull(await get("/pulls/" + pullNumber));
    if (!found || found.result.head !== input.expectedHead) return conflict;
    // A merge normally advances the base and may automatically delete the ref.
    if (found.result.status !== "open") return found.result;
    const state = await branches();
    if (state.status !== "ready") return state;
    if (found.base !== baseRevision) return stale;
    return state.ref?.target.oid === found.result.head ? found.result : conflict;
  }

  async function open(changes: GitHubDraftInput["changes"]): Promise<GitHubDraftResult> {
    const parent = input.expectedHead ?? baseRevision;
    const blobs = new Map(changes.map(file => [file.path, blobId(file.body, baseRevision)]));
    function message(previous: string, contents: ReadonlyMap<string, string>) {
      const files = changes.map(({ path }) => [path, contents.get(path)]);
      const digest = createHash("sha256").update(JSON.stringify([userId, previous, ...files])).digest("hex");
      return marker + "\nCandidate: " + digest;
    }
    async function inspectCommit(head: string, expectedParent?: string) {
      const parsed = commit.safeParse(await get("/commits/" + head + "?per_page=100"));
      if (!parsed.success) return null;
      const row = parsed.data;
      const previous = row.parents[0].sha;
      if (row.sha !== head || row.author.id !== userId || (expectedParent && previous !== expectedParent)) return null;
      const actual = new Map<string, string>();
      for (const file of row.files) {
        const added = previous === baseRevision && changes.length === 2 && file.filename === input.path;
        if (actual.has(file.filename) || !blobs.has(file.filename) || file.status !== (added ? "added" : "modified")) return null;
        actual.set(file.filename, file.sha);
      }
      // A later edit may leave a new note's catalog entry unchanged.
      if (previous !== baseRevision && blobs.has(catalogPath) && !actual.has(catalogPath)) {
        const entry = z.object({ type: z.literal("file"), path: z.literal(catalogPath), sha: revisionSchema })
          .safeParse(await get("/contents/" + catalogPath + "?ref=" + head));
        if (!entry.success) return null;
        actual.set(catalogPath, entry.data.sha);
      }
      if (actual.size !== blobs.size || row.commit.message.trimEnd() !== title + "\n\n" + message(previous, actual)) return null;
      return changes.every(file => actual.get(file.path) === blobs.get(file.path)) ? "same" : "different";
    }

    let state = await observe();
    if (state.status !== "ready") return state;
    if (!state.ref) {
      if (pullNumber) return conflict;
      const created = await writer.createBranch(branch, baseRevision);
      state = await observe();
      if (state.status !== "ready") return state;
      if (state.ref?.id !== created.id) return conflict;
    }
    const ref = state.ref;
    if (!ref) return conflict;
    let head = ref.target.oid;
    if (head === parent) {
      if (!!state.pr !== !!pullNumber) return conflict;
      if (state.pr) {
        const prior = await inspectCommit(head);
        if (!prior) return conflict;
        const current = await observe();
        if (current.status !== "ready") return current;
        if (current.ref?.id !== ref.id || current.pr?.head !== head) return conflict;
        if (prior === "same") return current.pr;
      }
      head = await writer.commit(ref, title, message(parent, blobs), changes);
    }
    // Never repeat a write on an advanced ref. Recognize only our single
    // child of the requested parent with the very same Git blobs.
    if (head === parent || await inspectCommit(head, parent) !== "same") return conflict;
    const latest = await observe();
    if (latest.status !== "ready") return latest;
    if (latest.ref?.id !== ref.id || latest.ref.target.oid !== head) return conflict;
    if (latest.pr) return latest.pr;
    if (state.pr || pullNumber) return conflict;
    const created = await writer.openPull(branch, head, title, description);
    const confirmed = await observe();
    if (confirmed.status !== "ready") return confirmed;
    return confirmed.pr?.number === created.number && confirmed.pr.head === head &&
      confirmed.ref?.id === ref.id ? confirmed.pr : conflict;
  }

  return { read, open };
}

export function createGitHubDraftAdapter(transport: GitHubAppTransport, repositories: RepositoryAccess = createGitHubAppRepository(transport)) {
  async function execute(token: string, installationId: number, repositoryId: number, input: GitHubDraftReadInput,
    changes?: GitHubDraftInput["changes"]): Promise<GitHubDraftResult> {
    try {
      if (!valid(input) || (changes && !candidate({ ...input, changes })) ||
          input.defaultBranch === "nutshell/draft-" + input.proposalId) return conflict;
      const signal = AbortSignal.timeout(45_000);
      const access = await repositories.verifyCurrentUserAccess(token, installationId, repositoryId, signal);
      if (!matchesScope(access, installationId, repositoryId, input)) return unavailable;
      if (!access.canWrite) return forbidden;
      if (access.identity.defaultBranch !== input.defaultBranch) return stale;
      const scope = draftScope(transport, token, access.identity, input, signal);
      return await (changes ? scope.open(changes) : scope.read());
    } catch (error) {
      return failure(error);
    }
  }
  return {
    readDraft(token: string, installationId: number, repositoryId: number, input: GitHubDraftReadInput) {
      return execute(token, installationId, repositoryId, input);
    },
    async openDraft(token: string, installationId: number, repositoryId: number, input: GitHubDraftInput): Promise<GitHubDraftResult> {
      if (!input?.changes) return conflict;
      return execute(token, installationId, repositoryId, input, input.changes);
    },
  };
}
