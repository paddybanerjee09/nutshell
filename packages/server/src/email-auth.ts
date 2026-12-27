import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { z } from "zod";
import { matchesAccountSession } from "./account-controls.ts";
import { isConfiguredSecret } from "./github-app-settings.ts";
import { clearIdentityCookie } from "./github-identity-flow.ts";
import type { Enrollment } from "./hosted-policy.ts";

const basePath = "/api/auth";
const verified = "/login?verified=1";
const reset = "/login?intent=reset";
const googleError = "/login?error=google";
const linked = "/app/account?google=linked";
const linkError = "/app/account?google=error";
const invalidLink = "/login?error=invalid-link";
const minPasswordLength = 12;
const maxPasswordLength = 128;
const token = z.string().regex(/^[a-zA-Z0-9_-]{16,512}$/u);
const email = z.email().max(254).refine(value => !value.toLowerCase().endsWith("@github.nutshell.invalid"));
const password = z.string().min(minPasswordLength).max(maxPasswordLength);
const address = z.strictObject({ email });
const google = z.strictObject({ provider: z.literal("google") });
const publicErrors = new Set(["INVALID_EMAIL_OR_PASSWORD", "EMAIL_NOT_VERIFIED", "INVALID_TOKEN"]);
const privateHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

type Settings = {
  origin: string;
  authSecret: string;
  google?: { clientId: string; clientSecret: string };
  smtp?: { recipients: readonly string[] };
  enrollment?: Enrollment;
};

function allowNewEmailAccount(config: Settings, value: string | undefined) {
  if (!value || !email.safeParse(value).success) return false;
  const listed = config.smtp?.recipients.includes(value.toLowerCase());
  if (!config.enrollment) return !config.smtp || listed;
  return !!config.smtp && (config.enrollment.mode === "public" || (config.enrollment.mode === "invited" && listed));
}

const verificationKey = (token: string) => "nutshell:verify-email:" + token;

function denied(status: number, code = "UNAVAILABLE") {
  return { response: Response.json({ code }, { status, headers: privateHeaders }) };
}

function redirect(origin: string, path: string, headers = new Headers(privateHeaders)) {
  headers.set("Location", origin + path);
  return { response: new Response(null, { status: 303, headers }) };
}

// Accept only the destinations inserted by this server. Do not forward provider
// diagnostics or the verification link's signed token to the login page.
function finishRedirect(origin: string, location: string | null, headers: Headers) {
  const url = location && URL.parse(location, origin);
  if (!url || url.origin !== origin) return denied(400);
  if (url.href === origin + verified || url.href === origin + linked || url.href === origin + "/app") {
    return redirect(origin, url.pathname + url.search, headers);
  }
  if (url.pathname === "/login" && url.searchParams.get("intent") === "reset") {
    const result = token.safeParse(url.searchParams.get("token"));
    if (result.success && !url.searchParams.has("error")) return redirect(origin, reset + "&token=" + result.data);
    return redirect(origin, invalidLink);
  }
  if (url.pathname === "/login" && url.searchParams.has("verified")) return redirect(origin, invalidLink);
  return redirect(origin, url.pathname === "/app/account" ? linkError : googleError);
}

