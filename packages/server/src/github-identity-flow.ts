import { createHash, randomBytes } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, exists, gt, like, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { createGitHubAppOAuthClient, validGitHubAppToken, type GitHubAppOAuthTokens } from "./github-app-auth.ts";
import { isConfiguredSecret, type GitHubAppSettings } from "./github-app-settings.ts";
import { createGitHubAppTransport } from "./github-app-transport.ts";
import { account, session, verification } from "./schema.ts";

type Actor = { userId: string; sessionId: string } | null;
type Options = { origin: string; app: GitHubAppSettings; authSecret: string; db: NodePgDatabase; fetch?: typeof fetch };
type Callback = { status: "ready" | "denied" | "unavailable"; cookie: string };
export type ConfirmedGitHubIdentity = {
  githubId: string; login: string; tokens: GitHubAppOAuthTokens; expectedAccountRowId: string | null;
};

const cookieName = "__Host-nutshell-github";
const namespace = "github-identity:";
const nonce = () => randomBytes(32).toString("base64url");
const nonceFormat = /^[A-Za-z0-9_-]{43}$/u;
const digest = (input: string) => createHash("sha256").update(input).digest("base64url");
const cookie = (value: string, seconds: number) =>
  `${cookieName}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
export const clearIdentityCookie = cookie("", 0);
const unavailable: Callback = { status: "unavailable", cookie: clearIdentityCookie };
const profile = z.object({ id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/u) });
const timestamp = z.iso.datetime().transform((value) => new Date(value));
const expectedAccountRowId = z.string().min(1).nullable();
const stored = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("authorize"), expectedAccountRowId, verifier: z.string().regex(nonceFormat) }),
  z.strictObject({ phase: z.literal("confirm"), expectedAccountRowId, profile, confirmation: z.string().regex(nonceFormat),
    tokens: z.strictObject({
      accessToken: z.string().refine((value) => validGitHubAppToken(value, "access")),
      refreshToken: z.string().refine((value) => validGitHubAppToken(value, "refresh")),
      accessTokenExpiresAt: timestamp, refreshTokenExpiresAt: timestamp,
      tokenType: z.literal("bearer"), scopes: z.array(z.string()).length(0),
    }),
  }),
]);

function browserSecret(headers: Headers) {
  const entries = headers.get("cookie")?.split(";").map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(cookieName + "="));
  if (entries?.length !== 1) return null;
  const value = entries[0]!.slice(cookieName.length + 1);
  return nonceFormat.test(value) ? value : null;
}

export function createGitHubIdentityFlow({ origin, app, authSecret, db, fetch: request }: Options) {
  const base = URL.parse(origin);
  if (base?.protocol !== "https:" || origin !== base.origin || !isConfiguredSecret(authSecret, 32)) {
    throw new Error("GitHub identity requires a trusted HTTPS origin and a session secret.");
  }
  const redirect = origin + "/api/auth/callback/github";
  const oauth = createGitHubAppOAuthClient(app, { fetch: request });
  const transport = createGitHubAppTransport({ appId: app.appId, clientId: app.clientId, privateKey: app.privateKey, fetch: request });

  function binding(actor: Actor, browser: string, state?: string) {
    if (actor !== null && (!actor.userId || !actor.sessionId)) throw new Error("Invalid session.");
    return namespace + digest(JSON.stringify([origin, app.appId, app.clientId, actor?.userId, actor?.sessionId, browser, state]));
  }

  // A linked sign-in must never become a first link after an unlink in another tab.
  // A replacement binding has a new row ID even if the provider ID is unchanged.
  async function linkedRow(actor: Actor) {
    if (!actor) return null;
    const [row] = await db.select({ id: account.id }).from(account)
      .where(and(eq(account.userId, actor.userId), eq(account.providerId, "github")));
    return row?.id ?? null;
  }

  async function save(id: string, data: z.infer<typeof stored>, seconds: number) {
    const expires = Math.min(Date.now() + seconds * 1000,
      data.phase === "confirm" ? data.tokens.accessTokenExpiresAt.getTime() : Infinity);
    if (expires <= Date.now()) throw new Error("Expired authorization.");
    const value = await symmetricEncrypt({ key: authSecret, data: JSON.stringify({ id, expires, data }) });
    const identifier = digest(id + (data.phase === "confirm" ? data.confirmation : ""));
    await db.insert(verification).values({ id, identifier, value, expiresAt: new Date(expires) });
  }

  // Preview never claims a row. Both one-use transitions bind the actor and
  // browser in the primary key and check the proof in the same DELETE.
  async function read(actor: Actor, headers: Headers, proof?: string, state?: string) {
    const browser = browserSecret(headers);
    if (!browser) return null;
    const id = binding(actor, browser, state);
    const current = actor && exists(db.select({ id: session.id }).from(session).where(and(
      eq(session.id, actor.sessionId), eq(session.userId, actor.userId), gt(session.expiresAt, sql`clock_timestamp()`),
    )));
    const scope = and(eq(verification.id, id), proof === undefined ? undefined : eq(verification.identifier, digest(id + proof)),
      gt(verification.expiresAt, sql`clock_timestamp()`), current ?? undefined);
    const [row] = proof === undefined
      ? await db.select({ value: verification.value }).from(verification).where(scope)
      : await db.delete(verification).where(scope).returning({ value: verification.value });
    if (!row) return null;
    const clear = await symmetricDecrypt({ key: authSecret, data: row.value });
    const payload = z.strictObject({ id: z.literal(id), expires: z.number().int(), data: stored }).parse(JSON.parse(clear));
    if (payload.data.expectedAccountRowId !== await linkedRow(actor)) return null;
    return payload.expires > Date.now() ? { ...payload.data, expires: payload.expires } : null;
  }

  async function identify(tokens: GitHubAppOAuthTokens) {
    return profile.parse(await transport.userRequest(tokens.accessToken, "/user"));
  }

  return {
    async start(actor: Actor) {
      const state = nonce();
      const browser = nonce();
      const verifier = nonce();
      await db.delete(verification).where(and(like(verification.id, namespace + "%"), lte(verification.expiresAt, sql`clock_timestamp()`)));
      await save(binding(actor, browser, state), { phase: "authorize", expectedAccountRowId: await linkedRow(actor), verifier }, 600);
      const authorization = new URL("https://github.com/login/oauth/authorize");
      authorization.search = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirect, state,
        code_challenge: digest(verifier), code_challenge_method: "S256" }).toString();
      return { url: authorization.href, cookie: cookie(browser, 600) };
    },

    async callback(url: URL, headers: Headers, actor: Actor): Promise<Callback> {
      try {
        const params = url.searchParams;
        const state = params.get("state");
        if (url.origin + url.pathname !== redirect || url.username || url.password || url.hash ||
            !state || !nonceFormat.test(state) || params.getAll("state").length !== 1) return unavailable;
        const pending = await read(actor, headers, "", state);
        if (pending?.phase !== "authorize") return unavailable;
        if (params.has("error")) {
          return !params.has("code") && params.getAll("error").length === 1 && params.get("error") === "access_denied"
            ? { status: "denied", cookie: clearIdentityCookie } : unavailable;
        }
        const code = params.get("code");
        if (!code || params.getAll("code").length !== 1 || !/^[A-Za-z0-9._~-]{1,1024}$/u.test(code)) return unavailable;
        const tokens = await oauth.exchangeAuthorizationCode(code, redirect, pending.verifier);
        const browser = nonce();
        const identity = await identify(tokens);
        if (pending.expires <= Date.now()) return unavailable;
        await save(binding(actor, browser), { phase: "confirm", expectedAccountRowId: pending.expectedAccountRowId,
          profile: identity, confirmation: nonce(), tokens }, 300);
        return { status: "ready", cookie: cookie(browser, 300) };
      } catch { return unavailable; }
    },

    async preview(headers: Headers, actor: Actor) {
      try {
        const pending = await read(actor, headers);
        if (pending?.phase !== "confirm") return null;
        return { githubId: String(pending.profile.id), login: pending.profile.login, confirmation: pending.confirmation };
      } catch { return null; }
    },

    async discard(headers: Headers, actor: Actor, confirmation: string): Promise<void> {
      if (nonceFormat.test(confirmation)) await read(actor, headers, confirmation);
    },

    async consume(headers: Headers, actor: Actor, confirmation: string): Promise<ConfirmedGitHubIdentity | null> {
      if (!nonceFormat.test(confirmation)) return null;
      try {
        const pending = await read(actor, headers, confirmation);
        if (pending?.phase !== "confirm" || pending.confirmation !== confirmation) return null;
        // Revocation or rename after preview requires a new approval.
        const { id, login } = await identify(pending.tokens);
        if (id !== pending.profile.id || login !== pending.profile.login || pending.expires <= Date.now()) return null;
        return { githubId: String(id), login, tokens: pending.tokens, expectedAccountRowId: pending.expectedAccountRowId };
      } catch { return null; }
    },
  };
}
