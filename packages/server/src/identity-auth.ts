import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import type { createGitHubIdentityFlow } from "./github-identity-flow.ts";
import { bindGitHubProof } from "./github-session-proof.ts";
import type { Enrollment } from "./hosted-policy.ts";
import { confirmGitHubIdentity } from "./linked-account.ts";

type Flow = ReturnType<typeof createGitHubIdentityFlow>;
type Session = { user: { id: string }; session: { id: string } } | null;

export function identityActor(session: Session) {
  return session ? { userId: session.user.id, sessionId: session.session.id } : null;
}

export function identityConfirmation(db: NodePgDatabase, flow: Flow, enrollment?: Enrollment): BetterAuthPlugin {
  return {
    id: "nutshell-identity-confirmation",
    endpoints: {
      confirmGitHub: createAuthEndpoint("/github-confirm", {
        method: "POST", requireRequest: true,
        body: z.strictObject({ confirmation: z.string().regex(/^[A-Za-z0-9_-]{43}$/u), action: z.enum(["confirm", "cancel"]) }),
      }, async ctx => {
        const { headers } = ctx.request;
        const current = await getSessionFromCtx(ctx, { disableCookieCache: true });
        const actor = identityActor(current);
        const { confirmation } = ctx.body;
        ctx.setHeader("x-nutshell-identity", "1");
        if (ctx.body.action === "cancel") {
          await flow.discard(headers, actor, confirmation);
          return ctx.json({ status: "cancelled" });
        }
        const identity = await flow.consume(headers, actor, confirmation);
        if (!identity) return ctx.json({ status: "unavailable" });
        const result = await confirmGitHubIdentity(db, actor, identity, ctx.context.secretConfig, enrollment);
        if (result.status !== "ready") return ctx.json({ status: result.status });
        const user = await ctx.context.internalAdapter.findUserById(result.userId);
        if (!user) return ctx.json({ status: "unavailable" });
        const session = await ctx.context.internalAdapter.createSession(user.id);
        if (!session) return ctx.json({ status: "unavailable" });
        try {
          const bound = await bindGitHubProof(db, { userId: user.id, sessionId: session.id }, identity.githubId,
            { accountRowId: result.accountRowId, previous: actor });
          if (!bound) throw new Error();
          await setSessionCookie(ctx, { user, session });
          return ctx.json({ status: "ready" });
        } catch {
          await ctx.context.internalAdapter.deleteSession(session.token);
          throw new Error("GitHub session unavailable.");
        }
      }),
    },
  };
}

// These paths replace automatic provider sign-in in linked review and hosted mode.
// A callback creates a pending preview, never a session or an account.
export function linkedIdentityHandler(origin: string, flow: Flow,
  getSession: (headers: Headers) => Promise<Session>, delegate: (request: Request) => Promise<Response>) {
  const start = z.strictObject({
    provider: z.literal("github"), disableRedirect: z.literal(true), callbackURL: z.literal(origin + "/app"),
    errorCallbackURL: z.literal(origin + "/login?github=unavailable"),
  });
  const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
  const reject = (status: number) => Response.json({ status: "unavailable" }, { status, headers });
  let starts: number[] = [];
  return async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname !== "/api/auth/sign-in/social" && url.pathname !== "/api/auth/callback/github") return delegate(request);
    if (url.origin !== origin) return reject(403);
    try {
      if (url.pathname === "/api/auth/sign-in/social") {
        if (request.method !== "POST" || url.search || request.headers.get("origin") !== origin) return reject(403);
        if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return reject(415);
        const input: unknown = await request.clone().json().catch(() => null);
        if (z.strictObject({ provider: z.literal("google") }).safeParse(input).success) return delegate(request);
        if (!start.safeParse(input).success) return reject(400);
        starts = starts.filter(t => Date.now() - t < 60_000);
        if (starts.length >= 12) return reject(429);
        starts.push(Date.now());
        const pending = await flow.start(identityActor(await getSession(request.headers)));
        return Response.json({ url: pending.url }, { headers: { ...headers, "Set-Cookie": pending.cookie } });
      }
      if (request.method !== "GET") return reject(405);
      const actor = identityActor(await getSession(request.headers));
      const result = await flow.callback(url, request.headers, actor);
      const next = result.status === "ready" ? "/login/confirm" : (actor ? "/app" : "/login") + "?github=" + result.status;
      return new Response(null, { status: 303, headers: { ...headers, Location: origin + next, "Set-Cookie": result.cookie } });
    } catch {
      return reject(503);
    }
  };
}
