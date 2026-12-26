import { workspaceRequestSchema } from "@nutshell/core/workspace-access";
import { loadConfig } from "@nutshell/server/config";
import { readBoundedBody } from "./request-body";

const maxTeamRequestBytes = 64 * 1024;
const statusCodes = {
  ready: 200, created: 201, updated: 200, deleted: 200,
  invalid: 400, forbidden: 403, unavailable: 404, conflict: 409, too_large: 413,
} as const;

export function teamResponse<T extends { status: keyof typeof statusCodes }>(body: T, status: number = statusCodes[body.status]): Response {
  return Response.json(body, { status, headers: {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  } });
}

type TeamWrite = { ok: true; input: unknown } | { ok: false; response: Response };

type TeamSearch = (headers: Headers, repositoryId: string, input: unknown) =>
  Promise<{ status: "ready" | "invalid" | "forbidden" | "unavailable" }>;

// A search is read-only. Send it through the same session-bound JSON guard
// as an edit so private terms stay out of URLs and access logs.
export function teamSearchHandler(kind: "task" | "note", search: TeamSearch) {
  return async function POST(request: Request, { params }: { params: Promise<{ repositoryId: string }> }): Promise<Response> {
    try {
      const { repositoryId } = await params;
      const body = await readTeamWrite(request, repositoryId, kind);
      if (!body.ok) return body.response;
      if (new URL(request.url).search) return teamResponse({ status: "invalid" });
      return teamResponse(await search(request.headers, repositoryId, body.input));
    } catch {
      return teamResponse({ status: "unavailable" }, 503);
    }
  };
}

// The task and note services recheck the session, membership and repository grant.
export function teamRequestDenial(request: Request, repositoryId: string, write = false) {
  const config = loadConfig();
  const enabled = (config.mode === "local-alpha" && config.deployment === "local") ||
    (config.mode === "live" && config.githubApp);
  if (!enabled || !config.origin || !workspaceRequestSchema.shape.repositoryId.safeParse(repositoryId).success) {
    return teamResponse({ status: "unavailable" });
  }
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (((write || origin !== null) && origin !== config.origin) || (site && site !== "same-origin" && (write || site !== "none")) ||
      (write && config.mode === "live" && !/^[A-Za-z0-9_-]{43}$/u.test(request.headers.get("x-nutshell-session") ?? ""))) {
    return teamResponse({ status: "forbidden" });
  }
  return null;
}

export async function readTeamWrite(request: Request, repositoryId: string, kind: "task" | "note"): Promise<TeamWrite> {
  const denial = teamRequestDenial(request, repositoryId, true);
  if (denial) return { ok: false, response: denial };
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return { ok: false, response: teamResponse({ status: "invalid", message: "Use an application/json request body." }, 415) };
  }

  try {
    const body = await readBoundedBody(request, maxTeamRequestBytes);
    if (!body) return { ok: false, response: teamResponse({ status: "too_large", message: "Request body is too large." }) };
    const input: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    return { ok: true, input };
  } catch {
    return { ok: false, response: teamResponse({ status: "invalid", message: "Provide a valid UTF-8 JSON " + kind + " request." }) };
  }
}
