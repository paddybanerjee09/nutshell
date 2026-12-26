import { loadConfig } from "@nutshell/server/config";
import { readBoundedBody } from "./request-body";

export const visualHeaders = {
  "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
};
export type RepoParams = { params: Promise<{ repositoryId: string }> };

export function privateFailure(status = 404) {
  return Response.json({ status: "unavailable" }, { status, headers: visualHeaders });
}

export function linkedOrigin() {
  const config = loadConfig();
  return config.mode === "live" && config.githubApp ? config.origin : null;
}

export function privateJson(value: unknown) {
  return value == null ? privateFailure() : Response.json(value, { headers: { ...visualHeaders, "X-Nutshell-Provider": "github" } });
}

export async function readVisualBody(request: Request, maxBytes: number) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return privateFailure(415);
  const bytes = await readBoundedBody(request, maxBytes);
  if (!bytes) return privateFailure(413);
  try {
    return { data: JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)) as unknown };
  } catch {
    return privateFailure(400);
  }
}
