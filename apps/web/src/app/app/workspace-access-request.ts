import { workspaceRequestSchema, type WorkspaceCommand } from "@nutshell/core/workspace-access";

export type AgentCommand = { action: "issue"; name: string; days: number }
  | { action: "revoke"; id: string } | { action: "discard"; assetId: string };

type AccessRequest = { repositoryId: string; sessionRef: string } & (
  | { panel: "people"; command: WorkspaceCommand }
  | { panel: "agents"; command?: AgentCommand; cursor?: string }
);

export async function workspaceAccessRequest(input: AccessRequest, signal: AbortSignal, send = fetch) {
  const { repositoryId, sessionRef, command } = input;
  if (!workspaceRequestSchema.shape.repositoryId.safeParse(repositoryId).success ||
    typeof sessionRef !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(sessionRef)) {
    throw new Error("Reopen the workspace to check access.");
  }
  const people = input.panel === "people";
  const cursor = !people && input.cursor;
  if (cursor && (command || !/^[A-Za-z0-9_-]{1,448}\.[A-Za-z0-9_-]{43}$/u.test(cursor))) throw new Error("Refresh the upload list.");
  const endpoint = people ? "/api/workspace-access" : "/api/repos/" + repositoryId + "/agents" +
    (cursor ? "?cursor=" + encodeURIComponent(cursor) : "");
  const headers = new Headers({ "x-nutshell-session": sessionRef });
  if (command) headers.set("Content-Type", "application/json");
  return send(endpoint, {
    method: command ? "POST" : "GET", headers, signal, credentials: "same-origin", cache: "no-store", redirect: "error",
    body: command ? JSON.stringify(people ? { repositoryId, command } : command) : undefined,
  });
}
