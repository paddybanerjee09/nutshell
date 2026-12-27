import { randomBytes } from "node:crypto";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionReference } from "./account-controls.ts";
import { createEmailAuthOptions } from "./email-auth.ts";
import type { Enrollment } from "./hosted-policy.ts";

const origin = "https://127.0.0.1:3443";
const authSecret = randomBytes(32).toString("base64url");
const email = "owner@example.test";
const password = "a private test password";
const registration = { email, password, name: "Owner" };
const social = { provider: "google" };

// Leave the real Better Auth redirect, PKCE, session and state checks in place.
// Replace only the external exchange and user info calls.
function controlledGoogle(address: string, verified: boolean): BetterAuthPlugin {
  return {
    id: "test-google",
    init(ctx) {
      return { context: { socialProviders: ctx.socialProviders.map(provider => provider.id !== "google" ? provider : {
        ...provider,
        async validateAuthorizationCode({ code, codeVerifier, redirectURI }) {
          if (code !== "test-authorization" || !codeVerifier || redirectURI !== origin + "/api/auth/callback/google") return null;
          return { accessToken: "sensitive-access", refreshToken: "sensitive-refresh", idToken: "sensitive-id" };
        },
        async getUserInfo() {
          return { user: { email: address, name: "Google user", emailVerified: verified }, data: { sub: "104" } };
        },
      }) } };
    },
  };
}

function harness(address?: string, verified = true, recipients?: string[], enrollment?: Enrollment) {
  const database = {
    user: [] as { id: string; email: string; emailVerified: boolean; name: string }[],
    session: [] as { id: string; token: string }[], verification: [] as { identifier: string; value: string }[],
    account: [] as { providerId: string; accountId: string; password?: string }[],
  };
  const sendLink = vi.fn<(address: string, purpose: "verify" | "reset", url: string) => Promise<void>>().mockResolvedValue(undefined);
  const config = { origin, authSecret, enrollment, smtp: recipients && { recipients },
    google: address ? { clientId: "test.apps.googleusercontent.com", clientSecret: "private" } : undefined };
  const options = createEmailAuthOptions(config, { database: memoryAdapter(database), sendLink });
  if (address) options.plugins = [...(options.plugins ?? []), controlledGoogle(address, verified)];
  const auth = betterAuth(options);
  function request(path: string, body?: object, headers: Record<string, string> = { origin }) {
    return auth.handler(new Request(path.startsWith("/") ? origin + "/api/auth" + path : path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
    }));
  }
  async function signUp() {
    const reply = await request("/sign-up/email", registration);
    expect(await reply.json()).toEqual({ success: true });
    expect(reply.headers.has("set-cookie")).toBe(false);
    expect(sendLink).toHaveBeenCalledWith(email, "verify", expect.any(String));
    return sendLink.mock.calls.at(-1)![2];
  }
  async function signIn() {
    const link = await signUp();
    expect((await request(link)).headers.get("location")).toBe(origin + "/login?verified=1");
    const result = await request("/sign-in/email", { email, password });
    expect(await result.json()).toEqual({ success: true });
    const cookie = result.headers.getSetCookie().find(value => value.includes("session_token="))!;
    expect(cookie).toMatch(/^__Secure-nutshell-email\.session_token=/u);
    expect(cookie).toMatch(/;\s*HttpOnly/iu);
    expect(cookie).toMatch(/;\s*Secure/iu);
    expect(cookie).toMatch(/;\s*SameSite=Lax/iu);
    expect(cookie).not.toMatch(/;\s*Domain=/iu);
    return cookie.split(";", 1)[0]!;
  }
  async function reset() {
    const result = await request("/request-password-reset", { email });
    expect(await result.json()).toEqual({ success: true });
    expect(sendLink).toHaveBeenCalledWith(email, "reset", expect.any(String));
    const url = sendLink.mock.calls.at(-1)![2];
    const response = await request(url);
    expect(response.status).toBe(303);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const target = new URL(response.headers.get("location")!);
    expect(target.origin + target.pathname).toBe(origin + "/login");
    expect(target.searchParams.get("intent")).toBe("reset");
    return { url, token: target.searchParams.get("token")! };
  }
  async function authorize(cookie?: string) {
    const headers: Record<string, string> = { origin };
    if (cookie) {
      headers.cookie = cookie;
      const session = (await auth.api.getSession({ headers: new Headers(headers) }))!;
      headers["x-nutshell-session"] = sessionReference(authSecret, {
        userId: session.user.id, sessionId: session.session.id,
      }, session.session.id);
    }
    const response = await request(cookie ? "/link-social" : "/sign-in/social", social, headers);
    expect(response.status).toBe(200);
    const url = new URL((await response.json()).url);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(origin + "/api/auth/callback/google");
    expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    const state = url.searchParams.get("state")!;
    return { url: "/callback/google?code=test-authorization&state=" + encodeURIComponent(state), headers: {
      cookie: [cookie, ...response.headers.getSetCookie().map(value => value.split(";")[0])].filter(Boolean).join("; "),
    } };
  }
  return { auth, database, sendLink, request, signUp, signIn, reset, authorize };
}

