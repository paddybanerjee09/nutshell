import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import { afterEach, expect, test, vi } from "vitest";
import { clearIdentityCookie, createGitHubIdentityFlow } from "./github-identity-flow.ts";

const origin = "https://127.0.0.1:3443";
const redirect = origin + "/api/auth/callback/github";
const actor = { userId: "email-user", sessionId: "email-session" };
const authSecret = randomBytes(32).toString("base64url");
const app = {
  appId: "123", clientId: "Iv1.controlled", clientSecret: "controlled-client-secret", webhookSecret: "unused",
  privateKey: generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey,
};
const grant = { access_token: "ghu_controlled", refresh_token: "ghr_controlled",
  expires_in: 3600, refresh_token_expires_in: 86400, token_type: "bearer" };
const profile = { id: 18052, login: "sample-reader", email: "private@example.test" };
const headersFor = (cookie: string) => new Headers({ cookie: cookie.split(";")[0]! });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Exercise the real Drizzle statements with an isolated query double. The
// integration suite checks PostgreSQL session and single-use semantics separately.
function controlled() {
  const rows = new Map<string, { identifier: string; value: string; expires: number }>();
  const session = { active: true };
  const link = { rowId: null as string | null };
  const query = vi.fn(async ({ text }: { text: string }, [id, identifier, value, expires]: string[]) => {
    if (text.includes('from "auth_account"')) {
      return { rows: id === actor.userId && identifier === "github" && link.rowId ? [[link.rowId]] : [] };
    }
    if (text.startsWith("insert")) {
      rows.set(id!, { identifier: identifier!, value: value!, expires: Date.parse(expires!) });
      return { rows: [] };
    }
    if (text.includes(" like ")) {
      for (const [key, row] of rows) if (row.expires <= Date.now()) rows.delete(key);
      return { rows: [] };
    }
    const row = rows.get(id!);
    if (!row || row.expires <= Date.now() || (!session.active && text.includes('"auth_session"'))) return { rows: [] };
    if (text.startsWith("delete")) {
      if (identifier !== row.identifier || !text.includes("returning")) return { rows: [] };
      rows.delete(id!);
    }
    return { rows: [[row.value]] };
  });
  const db = drizzle({ query } as unknown as pg.Client);
  const provider = vi.fn<typeof fetch>(async (input) => {
    if (String(input) === "https://github.com/login/oauth/access_token") return Response.json(grant);
    if (String(input) === "https://api.github.com/user") return Response.json(profile);
    throw new Error("Unexpected provider endpoint.");
  });
  vi.stubGlobal("fetch", () => { throw new Error("Outbound requests disabled."); });
  const flow = createGitHubIdentityFlow({ origin, app, authSecret, db, fetch: provider });

  async function start(who: typeof actor | null = actor) {
    const { url, cookie } = await flow.start(who);
    const destination = new URL(url);
    const state = destination.searchParams.get("state")!;
    const callback = new URL(redirect + "?code=controlled-code&state=" + state);
    return { destination, state, cookie, callback, headers: headersFor(cookie) };
  }
  async function approved(who: typeof actor | null = actor) {
    const attempt = await start(who);
    const result = await flow.callback(attempt.callback, attempt.headers, who);
    expect(result.status).toBe("ready");
    const headers = headersFor(result.cookie);
    const preview = await flow.preview(headers, who);
    expect(preview).toBeTruthy();
    return { headers, confirmation: preview!.confirmation };
  }
  return { flow, start, approved, provider, rows, session, link, db };
}

