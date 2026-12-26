import { buildRepositorySetupTree, isPreviousManagedUpgrade, upgradeManagedInstructions } from "@nutshell/core/fixture-setup-tree";
import { projectRepositoryTree } from "@nutshell/core/snapshot";
import { z } from "zod";
import { createGitHubAppRepository, type GitHubRepositoryAccess, type GitHubRepositoryIdentity } from "./github-app-repository.ts";
import type { GitHubAppTransport } from "./github-app-transport.ts";

const setupPrefix = "nutshell/setup-";
const setupTimeout = 45_000;
export const revisionSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
const nodeId = z.string().min(1).max(256);
export const refSchema = z.object({
  id: nodeId, name: z.string(), prefix: z.literal("refs/heads/"),
  target: z.object({ oid: revisionSchema }),
});
const restPullSchema = z.object({
  number: z.int().positive(), html_url: z.string(), state: z.literal("open"),
  base: z.object({ ref: z.string(), repo: z.object({ id: z.int().positive() }) }),
  head: z.object({ ref: z.string(), sha: revisionSchema, repo: z.object({ id: z.int().positive() }) }),
});
const createdPullSchema = z.object({
  createPullRequest: z.object({ pullRequest: z.object({
    number: z.int().positive(), url: z.string(), state: z.literal("OPEN"),
    baseRefName: z.string(), baseRepository: z.object({ id: nodeId }),
    headRefName: z.string(), headRefOid: revisionSchema, headRepository: z.object({ id: nodeId }),
  }) }),
});
const preparedCommitSchema = z.object({
  sha: revisionSchema, parents: z.tuple([z.object({ sha: revisionSchema })]),
  commit: z.object({ message: z.string() }),
  files: z.array(z.object({ filename: z.string(), status: z.enum(["added", "modified"]) })).max(100),
});

const readRefDocument = `query SetupNamedRef($repositoryId: ID!, $qualifiedName: String!) {
  node(id: $repositoryId) {
    ... on Repository { id ref(qualifiedName: $qualifiedName) { id name prefix target { oid } } }
  }
}`;
const createRefDocument = (kind: string) => `mutation Create${kind}Ref($input: CreateRefInput!) {
  createRef(input: $input) { ref { id name prefix target { oid } } }
}`;
const commitDocument = (kind: string) => `mutation Commit${kind}Files($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`;
const createPullDocument = (kind: string) => `mutation Open${kind}Pull($input: CreatePullRequestInput!) {
  createPullRequest(input: $input) {
    pullRequest { number url state baseRefName baseRepository { id } headRefName headRefOid headRepository { id } }
  }
}`;

type Branch = z.infer<typeof refSchema>;
type SetupPull = {
  status: "awaiting_merge"; number: number; url: string; branch: string; head: string; sourceRevision: string;
};
export type GitHubSetupResult = SetupPull | { status: "configured" | "stale"; sourceRevision: string }
  | { status: "unavailable" | "forbidden" | "conflict" };
type SetupPreview = { path: string; action: "create" | "append" | "upgrade"; content: string };
export type GitHubSetupReadResult = GitHubSetupResult | {
  status: "ready"; canConfigure: boolean; sourceRevision: string; files: SetupPreview[];
};
type SetupPlan = { status: "configured" } | { status: "conflict" }
  | { status: "ready"; changes: { path: string; body: string }[]; files: SetupPreview[] };
export type GitHubSetupExpectation = { userId: number; ownerId: number; nodeId: string; sourceRevision?: string };
type RepositoryAccess = Pick<ReturnType<typeof createGitHubAppRepository>,
  "verifyCurrentUserAccess" | "readDefaultRevision" | "readImmutableTree">;
type TextTree = Awaited<ReturnType<RepositoryAccess["readImmutableTree"]>>;

function parseProvider<T>(schema: z.ZodType<T>, response: unknown): T {
  const parsed = schema.safeParse(response);
  if (!parsed.success) throw new Error("GitHub returned an invalid proposal response.");
  return parsed.data;
}

export function restRepository(identity: GitHubRepositoryIdentity) {
  return "/repos/" + encodeURIComponent(identity.owner) + "/" + encodeURIComponent(identity.name);
}

function setupMarker(identity: GitHubRepositoryIdentity) {
  return "Nutshell setup: " + identity.id;
}

