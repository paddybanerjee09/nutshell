import { basename, dirname, resolve } from "node:path";
import { controlledTreeResponse } from "./controlled-tree.ts";

// Test-only preload. The web application never imports this file.
const directory = process.env.NUTSHELL_REVIEW_DIRECTORY ?? "";
const database = URL.parse(process.env.DATABASE_URL ?? "");
if (!process.connected || dirname(directory) !== resolve(".local") || !/^verify-[\w-]+$/u.test(basename(directory)) ||
    database?.hostname !== "127.0.0.1" || database.port !== "55441" || database.pathname !== "/nutshell_account_review" ||
    process.env.GITHUB_APP_CLIENT_ID !== "Iv1.controlled" || process.env.NUTSHELL_LINKED_REVIEW !== "1") {
  throw new Error("A dedicated verification process is required.");
}

const owner = { id: 8111, login: "review-org" };
const installation = { id: 8484, app_id: 7111, account: owner, suspended_at: null, target_type: "Organization" };
const repository = { id: 8123, node_id: "R_reviewProject", owner, name: "review-project", default_branch: "main",
  private: true, archived: false, disabled: false };
const path = `/repos/${owner.login}/${repository.name}`;
const revision = "a".repeat(40);
const tree = "b".repeat(40);

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  if (request.url === "https://github.com/login/oauth/access_token" && request.method === "POST") {
    const params = new URLSearchParams(await request.text());
    const code = params.get("code");
    if ((code === "controlled" || code === "controlled-reader") && params.get("client_id") === "Iv1.controlled" &&
        params.get("redirect_uri") === "https://127.0.0.1:3443/api/auth/callback/github" && params.has("code_verifier")) {
      return Response.json({ access_token: "ghu_" + code, refresh_token: "ghr_" + code, token_type: "bearer",
        expires_in: 3600, refresh_token_expires_in: 86400 });
    }
  }
  const { origin, pathname } = new URL(request.url);
  if (origin !== "https://api.github.com") throw new Error("Unexpected origin during isolated verification.");
  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ey")) {
    if (request.method === "GET" && pathname === "/app") return Response.json({ id: 7111, slug: "nutshell-review" });
    if (request.method === "POST" && pathname === "/app/installations/8484/access_tokens") {
      const { repository_ids, permissions } = await request.json() as { repository_ids: number[]; permissions: Record<string, string> };
      if (repository_ids.length !== 1 || repository_ids[0] !== repository.id || Object.keys(permissions).length !== 1 ||
          (permissions.metadata !== "read" && permissions.contents !== "read")) throw new Error("Unexpected installation scope.");
      return Response.json({ token: "ghs_controlled_installation", repositories: [{ id: repository.id }], permissions,
        expires_at: new Date(Date.now() + 3_600_000).toISOString() }, { status: 201 });
    }
  }
  if (request.method === "GET" && auth === "Bearer ghs_controlled_installation") {
    if (pathname === path || pathname === "/repositories/" + repository.id) return Response.json(repository);
    if (pathname.startsWith(path + "/git/")) {
      const response = controlledTreeResponse(directory, pathname.slice(path.length));
      if (response) return response;
    }
    if (pathname === path + "/git/ref/heads/main") {
      return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: revision } });
    }
    if (pathname === path + "/git/commits/" + revision) return Response.json({ sha: revision, tree: { sha: tree } });
    if (pathname === path + "/git/trees/" + tree) return Response.json({ sha: tree, truncated: false, tree: [] });
  }
  const admin = auth === "Bearer ghu_controlled";
  if (request.method === "GET" && (admin || auth === "Bearer ghu_controlled-reader")) {
    const actor = admin ? { id: 7101, login: "review-owner" } : { id: 7102, login: "review-reader" };
    const accessible = { ...repository, permissions: { pull: true, push: admin, admin } };
    if (pathname === "/user") return Response.json(actor);
    if (pathname === "/user/installations") return Response.json({ installations: [installation] });
    if (pathname === "/user/installations/8484/repositories") return Response.json({ repositories: [accessible] });
    if (pathname === path) return Response.json(accessible);
    if (pathname === path + "/pulls") return Response.json([]);
    if (pathname === path + "/collaborators/" + actor.login + "/permission") {
      const role = admin ? "admin" : "read";
      return Response.json({ user: actor, role_name: role, permission: role });
    }
  }
  throw new Error("Unexpected request during isolated verification.");
};