test.each([actor, null])("uses S256 and rotates to a private preview for %j", async (who) => {
  const { start, flow, rows, provider } = controlled();
  const attempt = await start(who);
  const { destination, headers, state, cookie, callback } = attempt;
  expect(destination.origin + destination.pathname).toBe("https://github.com/login/oauth/authorize");
  expect([...destination.searchParams.keys()].sort()).toEqual(["client_id", "code_challenge", "code_challenge_method", "redirect_uri", "state"]);
  expect(destination.searchParams.get("redirect_uri")).toBe(redirect);
  expect(destination.searchParams.get("code_challenge_method")).toBe("S256");
  expect(cookie).toMatch(/^__Host-[^;]+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/u);
  expect(cookie).not.toContain(state);
  const initial = JSON.stringify([...rows]);
  expect(initial).not.toContain(state);
  expect(initial).not.toContain(headers.get("cookie")!.split("=")[1]);
  expect(await flow.preview(headers, who)).toBeNull();

  const result = await flow.callback(callback, headers, who);
  expect(result.status).toBe("ready");
  expect(result.cookie.split(";")[0]).not.toBe(cookie.split(";")[0]);
  const exchange = provider.mock.calls[0]![1]!;
  const fields = exchange.body as URLSearchParams;
  expect(exchange.redirect).toBe("error");
  expect(fields.get("redirect_uri")).toBe(redirect);
  expect(fields.get("code")).toBe("controlled-code");
  const verifier = fields.get("code_verifier")!;
  expect(initial).not.toContain(verifier);
  expect(createHash("sha256").update(verifier).digest("base64url")).toBe(destination.searchParams.get("code_challenge"));
  expect(new Headers(provider.mock.calls[1]![1]?.headers).get("authorization")).toBe("Bearer " + grant.access_token);
  expect(await flow.preview(headers, who)).toBeNull();
  const rotated = headersFor(result.cookie);
  const preview = await flow.preview(rotated, who);
  expect(preview).toEqual({ githubId: "18052", login: profile.login, confirmation: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u) });
  expect(await flow.preview(rotated, who)).toEqual(preview);
  const confirmation = preview!.confirmation;
  for (const privateValue of [confirmation, grant.access_token, grant.refresh_token, profile.login, actor.sessionId]) {
    expect(JSON.stringify([...rows])).not.toContain(privateValue);
  }
  const results = await Promise.all([flow.consume(rotated, who, confirmation), flow.consume(rotated, who, confirmation)]);
  expect(results.filter(Boolean)).toEqual([{ githubId: "18052", login: profile.login, expectedAccountRowId: null, tokens: {
    accessToken: grant.access_token, refreshToken: grant.refresh_token, tokenType: "bearer", scopes: [],
    accessTokenExpiresAt: expect.any(Date), refreshTokenExpiresAt: expect.any(Date),
  } }]);
  expect(await flow.preview(rotated, who)).toBeNull();
  expect(rows.size).toBe(0);
  expect(provider.mock.calls.map(([input]) => String(input))).toEqual(["https://github.com/login/oauth/access_token",
    "https://api.github.com/user", "https://api.github.com/user"]);
});

test("binds authorization and confirmation to the original GitHub link without exposing its row ID", async () => {
  const { start, approved, flow, link, provider, rows } = controlled();
  link.rowId = "original-private-row";
  const attempt = await start();
  link.rowId = null;
  expect((await flow.callback(attempt.callback, attempt.headers, actor)).status).toBe("unavailable");
  expect(provider).not.toHaveBeenCalled();

  const unlinked = await approved();
  link.rowId = "original-private-row";
  expect(await flow.consume(unlinked.headers, actor, unlinked.confirmation)).toBeNull();
  const original = await approved();
  expect(JSON.stringify([...rows])).not.toContain(link.rowId);
  expect(JSON.stringify(await flow.preview(original.headers, actor))).not.toContain(link.rowId);
  expect(await flow.consume(original.headers, actor, original.confirmation)).toMatchObject({ expectedAccountRowId: link.rowId });

  for (const replacement of [null, "relinked-row"]) {
    link.rowId = "original-private-row";
    const { headers, confirmation } = await approved();
    provider.mockClear();
    link.rowId = replacement;
    expect(await flow.preview(headers, actor)).toBeNull();
    expect(await flow.consume(headers, actor, confirmation)).toBeNull();
    expect(provider).not.toHaveBeenCalled();
  }
});

test("binds state to the exact callback, browser and current session before any exchange", async () => {
  const { start, flow, session, provider } = controlled();
  const { callback, headers, state } = await start();
  const other = await start();
  const duplicate = new Headers({ cookie: headers.get("cookie") + "; " + other.headers.get("cookie") });
  for (const result of [
    await flow.callback(callback, new Headers(), actor), await flow.callback(callback, duplicate, actor),
    await flow.callback(callback, other.headers, actor), await flow.callback(callback, headers, null),
    await flow.callback(callback, headers, { ...actor, sessionId: "other" }),
    await flow.callback(callback, headers, { ...actor, userId: "other" }),
    await flow.callback(new URL(callback.href.replace(origin, "https://other.test")), headers, actor),
    await flow.callback(new URL(callback.href.replace(state, other.state)), headers, actor),
    await flow.callback(new URL(callback.href + "&state=" + state), headers, actor),
  ]) expect(result).toEqual({ status: "unavailable", cookie: clearIdentityCookie });
  session.active = false;
  expect((await flow.callback(callback, headers, actor)).status).toBe("unavailable");
  expect(provider).not.toHaveBeenCalled();
});