export function directedPullUrl(identity: GitHubRepositoryIdentity, number: number, url: string) {
  const parsed = new URL(url);
  const expected = "/" + identity.owner + "/" + identity.name + "/pull/" + number;
  if (parsed.origin !== "https://github.com" || parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.pathname.toLowerCase() !== expected.toLowerCase()) {
    throw new Error("GitHub returned an unexpected pull request URL.");
  }
  return url;
}

function materialize(tree: TextTree) {
  // The inventory protects unmodified paths without fetching unmanaged blobs.
  const files = new Map(tree.paths.map((path) => [path, ""]));
  for (const { path, body } of tree.files) files.set(path, body);
  return files;
}

function setupPlan(identity: GitHubRepositoryIdentity, original: ReadonlyMap<string, string>): SetupPlan {
  if (original.has(".nutshell/config.json")) {
    if (!projectRepositoryTree(original).ok) return { status: "conflict" };
    const path = "AGENTS.md";
    const update = upgradeManagedInstructions(original.get(path) ?? "");
    if (!update || !projectRepositoryTree(new Map(original).set(path, update.body)).ok) return { status: "configured" };
    return {
      status: "ready", changes: [{ path, body: update.body }],
      files: [{ path, action: "upgrade", content: update.managed }],
    };
  }

  let candidate;
  try {
    candidate = buildRepositorySetupTree([...original].map(([path, body]) => ({ path, body })), {
      name: identity.name, description: "Source-linked knowledge for " + identity.name + ".", entityId: "repo_" + identity.id,
    }, "github");
  } catch {
    return { status: "conflict" };
  }
  const changes = candidate.filter(({ path, body }) => original.get(path) !== body);
  const files: SetupPreview[] = [];
  for (const { path, body } of changes) {
    const previous = original.get(path);
    if (previous === undefined) files.push({ path, action: "create", content: body });
    else if (path === "AGENTS.md" && body.startsWith(previous)) {
      files.push({ path, action: "append", content: body.slice(previous.length) });
    } else return { status: "conflict" };
  }
  return { status: "ready", changes, files };
}

export function matchesScope(access: GitHubRepositoryAccess | null, installationId: number, repositoryId: number,
  expected?: GitHubSetupExpectation): access is GitHubRepositoryAccess {
  return Boolean(access && access.canRead && access.identity.id === repositoryId && access.identity.installationId === installationId &&
    (!expected || (access.userId === expected.userId && access.identity.ownerId === expected.ownerId && access.identity.nodeId === expected.nodeId)));
}

// Both proposal flows write exclusively with the current user's authority. The
// caller verifies the candidate, default revision and prior PR before mutation.
export function createGitHubProposalWriter(transport: GitHubAppTransport, userToken: string,
  identity: GitHubRepositoryIdentity, kind: "Setup" | "Draft", signal: AbortSignal) {
  const mutate = (query: string, input: object) => transport.userGraphql(userToken, query, { input }, signal);
  return {
    async createBranch(branch: string, base: string) {
      if (branch === identity.defaultBranch) throw new Error("A proposal requires a separate branch.");
      const { createRef: { ref } } = parseProvider(z.object({ createRef: z.object({ ref: refSchema }) }),
        await mutate(createRefDocument(kind), { repositoryId: identity.nodeId, name: "refs/heads/" + branch, oid: base }));
      if (ref.name !== branch || ref.target.oid !== base) throw new Error("GitHub created an unexpected proposal branch.");
      return ref;
    },
    async commit(ref: Branch, headline: string, body: string, changes: readonly { path: string; body: string }[]) {
      if (ref.name === identity.defaultBranch) throw new Error("A proposal requires a separate branch.");
      const result = parseProvider(z.object({ createCommitOnBranch: z.object({ commit: z.object({ oid: revisionSchema }) }) }),
        await mutate(commitDocument(kind), {
          branch: { id: ref.id }, expectedHeadOid: ref.target.oid, message: { headline, body },
          fileChanges: { additions: changes.map(({ path, body }) => ({ path, contents: Buffer.from(body, "utf8").toString("base64") })) },
        }));
      return result.createCommitOnBranch.commit.oid;
    },
    async openPull(branch: string, head: string, title: string, body: string) {
      const { createPullRequest: { pullRequest: pr } } = parseProvider(createdPullSchema, await mutate(createPullDocument(kind), {
        repositoryId: identity.nodeId, baseRefName: identity.defaultBranch, headRefName: branch,
        title, body, ...(kind === "Draft" ? { draft: true } : {}),
      }));
      if (pr.baseRepository.id !== identity.nodeId || pr.headRepository.id !== identity.nodeId ||
          pr.baseRefName !== identity.defaultBranch || pr.headRefName !== branch || pr.headRefOid !== head) {
        throw new Error("GitHub created an unexpected pull request.");
      }
      return { number: pr.number, url: directedPullUrl(identity, pr.number, pr.url), branch, head };
    },
  };
}

