import { generateKeyPairSync, randomBytes } from "node:crypto";
import pg from "pg";
import { expect, test, vi } from "vitest";
import * as config from "./config.ts";
import * as mail from "./review-mail.ts";
import {
  closeRuntime, getAuth, getIdentityPreview, getIdentityStatus, getSession, listRepositories, resolveRepositoryActor,
} from "./runtime.ts";
import { migrateLiveDatabase } from "./setup.ts";

const origin = "https://127.0.0.1:3443";
const auth = origin + "/api/auth";
const secret = () => randomBytes(32).toString("base64url");
const owner = "owner@example.test";

function post(path: string, body: object, browser = new Headers()) {
  const headers = new Headers(browser);
  headers.set("origin", origin);
  headers.set("content-type", "application/json");
  return getAuth().handler(new Request(auth + path, { method: "POST", headers, body: JSON.stringify(body) }));
}

function cookie(response: Response, name: string) {
  const item = response.headers.getSetCookie().find(value => value.startsWith(name + "="));
  if (!item || !/;\s*Secure\b/iu.test(item) || !/;\s*HttpOnly\b/iu.test(item)) throw new Error("Missing protected " + name);
  return item.split(";", 1)[0]!;
}

function sessionHeaders(response: Response) {
  return new Headers({ cookie: cookie(response, "__Secure-nutshell-email.session_token") });
}

const testPassword = secret();
const verified = new Set<string>();
async function emailLogin(email: string) {
  if (!verified.has(email)) {
    const issued = await post("/sign-up/email", { name: "Test owner", email, password: testPassword });
    expect(issued.status).toBe(200);
    const call = vi.mocked(mail.sendAccountLink).mock.lastCall;
    if (!call || call[1] !== email || call[2] !== "verify") throw new Error("Missing verification link.");
    const result = await getAuth().handler(new Request(call[3]));
    expect([302, 303]).toContain(result.status);
    expect(result.headers.getSetCookie().some(value => value.includes(".session_token="))).toBe(false);
    verified.add(email);
  }
  const login = await post("/sign-in/email", { email, password: testPassword });
  expect(login.status).toBe(200);
  const browser = sessionHeaders(login);
  expect(await resolveRepositoryActor(browser)).toBeNull();
  return browser;
}

