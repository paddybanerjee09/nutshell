import { loadConfig } from "@nutshell/server/config";

// Reject fixture-only reads before resolving IDs, sessions or storage.
export function fixtureReadDenial(): Response | null {
  let status = 404;
  try {
    const config = loadConfig();
    if (config.mode === "local-alpha" && config.deployment === "local") return null;
  } catch {
    status = 503;
  }
  return Response.json({ status: "unavailable" }, { status, headers: {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  } });
}