export function createGitHubSetupAdapter(transport: GitHubAppTransport, repositories: RepositoryAccess = createGitHubAppRepository(transport)) {
  async function existingSetup(userToken: string, identity: GitHubRepositoryIdentity, signal: AbortSignal): Promise<SetupPull | null> {
    const query = new URLSearchParams({ state: "open", base: identity.defaultBranch });
    const rows = await transport.userPages(userToken, restRepository(identity) + "/pulls?" + query, {
      repositoryId: identity.id, maxPages: 5, maxItems: 500, signal,
    });
    const marker = setupMarker(identity);
    const marked = rows.filter((row) => {
      const parsed = z.object({ body: z.string().nullable() }).safeParse(row);
      return parsed.success && parsed.data.body?.split(/\r?\n/u).includes(marker);
    });
    if (!marked.length) return null;
    if (marked.length !== 1) throw new Error("GitHub returned more than one open Nutshell setup pull request.");
    const pr = parseProvider(restPullSchema, marked[0]);
    const sourceRevision = revisionSchema.safeParse(pr.head.ref.slice(setupPrefix.length));
    if (!pr.head.ref.startsWith(setupPrefix) || !sourceRevision.success || pr.base.ref !== identity.defaultBranch ||
        pr.head.repo.id !== identity.id || pr.base.repo.id !== identity.id || pr.head.ref === pr.base.ref) {
      throw new Error("GitHub returned a setup pull request for an unexpected repository or branch.");
    }
    return {
      status: "awaiting_merge", number: pr.number, url: directedPullUrl(identity, pr.number, pr.html_url),
      branch: pr.head.ref, head: pr.head.sha, sourceRevision: sourceRevision.data,
    };
  }

  async function readBranch(userToken: string, identity: GitHubRepositoryIdentity, name: string, signal: AbortSignal): Promise<Branch | null> {
    const response = parseProvider(z.object({ node: z.object({ id: nodeId, ref: refSchema.nullable() }) }),
      await transport.userGraphql(userToken, readRefDocument, { repositoryId: identity.nodeId, qualifiedName: "refs/heads/" + name }, signal));
    if (response.node.id !== identity.nodeId || (response.node.ref && response.node.ref.name !== name)) {
      throw new Error("GitHub returned an unexpected setup branch.");
    }
    return response.node.ref;
  }

  async function isPreparedBranch(userToken: string, identity: GitHubRepositoryIdentity, head: string, base: string,
    original: ReadonlyMap<string, string>, changes: readonly { path: string; body: string }[], signal: AbortSignal,
    alreadyOpen = false) {
    const raw = await transport.userRequest(userToken, restRepository(identity) + "/commits/" + head + "?per_page=100", { signal });
    const prepared = preparedCommitSchema.safeParse(raw);
    if (!prepared.success || prepared.data.sha !== head || prepared.data.parents[0].sha !== base ||
        !prepared.data.commit.message.split(/\r?\n/u).includes(setupMarker(identity))) return false;
    const filenames = new Map(prepared.data.files.map(({ filename, status }) => [filename, status]));
    if (prepared.data.files.length !== changes.length || filenames.size !== changes.length ||
        !changes.every(({ path }) => filenames.get(path) === (original.has(path) ? "modified" : "added"))) return false;
    const ready = materialize(await repositories.readImmutableTree(identity, head, signal));
    return changes.every(({ path, body }) => {
      const proposed = ready.get(path);
      if (proposed === body) return true;
      // Legacy bytes are only recognized on existing PRs, never on a branch about to be submitted.
      if (!alreadyOpen || path !== "AGENTS.md" || proposed === undefined) return false;
      if (original.has(".nutshell/config.json")) {
        return changes.length === 1 && isPreviousManagedUpgrade(original.get(path) ?? "", proposed);
      }
      return upgradeManagedInstructions(proposed)?.body === body;
    });
  }

  async function checkedSetup(userToken: string, identity: GitHubRepositoryIdentity, signal: AbortSignal): Promise<SetupPull | { status: "conflict" } | null> {
    const proposal = await existingSetup(userToken, identity, signal);
    if (!proposal) return null;
    const original = materialize(await repositories.readImmutableTree(identity, proposal.sourceRevision, signal));
    const plan = setupPlan(identity, original);
    return plan.status === "ready" && await isPreparedBranch(
      userToken, identity, proposal.head, proposal.sourceRevision, original, plan.changes, signal, true)
      ? proposal : { status: "conflict" };
  }

  async function readSetup(userToken: string, installationId: number, repositoryId: number,
    expected: GitHubSetupExpectation): Promise<GitHubSetupReadResult> {
    const signal = AbortSignal.timeout(setupTimeout);
    const access = await repositories.verifyCurrentUserAccess(userToken, installationId, repositoryId, signal);
    if (!matchesScope(access, installationId, repositoryId, expected)) return { status: "unavailable" };
    const { identity } = access;
    const existing = await checkedSetup(userToken, identity, signal);
    if (existing) return existing;
    const sourceRevision = await repositories.readDefaultRevision(identity, signal);
    const original = materialize(await repositories.readImmutableTree(identity, sourceRevision, signal));
    const plan = setupPlan(identity, original);
    if (plan.status === "configured") return { status: "configured", sourceRevision };
    if (plan.status === "conflict") return plan;
    return { status: "ready", sourceRevision, canConfigure: access.canConfigure && access.canWrite, files: plan.files };
  }

  async function openSetup(userToken: string, installationId: number, repositoryId: number,
    expected?: GitHubSetupExpectation): Promise<GitHubSetupResult> {
    const signal = AbortSignal.timeout(setupTimeout);
    const access = await repositories.verifyCurrentUserAccess(userToken, installationId, repositoryId, signal);
    if (!matchesScope(access, installationId, repositoryId, expected)) return { status: "unavailable" };
    if (!access.canConfigure || !access.canWrite) return { status: "forbidden" };
    const { identity } = access;
    const existing = await checkedSetup(userToken, identity, signal);
    if (existing) return existing;

    const sourceRevision = await repositories.readDefaultRevision(identity, signal);
    if (expected?.sourceRevision && expected.sourceRevision !== sourceRevision) return { status: "stale", sourceRevision };
    const original = materialize(await repositories.readImmutableTree(identity, sourceRevision, signal));
    const plan = setupPlan(identity, original);
    if (plan.status === "configured") return { status: "configured", sourceRevision };
    if (plan.status === "conflict") return plan;
    const { changes } = plan;
    const upgrading = plan.files.some(file => file.action === "upgrade");
    if (upgrading && !expected?.sourceRevision) return { status: "conflict" };
    const title = upgrading ? "Update Nutshell agent instructions" : "Initialize Nutshell repository knowledge";
    const branch = setupPrefix + sourceRevision;
    if (branch === identity.defaultBranch || changes.length > 100) return { status: "conflict" };
    const current = await repositories.readDefaultRevision(identity, signal);
    if (current !== sourceRevision) return { status: "stale", sourceRevision: current };

    const writer = createGitHubProposalWriter(transport, userToken, identity, "Setup", signal);
    const ref = await readBranch(userToken, identity, branch, signal) ?? await writer.createBranch(branch, sourceRevision);

    const marker = setupMarker(identity);
    let head = ref.target.oid;
    if (head === sourceRevision) {
      const beforeCommit = await repositories.readDefaultRevision(identity, signal);
      if (beforeCommit !== sourceRevision) return { status: "stale", sourceRevision: beforeCommit };
      head = await writer.commit(ref, title, marker, changes);
    } else if (!await isPreparedBranch(userToken, identity, head, sourceRevision, original, changes, signal)) {
      return { status: "conflict" };
    }

    const latest = await repositories.readDefaultRevision(identity, signal);
    if (latest !== sourceRevision) return { status: "stale", sourceRevision: latest };
    const currentRef = await readBranch(userToken, identity, branch, signal);
    if (!currentRef || currentRef.id !== ref.id || currentRef.target.oid !== head || head === sourceRevision) return { status: "conflict" };
    const opened = await checkedSetup(userToken, identity, signal);
    if (opened) return opened;
    const pr = await writer.openPull(branch, head, title, marker + "\n\n" + (upgrading
      ? "Review the updated Nutshell section in AGENTS.md. This proposal preserves all surrounding owner instructions."
      : "Review the generated vault and product records. Nutshell will index the validated default-branch revision after merge."));
    return { status: "awaiting_merge", ...pr, sourceRevision };
  }

  return { readSetup, openSetup };
}