function emailBoundary(config: Settings, github: boolean): BetterAuthPlugin {
  const { origin } = config;
  const inputs = new Map<string, z.ZodType>([
    ["/sign-up/email", z.strictObject({
      email, password, name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u),
    })],
    ["/sign-in/email", z.strictObject({ email, password: z.string().min(1).max(maxPasswordLength) })],
    ["/send-verification-email", address],
    ["/request-password-reset", address],
    ["/reset-password", z.strictObject({ token, newPassword: password })],
    ["/sign-out", z.strictObject({})],
  ]);
  const mailDisabled = config.enrollment && !config.smtp;
  if (mailDisabled) {
    inputs.clear();
    inputs.set("/sign-out", z.strictObject({}));
  }
  if (config.google) {
    inputs.set("/sign-in/social", google);
    inputs.set("/link-social", google);
  }
  return {
    id: "nutshell-email-boundary",
    async onRequest(request, ctx) {
      const url = new URL(request.url);
      if (url.origin !== origin) return denied(403);
      if (!url.pathname.startsWith(basePath + "/")) return denied(404);
      const path = url.pathname.slice(basePath.length);
      const source = request.headers.get("origin");
      if (request.method === "GET") {
        if (path === "/get-session" && !url.search) return source && source !== origin ? denied(403) : undefined;
        if (mailDisabled) return denied(404);
        if (path === "/callback/google" && config.google) return;
        const params = url.searchParams;
        const signed = params.get("token");
        if (path === "/verify-email" && params.size === 2 && params.get("callbackURL") === origin + verified && signed) {
          if (config.enrollment && (signed.length > 2048 ||
            !await ctx.internalAdapter.consumeVerificationValue(verificationKey(signed)))) return redirect(origin, invalidLink);
          return;
        }
        if (/^\/reset-password\/[a-zA-Z0-9_-]{16,512}$/u.test(path) && params.size === 1 &&
          params.get("callbackURL") === origin + reset) return;
        if (path === "/verify-email" || path.startsWith("/reset-password/")) return redirect(origin, invalidLink);
        return denied(404);
      }
      const confirm = github && path === "/github-confirm";
      const schema = inputs.get(path);
      if (request.method !== "POST" || url.search || (!schema && !confirm)) return denied(404);
      if (source !== origin) return denied(403);
      if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
        return denied(415);
      }
      if (!schema) return; // The GitHub confirmation plugin validates its own body.
      const parsed = schema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return denied(400);

      // Parse the original, bounded request before Better Auth can discard
      // unknown fields. Callers may never supply callbacks or provider tokens.
      const data = parsed.data as Record<string, unknown>;
      // In private SMTP review an out-of-scope address can never receive its
      // verification link. Avoid creating a stranded account or echoing the list.
      if (path === "/sign-up/email" && (config.enrollment?.mode === "closed" ||
          (!config.enrollment && config.smtp && !allowNewEmailAccount(config, String(data.email))))) return denied(403);
      if (path === "/sign-up/email" || path === "/send-verification-email") data.callbackURL = origin + verified;
      if (path === "/request-password-reset") data.redirectTo = origin + reset;
      if (schema === google) {
        const linking = path === "/link-social";
        data.disableRedirect = true;
        data.callbackURL = origin + (linking ? linked : "/app");
        data.errorCallbackURL = origin + (linking ? linkError : googleError);
      }
      const headers = new Headers(request.headers);
      const body = JSON.stringify(data);
      headers.set("content-length", String(Buffer.byteLength(body)));
      return { request: new Request(url, { method: "POST", headers, body }) };
    },
    hooks: { before: [{
      matcher: ({ path }) => path === "/link-social",
      handler: createAuthMiddleware(async ctx => {
        const session = await getSessionFromCtx(ctx, { disableCookieCache: true });
        if (!session?.user.emailVerified || !matchesAccountSession(config.authSecret, {
          userId: session.user.id, sessionId: session.session.id,
        }, ctx.request?.headers.get("x-nutshell-session") ?? null)) throw new APIError("FORBIDDEN");
      }),
    }] },
    async onResponse(result) {
      const headers = new Headers(privateHeaders);
      for (const cookie of result.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
      if (result.status === 302 || result.status === 303) return finishRedirect(origin, result.headers.get("location"), headers);
      const body = await result.json().catch(() => null);
      if (!result.ok && body?.code === "INELIGIBLE_VERIFICATION") return redirect(origin, invalidLink);
      if (!result.ok) return denied(result.status, publicErrors.has(body?.code) ? body.code : "UNAVAILABLE");
      if (github && result.headers.get("x-nutshell-identity") === "1") {
        const status = z.enum(["ready", "conflict", "cancelled", "unavailable"]).catch("unavailable").parse(body?.status);
        // Never replace a newer session cookie when replaying a stale confirmation.
        if (status !== "ready") headers.delete("Set-Cookie");
        if (status !== "unavailable") headers.append("Set-Cookie", clearIdentityCookie);
        return { response: Response.json({ status }, { headers }) };
      }
      if (body?.url) {
        const dest = URL.parse(body.url);
        if (!config.google || !dest || dest.origin !== "https://accounts.google.com" ||
          dest.pathname !== "/o/oauth2/v2/auth" || dest.searchParams.get("redirect_uri") !== origin + basePath + "/callback/google" ||
          !dest.searchParams.has("state") || !dest.searchParams.has("code_challenge") ||
          dest.searchParams.get("code_challenge_method") !== "S256") return denied(503);
        return { response: Response.json({ url: dest.href }, { headers }) };
      }
      // Only HttpOnly cookies carry the session. Suppress provider responses,
      // raw session tokens and all account data at the browser boundary.
      const data = body === null || body?.session ? { signedIn: Boolean(body?.session) } : { success: true };
      return { response: Response.json(data, { headers }) };
    },
  };
}

// Google is a login identity only. Never retain its provider credentials.
async function stripGoogleTokens(account: { providerId?: string }) {
  if (account.providerId !== "google") return;
  return { data: { accessToken: null, refreshToken: null, idToken: null,
    accessTokenExpiresAt: null, refreshTokenExpiresAt: null } };
}

