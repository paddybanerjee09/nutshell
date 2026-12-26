import { workspaceRequestSchema, type WorkspaceResult } from "@nutshell/core/workspace-access";
import { loadConfig } from "@nutshell/server/config";
import { changeWorkspaceAccess } from "@nutshell/server/runtime";
import { readBoundedBody } from "../request-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const codes = { ok: 200, denied: 403, conflict: 409, expired: 410, unavailable: 503 } as const;

function reply(status: WorkspaceResult["status"] | "invalid", code: number) {
  return Response.json({ status }, { status: code, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  try {
    const config = loadConfig();
    if (config.mode !== "live" || (config.reviewMail && !config.githubApp)) return reply("unavailable", 404);
    if (request.headers.get("origin") !== config.origin ||
        !/^[A-Za-z0-9_-]{43}$/u.test(request.headers.get("x-nutshell-session") ?? "")) return reply("denied", 403);
    if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      return reply("invalid", 415);
    }
    let body: unknown;
    try {
      const bytes = await readBoundedBody(request, 512);
      if (!bytes) return reply("invalid", 413);
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return reply("invalid", 400);
    }
    const parsed = workspaceRequestSchema.safeParse(body);
    if (!parsed.success) return reply("invalid", 400);
    const { repositoryId, command } = parsed.data;
    const { status } = await changeWorkspaceAccess(request.headers, repositoryId, command);
    return reply(status, codes[status]);
  } catch {
    return reply("unavailable", 503);
  }
}
