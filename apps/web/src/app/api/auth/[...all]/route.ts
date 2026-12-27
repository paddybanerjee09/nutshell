import { loadConfig } from "@nutshell/server/config";
import { getAuth } from "@nutshell/server/runtime";
import { setTimeout as delay } from "node:timers/promises";
import { emailEnabled } from "../../../entry-mode";
import { readBoundedBody } from "../../request-body";

export const dynamic = "force-dynamic";

const privateHeaders = { "Cache-Control": "private, no-store" };
const accountMail = new Set(["/api/auth/sign-up/email", "/api/auth/send-verification-email", "/api/auth/request-password-reset"]);

async function handle(request: Request): Promise<Response> {
  try {
    const config = loadConfig();
    const { origin, mode } = config;
    const url = new URL(origin);
    if (request.headers.get("host") !== url.host) return new Response("Invalid request host", { status: 421, headers: privateHeaders });

    // Preserve the original Origin header for Better Auth's independent check.
    const routedUrl = new URL(request.url);
    const path = routedUrl.pathname.replace(/\/+$/u, "");
    if (mode === "live" && path === "/api/auth/nutshell/persona") {
      return Response.json({ status: "unavailable" }, { status: 404, headers: privateHeaders });
    }
    if (mode === "live" && path === "/api/auth/error" && request.method === "GET") {
      return new Response(null, { status: 303, headers: {
        ...privateHeaders, Location: new URL("/login?github=unavailable", url).href,
      } });
    }
    url.pathname = routedUrl.pathname;
    url.search = routedUrl.search;
    if ((config.deployment === "hosted" || emailEnabled(config)) && request.method === "POST") {
      const body = await readBoundedBody(request, 8192);
      if (!body) return Response.json({ status: "too_large" }, { status: 413, headers: privateHeaders });
      const headers = new Headers(request.headers);
      headers.delete("transfer-encoding");
      headers.set("content-length", String(body.byteLength));
      const start = performance.now();
      const response = await getAuth().handler(new Request(url, { method: "POST", headers, body: new Uint8Array(body) }));
      // SMTP runs independently. Smooth the remaining timing difference between
      // unknown addresses, duplicates, unlisted invitees and real DB writes.
      if (response.ok && config.deployment === "hosted" && accountMail.has(path)) {
        const remaining = 500 - (performance.now() - start);
        if (remaining > 0) await delay(remaining);
      }
      return response;
    }
    return await getAuth().handler(new Request(url, request));
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers: privateHeaders });
  }
}

export { handle as GET, handle as POST };