test("consumes cancellation and malformed or replayed callbacks once", async () => {
  const { start, flow, provider } = controlled();
  const { callback, headers } = await start();
  const cancel = new URL(callback);
  cancel.searchParams.delete("code");
  cancel.searchParams.set("error", "access_denied");
  expect(await flow.callback(cancel, headers, actor)).toEqual({ status: "denied", cookie: clearIdentityCookie });
  expect((await flow.callback(callback, headers, actor)).status).toBe("unavailable");
  const second = await start();
  expect((await flow.callback(new URL(second.callback.href + "&code=ambiguous"), second.headers, actor)).status).toBe("unavailable");
  expect(provider).not.toHaveBeenCalled();
  const third = await start();
  const statuses = await Promise.all([1, 2].map(async () => (await flow.callback(third.callback, third.headers, actor)).status));
  expect(statuses.sort()).toEqual(["ready", "unavailable"]);
  expect(provider).toHaveBeenCalledTimes(2);
});

test("prevents a stale tab, switched session or revoked session from confirming a different identity", async () => {
  const { approved, flow, session } = controlled();
  const { headers, confirmation } = await approved();
  const other = await approved();
  expect(await flow.consume(headers, actor, other.confirmation)).toBeNull();
  expect(await flow.consume(other.headers, actor, confirmation)).toBeNull();
  expect(await flow.preview(headers, null)).toBeNull();
  expect(await flow.consume(headers, { ...actor, sessionId: "new" }, confirmation)).toBeNull();
  expect((await flow.preview(headers, actor))?.confirmation).toBe(confirmation);
  session.active = false;
  expect(await flow.preview(headers, actor)).toBeNull();
  expect(await flow.consume(headers, actor, confirmation)).toBeNull();
});

test("discards just the matching pending confirmation, without contacting the provider", async () => {
  const { approved, provider, flow } = controlled();
  const { headers, confirmation } = await approved();
  const other = await approved();
  provider.mockClear();
  await flow.discard(headers, actor, other.confirmation);
  await flow.discard(headers, null, confirmation);
  expect((await flow.preview(headers, actor))?.confirmation).toBe(confirmation);
  await flow.discard(headers, actor, confirmation);
  expect(await flow.preview(headers, actor)).toBeNull();
  expect(await flow.consume(headers, actor, confirmation)).toBeNull();
  expect((await flow.preview(other.headers, actor))?.confirmation).toBe(other.confirmation);
  expect(provider).not.toHaveBeenCalled();
});

test("rejects expired state, expired preview and locally tampered ciphertext", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { start, approved, rows, flow, provider } = controlled();
  const attempt = await start();
  vi.setSystemTime(Date.now() + 600_000);
  expect((await flow.callback(attempt.callback, attempt.headers, actor)).status).toBe("unavailable");
  expect(provider).not.toHaveBeenCalled();
  const { headers, confirmation } = await approved();
  vi.setSystemTime(Date.now() + 300_000);
  expect(await flow.preview(headers, actor)).toBeNull();
  expect(await flow.consume(headers, actor, confirmation)).toBeNull();
  const fresh = await approved();
  expect(rows.size).toBe(1);
  for (const row of rows.values()) row.value = "invalid";
  expect(await flow.preview(fresh.headers, actor)).toBeNull();
  expect(await flow.consume(fresh.headers, actor, fresh.confirmation)).toBeNull();
});

test("rechecks expiry when a provider response arrives after the confirmation window", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { approved, provider, flow } = controlled();
  const { headers, confirmation } = await approved(null);
  provider.mockImplementationOnce(async () => {
    vi.setSystemTime(Date.now() + 301_000);
    return Response.json(profile);
  });
  expect(await flow.consume(headers, null, confirmation)).toBeNull();
});

test("keeps provider errors private and refuses rename or revocation between preview and acceptance", async () => {
  const { approved, start, provider, flow } = controlled();
  for (const response of [Response.json({ ...profile, login: "changed" }), Response.json({ ...profile, id: 42 }),
    new Response(null, { status: 401 })]) {
    const { headers, confirmation } = await approved();
    provider.mockResolvedValueOnce(response);
    expect(await flow.consume(headers, actor, confirmation)).toBeNull();
    expect(await flow.preview(headers, actor)).toBeNull();
  }
  const attempt = await start();
  provider.mockResolvedValueOnce(Response.json(grant)).mockResolvedValueOnce(Response.json({ id: "wrong", login: "bad" }));
  expect(await flow.callback(attempt.callback, attempt.headers, actor)).toEqual({ status: "unavailable", cookie: clearIdentityCookie });
});