async function authorize(browser: Headers) {
  const begin = await post("/sign-in/social", {
    provider: "github", callbackURL: origin + "/app", errorCallbackURL: origin + "/login?github=unavailable", disableRedirect: true,
  }, browser);
  expect(begin.status).toBe(200);
  const target = new URL((await begin.json()).url);
  expect(target.origin + target.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(target.searchParams.get("code_challenge_method")).toBe("S256");
  const callback = new URL(auth + "/callback/github");
  callback.searchParams.set("code", "controlled-code");
  callback.searchParams.set("state", target.searchParams.get("state")!);
  const bound = (response: Response) => new Headers({
    cookie: [browser.get("cookie"), cookie(response, "__Host-nutshell-github")].filter(Boolean).join("; "),
  });
  const result = await getAuth().handler(new Request(callback, { headers: bound(begin) }));
  expect(result.status).toBe(303);
  expect(result.headers.get("location")).toBe(origin + "/login/confirm");
  const headers = bound(result);
  const preview = await getIdentityPreview(headers);
  if (!preview) throw new Error("Expected a pending identity confirmation.");
  expect(await resolveRepositoryActor(headers)).toBeNull();
  return {
    preview,
    async decide(action: "confirm" | "cancel", status: "ready" | "cancelled" | "unavailable" | "conflict") {
      const response = await post("/github-confirm", { action, confirmation: preview.confirmation }, headers);
      expect(await response.json()).toEqual({ status });
      if (status !== "ready") expect(response.headers.getSetCookie().some(value => value.includes(".session_token="))).toBe(false);
      return response;
    },
  };
}

test.skipIf(process.env.NUTSHELL_VERIFY !== "1")("requires confirmation and fresh GitHub proof on each email session", async context => {
  const connectionString = config.requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
  const control = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
  const name = "nutshell_linked_verify_" + randomBytes(10).toString("hex");
  const target = new URL(connectionString);
  target.pathname = "/" + name;
  let created = false;
  try {
    await control.connect();
    const role = await control.query("SELECT rolcreatedb OR rolsuper AS allowed FROM pg_roles WHERE rolname = current_user");
    if (!role.rows[0]?.allowed) return context.skip();
    await control.query("CREATE DATABASE " + name);
    created = true;
    await migrateLiveDatabase(target.href);
    vi.spyOn(config, "loadConfig").mockReturnValue({
      mode: "live", deployment: "local", origin, databaseUrl: target.href, authSecret: secret(),
      reviewMail: { origin: "https://127.0.0.1:3444", ca: "unused", captureKey: secret() },
      githubApp: { appId: "1234", clientId: "Iv1.synthetic", clientSecret: secret(), webhookSecret: secret(),
        privateKey: generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" },
          publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey },
    });
    vi.spyOn(mail, "sendAccountLink").mockResolvedValue(undefined);
    let profile = { id: 7101, login: "sample-owner", email: owner };
    const unexpected = vi.fn();
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.url === "https://github.com/login/oauth/access_token" && request.method === "POST") {
        return Response.json({ access_token: "ghu_controlled", refresh_token: "ghr_controlled", token_type: "bearer",
          expires_in: 3600, refresh_token_expires_in: 86400 });
      }
      if (request.url === "https://api.github.com/user" && request.method === "GET" &&
          request.headers.get("authorization") === "Bearer ghu_controlled") return Response.json(profile);
      unexpected();
      throw new Error("External requests are disabled.");
    });

    const first = await emailLogin(owner);
    const ownerId = (await getSession(first))!.user.id;
    expect(await getIdentityStatus(first)).toMatchObject({ email: owner, verified: false, linked: false });
    const link = await authorize(first);
    expect(link.preview).toMatchObject({ login: profile.login, githubId: "7101", email: owner, linked: false });
    const verified = sessionHeaders(await link.decide("confirm", "ready"));
    expect(await getSession(first)).toBeNull();
    expect(await resolveRepositoryActor(verified)).toMatchObject({ userId: ownerId });
    expect(await getIdentityStatus(verified)).toMatchObject({ email: owner, verified: true, linked: true });
    expect(await listRepositories(verified)).toEqual([]);
    await link.decide("confirm", "unavailable");

    const returning = await emailLogin(owner);
    expect(await getIdentityStatus(returning)).toMatchObject({ email: owner, verified: false, linked: true });
    const cancelled = await authorize(returning);
    expect(cancelled.preview.linked).toBe(true);
    await cancelled.decide("cancel", "cancelled");
    await cancelled.decide("confirm", "unavailable");
    expect(await resolveRepositoryActor(returning)).toBeNull();
    const renewed = sessionHeaders(await (await authorize(returning)).decide("confirm", "ready"));
    expect(await resolveRepositoryActor(renewed)).toMatchObject({ userId: ownerId });
    expect(await getSession(returning)).toBeNull();

    const other = await emailLogin("other@example.test");
    await (await authorize(other)).decide("confirm", "conflict");
    expect(await getIdentityStatus(other)).toMatchObject({ linked: false, verified: false });
    expect(await resolveRepositoryActor(other)).toBeNull();

    // A different GitHub ID with the same profile email must not claim the email account.
    profile = { id: 7102, login: "another-user", email: owner };
    const githubFirst = await authorize(new Headers());
    expect(githubFirst.preview).toMatchObject({ githubId: "7102", email: null, linked: false });
    const independent = sessionHeaders(await githubFirst.decide("confirm", "ready"));
    expect(await getIdentityStatus(independent)).toMatchObject({ email: null, name: profile.login, verified: true, linked: true });
    const githubActor = await resolveRepositoryActor(independent);
    expect(githubActor).not.toBeNull();
    expect(githubActor!.userId).not.toBe(ownerId);
    expect(await listRepositories(independent)).toEqual([]);
    expect(unexpected).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    try {
      await closeRuntime();
      if (created) await control.query("DROP DATABASE " + name);
    } finally {
      await control.end();
    }
  }
}, 60_000);
