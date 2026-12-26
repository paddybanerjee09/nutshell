import { createHmac } from "node:crypto";
import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { z } from "zod";
import { isConfiguredSecret } from "./github-app-settings.ts";
import { clearIdentityCookie } from "./github-identity-flow.ts";

const basePath = "/api/auth";
const send = "/email-otp/send-verification-otp";
const verify = "/sign-in/email-otp";
const allowed = new Set([send, verify, "/sign-out"]);
// GitHub-first internal identifiers are never a mailbox or an OTP destination.
const email = z.email().max(254).refine(value => !value.toLowerCase().endsWith("@github.nutshell.invalid"));
const sendInput = z.strictObject({ email, type: z.literal("sign-in") });
const verifyInput = z.strictObject({
  email, otp: z.string().regex(/^\d{6}$/u),
  name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u).optional(),
});
const publicErrors = new Set(["INVALID_OTP", "OTP_EXPIRED", "TOO_MANY_ATTEMPTS"]);
const privateHeaders = { "Cache-Control": "private, no-store" };
const deliveryFailure = "x-nutshell-code-unavailable";

function denied(status: number, code = "UNAVAILABLE") {
  return { response: Response.json({ code }, { status, headers: privateHeaders }) };
}

function emailBoundary(origin: string, linked: boolean): BetterAuthPlugin {
  return {
    id: "nutshell-email-boundary",
    async onRequest(request) {
      const url = new URL(request.url);
      const path = url.pathname.slice(basePath.length);
      const read = request.method === "GET" && path === "/get-session";
      const post = allowed.has(path) || (linked && path === "/github-confirm");
      if (!url.pathname.startsWith(basePath + "/") || url.search ||
          (!read && (request.method !== "POST" || !post))) return denied(404);
      const source = request.headers.get("origin");
      if (url.origin !== origin || ((!read || source !== null) && source !== origin)) return denied(403);
      if (!read && request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
        return denied(415);
      }
    },
    hooks: { before: [{
      matcher: ({ path }) => path === send || path === verify,
      handler: createAuthMiddleware(async ({ path, body }) => {
        const result = (path === send ? sendInput : verifyInput).safeParse(body);
        if (!result.success) throw new APIError("BAD_REQUEST", { message: "Invalid email sign-in request." });
        return { context: { body: result.data } };
      }),
    }] },
    async onResponse(result) {
      if (result.headers.has(deliveryFailure)) return denied(503);
      // Browser auth uses only the HttpOnly cookie. Never return Better Auth's raw
      // session token, user profile or adapter diagnostics to client JavaScript.
      const body = await result.json().catch(() => null);
      if (!result.ok) {
        return denied(result.status, publicErrors.has(body?.code) ? body.code : "UNAVAILABLE");
      }
      const headers = new Headers(privateHeaders);
      if (linked && result.headers.get("x-nutshell-identity") === "1") {
        const status = z.enum(["ready", "conflict", "cancelled", "unavailable"]).catch("unavailable").parse(body?.status);
        // A late replay may present an obsolete session cookie. Do not clear
        // the newer browser session or replace its pending confirmation.
        if (status === "ready") {
          for (const cookie of result.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
        }
        if (status !== "unavailable") headers.append("Set-Cookie", clearIdentityCookie);
        return { response: Response.json({ status }, { headers }) };
      }
      for (const cookie of result.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
      const data = body === null || body?.session ? { signedIn: Boolean(body?.session) } : { success: true };
      return { response: Response.json(data, { headers }) };
    },
  };
}

export function createEmailAuthOptions(config: { origin: string; authSecret: string }, options: {
  database: NonNullable<BetterAuthOptions["database"]>;
  sendCode: (email: string, otp: string) => Promise<void>;
  identity?: BetterAuthPlugin;
}): BetterAuthOptions {
  const url = URL.parse(config.origin);
  if (!url || url.protocol !== "https:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.origin !== config.origin) throw new Error("Email review requires a loopback HTTPS origin.");
  if (!isConfiguredSecret(config.authSecret, 32)) throw new Error("Set a valid BETTER_AUTH_SECRET.");
  const { origin } = url;
  return {
    database: options.database, baseURL: origin, basePath, secret: config.authSecret, trustedOrigins: [origin],
    logger: { disabled: true }, onAPIError: { throw: true },
    advanced: {
      useSecureCookies: true, cookiePrefix: "nutshell-email", disableOriginCheck: false, disableCSRFCheck: false,
      // The private server has one local client address. Ignore spoofable proxy headers.
      ipAddress: { ipAddressHeaders: [] },
    },
    account: { accountLinking: { enabled: false } },
    session: { cookieCache: { enabled: false } },
    verification: { storeIdentifier: "hashed" },
    rateLimit: { enabled: true, storage: "memory", customRules: { [send]: { window: 60, max: 4 } } },
    plugins: [emailBoundary(origin, !!options.identity), ...(options.identity ? [options.identity] : []), emailOTP({
      otpLength: 6, expiresIn: 300, allowedAttempts: 3, resendStrategy: "rotate", rateLimit: { window: 60, max: 12 },
      storeOTP: {
        async hash(otp) {
          return createHmac("sha256", config.authSecret).update("nutshell-email-otp:").update(otp).digest("base64url");
        },
      },
      async sendVerificationOTP({ email, otp, type }, ctx) {
        if (type !== "sign-in" || !ctx) throw new APIError("FORBIDDEN");
        try {
          await options.sendCode(email, otp);
        } catch {
          // Better Auth catches delivery exceptions as background work. Signal the
          // response hook explicitly and invalidate the undelivered code.
          ctx.setHeader(deliveryFailure, "1");
          await ctx.context.internalAdapter.deleteVerificationByIdentifier("sign-in-otp-" + email);
        }
      },
    })],
  };
}