export function createEmailAuthOptions(config: Settings, options: {
  database: NonNullable<BetterAuthOptions["database"]>;
  sendLink: (email: string, purpose: "verify" | "reset", url: string) => Promise<void>;
  identity?: BetterAuthPlugin;
}): BetterAuthOptions {
  const url = URL.parse(config.origin);
  if (!url || url.protocol !== "https:" || url.origin !== config.origin) throw new Error("Account sign-in requires an HTTPS origin.");
  if (!isConfiguredSecret(config.authSecret, 32)) throw new Error("Set a valid BETTER_AUTH_SECRET.");
  const { origin } = url;
  // A signed verification JWT alone can be replayed until it expires. Bind it to
  // a one-use hashed DB entry, separate from Better Auth's reset and OAuth keys.
  const boundary = emailBoundary(config, !!options.identity);
  let adapter: Parameters<NonNullable<BetterAuthPlugin["init"]>>[0]["internalAdapter"];
  boundary.init = ctx => { adapter = ctx.internalAdapter; };
  async function deliver(address: string, purpose: "verify" | "reset", link: string) {
    if (!config.enrollment) return options.sendLink(address, purpose, link);
    // A mailbox, transport error or exhausted quota must not change the public
    // response or expose SMTP latency. A user can request another link.
    void options.sendLink(address, purpose, link).catch(() => console.error("Hosted account mail unavailable."));
  }
  return {
    database: options.database, baseURL: origin, basePath, secret: config.authSecret, trustedOrigins: [origin],
    logger: { disabled: true }, onAPIError: { errorURL: origin + googleError },
    advanced: {
      useSecureCookies: true, cookiePrefix: "nutshell-email", disableOriginCheck: false, disableCSRFCheck: false,
      ipAddress: { ipAddressHeaders: [] },
    },
    emailAndPassword: {
      enabled: !config.enrollment || !!config.smtp, requireEmailVerification: true, autoSignIn: false, minPasswordLength, maxPasswordLength,
      resetPasswordTokenExpiresIn: 1800, revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, url }) {
        if (user.emailVerified && email.safeParse(user.email).success) await deliver(user.email, "reset", url);
      },
    },
    emailVerification: {
      sendOnSignUp: true, sendOnSignIn: false, expiresIn: 3600, autoSignInAfterVerification: false,
      async sendVerificationEmail({ user, url, token }) {
        if (!allowNewEmailAccount(config, user.email)) return;
        if (config.enrollment) await adapter.createVerificationValue({
          identifier: verificationKey(token), value: user.id, expiresAt: new Date(Date.now() + 3600_000),
        });
        await deliver(user.email, "verify", url);
      },
      async beforeEmailVerification(user) {
        if (!allowNewEmailAccount(config, user.email)) {
          throw new APIError("FORBIDDEN", { code: "INELIGIBLE_VERIFICATION", message: "Verification unavailable." });
        }
      },
    },
    socialProviders: config.google ? { google: {
      clientId: config.google.clientId, clientSecret: config.google.clientSecret, prompt: "select_account",
      includeGrantedScopes: false, accessType: "online",
    } } : {},
    user: {
      validateUserInfo({ user, source }) {
        // Called immediately before both password and OAuth user creation.
        // Existing verified identities may still sign in or explicitly link.
        if (source.action === "create-user" && !allowNewEmailAccount(config, user.email)) return { error: "invalid_identity" };
        if (source.method === "oauth" && (source.oauth?.providerId !== "google" ||
          !user.emailVerified || !email.safeParse(user.email).success)) return { error: "invalid_identity" };
      },
    },
    databaseHooks: { account: { create: { before: stripGoogleTokens }, update: { before: stripGoogleTokens } } },
    account: {
      encryptOAuthTokens: true, storeStateStrategy: "database", skipStateCookieCheck: false, storeAccountCookie: false,
      updateAccountOnSignIn: false,
      accountLinking: { enabled: true, disableImplicitLinking: true, allowDifferentEmails: false, trustedProviders: [] },
    },
    session: { cookieCache: { enabled: false } },
    verification: { storeIdentifier: "hashed" },
    rateLimit: { enabled: true, storage: "memory", customRules: {
      "/sign-up/email": { window: 60, max: 6 }, "/sign-in/email": { window: 60, max: 12 },
      "/request-password-reset": { window: 60, max: 4 }, "/send-verification-email": { window: 60, max: 4 },
      "/reset-password": { window: 60, max: 8 }, "/link-social": { window: 60, max: 6 },
    } },
    plugins: [boundary, ...(options.identity ? [options.identity] : [])],
  };
}
