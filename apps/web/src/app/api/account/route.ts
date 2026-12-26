import { accountCommandSchema, type AccountControls, type AccountResult } from "@nutshell/core/account-controls";
import { loadConfig } from "@nutshell/server/config";
import { updateAccountControls } from "@nutshell/server/runtime";
import { emailEnabled } from "../../entry-mode";
import { readBoundedBody } from "../request-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const codes = { ok: 200, sent: 200, invalid: 400, conflict: 409, denied: 403, limited: 429, unavailable: 503 } as const;
const headers = {
  "Cache-Control": "private, no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

// A session reference is an opaque control handle. Never serialize a runtime
// session, credential or verification record, even on a successful update.
function publicAccount(account: AccountControls): AccountControls {
  const { name, timeZone, email, linked, githubId, unlinkBlock, leaveCount, truncated } = account;
  const sessions = account.sessions.map(({ ref, current, createdAt, expiresAt, browser }) =>
    ({ ref, current, createdAt, expiresAt, browser }));
  return { name, timeZone, email, linked, githubId, unlinkBlock, leaveCount, sessions, truncated };
}

function reply({ status, account }: AccountResult, code?: number) {
  if (typeof status !== "string" || !Object.hasOwn(codes, status)) {
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
  const body = status === "ok" && account ? { status, account: publicAccount(account) } : { status };
  return Response.json(body, { status: code ?? codes[status], headers });
}

export async function POST(request: Request): Promise<Response> {
  try {
    const config = loadConfig();
    if (!emailEnabled(config)) return reply({ status: "unavailable" }, 404);
    const url = new URL(request.url);
    const site = request.headers.get("sec-fetch-site");
    if (request.headers.get("origin") !== config.origin ||
        !/^[a-zA-Z0-9_-]{43}$/u.test(request.headers.get("x-nutshell-session") ?? "") ||
        (request.headers.get("host") ?? url.host) !== new URL(config.origin).host ||
        (site !== null && site !== "same-origin")) return reply({ status: "denied" });
    if (url.search) return reply({ status: "invalid" });
    if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return reply({ status: "invalid" }, 415);
    }
    let body: unknown;
    try {
      const bytes = await readBoundedBody(request, 4096);
      if (!bytes) return reply({ status: "invalid" }, 413);
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return reply({ status: "invalid" });
    }
    const parsed = accountCommandSchema.safeParse(body);
    if (!parsed.success) return reply({ status: "invalid" });
    return reply(await updateAccountControls(request.headers, parsed.data));
  } catch {
    return reply({ status: "unavailable" });
  }
}