// Better Auth shares its in-memory limiter across all instances in this process.
let now = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  now += 10 * 60_000;
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

describe("private account sign-in", () => {
  it("requires an exact HTTPS origin and a configured secret", () => {
    const options = { database: memoryAdapter({}), sendLink: vi.fn() };
    for (const invalid of ["http://localhost", origin + "/path", "missing"]) {
      expect(() => createEmailAuthOptions({ origin: invalid, authSecret }, options)).toThrow(/HTTPS/u);
    }
    expect(createEmailAuthOptions({ origin: "https://example.test", authSecret }, options).baseURL).toBe("https://example.test");
    expect(() => createEmailAuthOptions({ origin, authSecret: "" }, options)).toThrow(/BETTER_AUTH_SECRET/u);
  });

  it("verifies by link without signing the visitor in, keeps passwords hashed and rejects tampered redirects", async () => {
    const { signUp, request, database, sendLink } = harness();
    const link = await signUp();
    expect(database.account[0]?.providerId).toBe("credential");
    expect(database.account[0]?.password).toBeTruthy();
    expect(JSON.stringify(database)).not.toContain(password);
    expect(await (await request("/sign-in/email", { email, password })).json()).toEqual({ code: "EMAIL_NOT_VERIFIED" });
    const changed = new URL(link);
    changed.searchParams.set("callbackURL", "https://example.test");
    expect((await request(changed.href)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    expect(database.user[0]!.emailVerified).toBe(false);
    const response = await request(link);
    expect(response.headers.get("location")).toBe(origin + "/login?verified=1");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(database.session).toHaveLength(0);
    expect(database.user[0]!.emailVerified).toBe(true);
    expect(await (await request("/sign-up/email", registration)).json()).toEqual({ success: true });
    expect(database.user).toHaveLength(1);
    expect(sendLink).toHaveBeenCalledTimes(1);
  });

  it("expires verification links, allows a fresh link and blocks resets until verification", async () => {
    const { signUp, request, database, sendLink } = harness();
    const link = await signUp();
    await request("/request-password-reset", { email });
    expect(sendLink).toHaveBeenCalledTimes(1);
    vi.setSystemTime(now + 3601_000);
    expect((await request(link)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    expect(database.user[0]!.emailVerified).toBe(false);
    await request("/send-verification-email", { email });
    const resent = sendLink.mock.calls.at(-1)![2];
    expect(resent).not.toEqual(link);
    expect((await request(resent)).headers.get("location")).toBe(origin + "/login?verified=1");
  });

  it("keeps session tokens in HttpOnly cookies and signs the session out", async () => {
    const { signIn, request, database } = harness();
    const cookie = await signIn();
    expect(await (await request("/get-session", undefined, { cookie })).json()).toEqual({ signedIn: true });
    expect((await request("/sign-out", {}, { origin, cookie })).status).toBe(200);
    expect(database.session).toHaveLength(0);
    expect(await (await request("/sign-in/email", { email, password: "incorrect" })).json()).toEqual({ code: "INVALID_EMAIL_OR_PASSWORD" });
  });

  it("resets only once, revokes previous sessions and refuses expired links", async () => {
    const { request, signIn, reset, database } = harness();
    await signIn();
    const { token, url } = await reset();
    const newPassword = "a second test password";
    expect((await request("/reset-password", { token, newPassword })).status).toBe(200);
    expect(database.session).toHaveLength(0);
    expect((await request("/reset-password", { token, newPassword })).status).toBe(400);
    expect((await request(url)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    expect((await request("/sign-in/email", { email, password })).status).toBe(401);
    expect((await request("/sign-in/email", { email, password: newPassword })).status).toBe(200);
    const next = await reset();
    vi.setSystemTime(now + 1801_000);
    expect((await request(next.url)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    expect((await request("/reset-password", { token: next.token, newPassword })).status).toBe(400);
  });

  it("rejects unsafe payloads, nonlocal origins, unconfigured providers and reserved GitHub addresses", async () => {
    const { request, database, sendLink } = harness();
    const reserved = "github-123@GITHUB.NUTSHELL.INVALID";
    for (const path of ["/sign-in/email", "/sign-up/email", "/request-password-reset", "/send-verification-email"]) {
      expect((await request(path, {}, {})).status).toBe(403);
      expect((await request(path, {}, { origin: "https://untrusted.invalid" })).status).toBe(403);
      expect((await request(path, { email: reserved })).status).toBe(400);
    }
    expect((await request("/sign-up/email", { ...registration, email: reserved })).status).toBe(400);
    expect((await request("/sign-up/email", { ...registration, password: "short" })).status).toBe(400);
    expect((await request("/sign-in/email", { email, password, callbackURL: "https://example.test" })).status).toBe(400);
    expect((await request("/request-password-reset", { email, redirectTo: "https://example.test" })).status).toBe(400);
    for (const path of ["/nutshell/persona", "/sign-in/social", "/change-email", "/update-user", "/link-social", "/unlink-account", "/set-password"]) {
      expect((await request(path, social)).status).toBe(404);
    }
    expect(sendLink).not.toHaveBeenCalled();
    expect(database.user).toHaveLength(0);
  });

  it("requires an exact recipient before creating accounts in private SMTP review", async () => {
    const { request, database, sendLink } = harness(undefined, true, [email]);
    const rejected = await request("/sign-up/email", { ...registration, email: "owner+alias@example.test" });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toEqual({ code: "UNAVAILABLE" });
    expect(database.user).toHaveLength(0);
    expect(sendLink).not.toHaveBeenCalled();
    expect((await request("/sign-up/email", { ...registration, email: email.toUpperCase() })).status).toBe(200);
    expect(database.user[0]?.email).toBe(email);
    expect(sendLink).toHaveBeenCalledWith(email, "verify", expect.any(String));
  });

  it("throttles attempts independently of untrusted proxy headers and conceals unknown addresses", async () => {
    const { request, sendLink } = harness();
    for (let index = 1; index <= 5; index++) {
      const reply = await request("/request-password-reset", { email }, { origin, "x-forwarded-for": "192.0.2." + index });
      expect(reply.status).toBe(index === 5 ? 429 : 200);
      if (index <= 4) expect(await reply.json()).toEqual({ success: true });
    }
    expect(sendLink).not.toHaveBeenCalled();
  });
});

describe("Google identity with controlled provider responses", () => {
  it("accepts a verified Google account and lets the user set a first password by email", async () => {
    const { request, database, authorize, reset } = harness(email);
    const attempt = await authorize();
    const response = await request(attempt.url, undefined, attempt.headers);
    expect(response.headers.get("location")).toBe(origin + "/app");
    expect(database.account[0]).toMatchObject({ providerId: "google", accountId: "104" });
    expect(JSON.stringify(database.account)).not.toContain("sensitive-");
    expect(database.session).toHaveLength(1);
    const { token } = await reset();
    expect((await request("/reset-password", { token, newPassword: password })).status).toBe(200);
    expect(database.user).toHaveLength(1);
    expect(database.session).toHaveLength(0);
    expect((await request("/sign-in/email", { email, password })).status).toBe(200);
    expect((await request(attempt.url, undefined, attempt.headers)).headers.get("location")).toBe(origin + "/login?error=google");
  });

  it("refuses unverified Google addresses and callbacks without a state cookie", async () => {
    const { request, database, authorize } = harness(email, false);
    const attempt = await authorize();
    expect((await request(attempt.url, undefined, {})).headers.get("location")).toBe(origin + "/login?error=google");
    const fresh = await authorize();
    expect((await request(fresh.url, undefined, fresh.headers)).headers.get("location")).toBe(origin + "/login?error=google");
    expect(database.user).toHaveLength(0);
    expect(database.account).toHaveLength(0);
    expect(database.session).toHaveLength(0);
  });

  it("never links by email match alone and requires both identities to link explicitly", async () => {
    const { request, database, signIn, authorize } = harness(email);
    const cookie = await signIn();
    const attempt = await authorize();
    expect((await request(attempt.url, undefined, attempt.headers)).headers.get("location")).toBe(origin + "/login?error=google");
    expect(database.account).toHaveLength(1);
    expect((await request("/link-social", social, { origin, cookie })).status).toBe(403);
    expect((await request("/sign-in/social", { ...social, idToken: "untrusted" })).status).toBe(400);
    const link = await authorize(cookie);
    expect((await request(link.url, undefined, link.headers)).headers.get("location")).toBe(origin + "/app/account?google=linked");
    expect(database.account.map(row => row.providerId)).toEqual(["credential", "google"]);
    expect(database.session).toHaveLength(1);
    expect(JSON.stringify(database.account)).not.toContain("sensitive-");
  });

  it("requires a matching Google email and an active initiating session on return", async () => {
    for (const address of ["owner+alias@example.test", email]) {
      const { request, database, signIn, authorize } = harness(address);
      const cookie = await signIn();
      const link = await authorize(cookie);
      if (address === email) await request("/sign-out", {}, { cookie, origin });
      expect((await request(link.url, undefined, link.headers)).headers.get("location")).toBe(origin + "/app/account?google=error");
      expect(database.account).toHaveLength(1);
    }
  });
});

describe("hosted account boundaries", () => {
  it("rejects direct password and Google signup while closed, even for listed recipients", async () => {
    const { request, database, authorize, sendLink } = harness(email, true, [email], { mode: "closed", ownerGitHubId: "104" });
    const signup = await request("/sign-up/email", registration, { origin, "x-forwarded-host": "trusted.test" });
    expect(signup.status).toBe(403);
    expect((await request("/sign-in/social", { provider: "google", requestSignUp: true })).status).toBe(400);
    const challenge = await authorize();
    const result = await request(challenge.url, undefined, challenge.headers);
    expect(result.headers.get("location")).toBe(origin + "/login?error=google");
    expect(database.user).toHaveLength(0);
    expect(database.account).toHaveLength(0);
    expect(database.session).toHaveLength(0);
    expect(sendLink).not.toHaveBeenCalled();
  });

  it("never enables password calls when hosted SMTP is off", async () => {
    const { request, database } = harness(undefined, true, undefined, { mode: "public" });
    expect((await request("/sign-up/email", registration)).status).toBe(404);
    expect((await request("/request-password-reset", { email })).status).toBe(404);
    expect(database.user).toHaveLength(0);
  });

  it("denies Google and password signup outside the invitation list without leaking a user's existence", async () => {
    const { request, database, authorize, sendLink } = harness(email, true, ["owner+alias@example.test"], { mode: "invited" });
    expect(await (await request("/sign-up/email", registration)).json()).toEqual({ success: true });
    const attempt = await authorize();
    expect((await request(attempt.url, undefined, attempt.headers)).headers.get("location")).toBe(origin + "/login?error=google");
    expect(database.user).toHaveLength(0);
    expect(database.session).toHaveLength(0);
    expect(sendLink).not.toHaveBeenCalled();
  });

  it("allows a verified invited Google identity to return after closure", async () => {
    const enrollment: Enrollment = { mode: "invited" };
    const { request, database, authorize } = harness(email, true, [email], enrollment);
    for (const mode of ["invited", "closed"] as const) {
      enrollment.mode = mode;
      const attempt = await authorize();
      expect((await request(attempt.url, undefined, attempt.headers)).headers.get("location")).toBe(origin + "/app");
      expect(database.user).toHaveLength(1);
    }
  });

  it("admits public email, uses each scoped verification once and preserves recovery after closure", async () => {
    const enrollment: Enrollment = { mode: "public" };
    const { request, database, signUp, reset } = harness(undefined, true, [], enrollment);
    const link = await signUp();
    const token = new URL(link).searchParams.get("token")!;
    expect(JSON.stringify(database)).not.toContain(token);
    const altered = new URL(link);
    altered.searchParams.set("callbackURL", "https://elsewhere.invalid");
    expect((await request(altered.href)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    expect((await request(link)).headers.get("location")).toBe(origin + "/login?verified=1");
    expect((await request(link)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    enrollment.mode = "closed";
    expect((await request("/sign-in/email", { email, password })).status).toBe(200);
    const recovered = await reset();
    const body = { token: recovered.token, newPassword: "a new strong password" };
    expect((await request("/reset-password", body)).status).toBe(200);
    expect((await request("/reset-password", body)).status).toBe(400);
    expect(database.session).toHaveLength(0);
  });

  it("never waits for an external SMTP response to acknowledge a password reset", async () => {
    const { request, sendLink, signIn } = harness(undefined, true, [email], { mode: "invited" });
    await signIn();
    const pending = Promise.withResolvers<void>();
    sendLink.mockReturnValueOnce(pending.promise);
    try {
      for (const candidate of [email, "unknown@example.test"]) {
        expect(await (await request("/request-password-reset", { email: candidate })).json()).toEqual({ success: true });
      }
      expect(sendLink).toHaveBeenCalledTimes(2);
    } finally {
      pending.resolve();
    }
  });

  it("rejects a pending verification when its invitation was withdrawn", async () => {
    const recipients = [email];
    const { request, database, signUp } = harness(undefined, true, recipients, { mode: "invited" });
    const link = await signUp();
    recipients.pop();
    expect((await request(link)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    expect(database.user[0]?.emailVerified).toBe(false);
    recipients.push(email);
    expect((await request(link)).headers.get("location")).toBe(origin + "/login?error=invalid-link");
    expect(database.user[0]?.emailVerified).toBe(false);
  });
});
