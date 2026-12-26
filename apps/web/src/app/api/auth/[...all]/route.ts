import { loadConfig } from "@nutshell/server/config";
import { getAuth } from "@nutshell/server/runtime";
import { emailEnabled } from "../../../entry-mode";
import { readBoundedBody } from "../../request-body";

export const dynamic = "force-dynamic";

const privateHeaders = { "Cache-Control": "private, no-store" };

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
    if (emailEnabled(config) && request.method === "POST") {
      const body = await readBoundedBody(request, 8192);
      if (!body) return Response.json({ status: "too_large" }, { status: 413, headers: privateHeaders });
      const headers = new Headers(request.headers);
      headers.delete("transfer-encoding");
      headers.set("content-length", String(body.byteLength));
      return await getAuth().handler(new Request(url, { method: "POST", headers, body: new Uint8Array(body) }));
    }
    return await getAuth().handler(new Request(url, request));
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers: privateHeaders });
  }
}

export { handle as GET, handle as POST };
