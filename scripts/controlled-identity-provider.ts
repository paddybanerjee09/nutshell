import { basename, dirname, resolve } from "node:path";

// Test-only preload. The web application never imports this file.
const directory = process.env.NUTSHELL_REVIEW_DIRECTORY ?? "";
const database = URL.parse(process.env.DATABASE_URL ?? "");
if (!process.connected || dirname(directory) !== resolve(".local") || !/^verify-[\w-]+$/u.test(basename(directory)) ||
    database?.hostname !== "127.0.0.1" || database.port !== "55441" || database.pathname !== "/nutshell_account_review" ||
    process.env.GITHUB_APP_CLIENT_ID !== "Iv1.controlled" || process.env.NUTSHELL_LINKED_REVIEW !== "1") {
  throw new Error("A dedicated verification process is required.");
}

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  if (request.url === "https://github.com/login/oauth/access_token" && request.method === "POST") {
    const params = new URLSearchParams(await request.text());
    if (params.get("code") === "controlled" && params.get("client_id") === "Iv1.controlled" &&
        params.get("redirect_uri") === "https://127.0.0.1:3443/api/auth/callback/github" && params.has("code_verifier")) {
      return Response.json({ access_token: "ghu_controlled", refresh_token: "ghr_controlled", token_type: "bearer",
        expires_in: 3600, refresh_token_expires_in: 86400 });
    }
  }
  if (request.url === "https://api.github.com/user" && request.method === "GET" &&
      request.headers.get("authorization") === "Bearer ghu_controlled") return Response.json({ id: 7101, login: "review-owner" });
  throw new Error("Unexpected request during isolated verification.");
};
