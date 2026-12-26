import { createHash } from "node:crypto";

const root = "/repos/review-org/review-project";
const nodeId = "R_reviewProject";
const repo = { id: 8123 };
const user = { id: 7101 };
const note = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const number = 93;
const url = "https://github.com/review-org/review-project/pull/" + number;
const branchPattern = /^refs\/heads\/nutshell\/draft-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function ref(name: string, oid: string) {
  return { id: "REF_" + name, name, prefix: "refs/heads/", target: { oid } };
}

// Only the isolated provider calls this function. One in-memory proposal can
// change one existing synthetic note. Never publish a tree or move main here.
export function createControlledDraft() {
  let branch = "";
  let head = "";
  let description = "";
  let latest: object | undefined;
  return async function respond(request: Request, base: string): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    const row = () => ({ number, html_url: url, state: "open", merged_at: null, body: description, user,
      base: { ref: "main", sha: base, repo }, head: { ref: branch, sha: head, repo } });
    if (request.method === "GET") {
      if (pathname === root + "/pulls" && searchParams.get("state") === "all") {
        return Response.json(description && searchParams.get("head") === "review-org:" + branch ? [row()] : []);
      }
      if (description && pathname === root + "/pulls/" + number) return Response.json(row());
      if (latest && pathname === root + "/commits/" + head) return Response.json(latest);
    }
    if (request.method !== "POST" || pathname !== "/graphql") throw new Error("Unexpected draft operation.");
    const { query, variables } = await request.json() as {
      query: string; variables: {
        repositoryId: string; qualifiedName: string;
        input: { repositoryId: string; name: string; oid: string; branch: { id: string }; expectedHeadOid: string;
          message: { headline: string; body: string }; fileChanges: { additions: { path: string; contents: string }[] };
          draft: boolean; baseRefName: string; headRefName: string; body: string };
      };
    };
    const { input, qualifiedName } = variables;
    if (query.startsWith("query DraftRefs(") && variables.repositoryId === nodeId && branchPattern.test(qualifiedName)) {
      return Response.json({ data: { node: { id: nodeId, defaultBranchRef: ref("main", base),
        ref: branch && qualifiedName === "refs/heads/" + branch ? ref(branch, head) : null } } });
    }
    if (query.startsWith("mutation CreateDraftRef(") && !branch && input.repositoryId === nodeId &&
        branchPattern.test(input.name) && input.oid === base) {
      branch = input.name.slice("refs/heads/".length);
      head = base;
      return Response.json({ data: { createRef: { ref: ref(branch, head) } } });
    }
    if (query.startsWith("mutation CommitDraftFiles(") && branch && input.branch.id === ref(branch, head).id &&
        input.expectedHeadOid === head && Object.keys(input.fileChanges).length === 1 && input.fileChanges.additions.length === 1) {
      const file = input.fileChanges.additions[0]!;
      const bytes = Buffer.from(file.contents, "base64");
      if (file.path !== note || !bytes.length || bytes.length > 256 * 1024 || bytes.toString("base64") !== file.contents ||
          /nsa_[A-Za-z0-9_-]{43}|-----BEGIN .*PRIVATE KEY-----/u.test(bytes.toString())) {
        throw new Error("Invalid controlled note change.");
      }
      const algorithm = base.length === 40 ? "sha1" : "sha256";
      const sha = createHash(algorithm).update("blob " + bytes.length + "\0").update(bytes).digest("hex");
      const message = input.message.headline + "\n\n" + input.message.body;
      const parent = head;
      head = createHash(algorithm).update(JSON.stringify([head, note, sha, message])).digest("hex");
      latest = { sha: head, author: user, parents: [{ sha: parent }], commit: { message },
        files: [{ filename: note, status: "modified", sha }] };
      return Response.json({ data: { createCommitOnBranch: { commit: { oid: head } } } });
    }
    if (query.startsWith("mutation OpenDraftPull(") && latest && !description && input.repositoryId === nodeId &&
        input.draft === true && input.baseRefName === "main" && input.headRefName === branch && input.body) {
      description = input.body;
      return Response.json({ data: { createPullRequest: { pullRequest: {
        number, url, state: "OPEN", baseRefName: "main", baseRepository: { id: nodeId },
        headRefName: branch, headRefOid: head, headRepository: { id: nodeId },
      } } } });
    }
    throw new Error("Unexpected controlled draft mutation.");
  };
}
