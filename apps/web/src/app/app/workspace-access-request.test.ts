import type { WorkspaceCommand } from "@nutshell/core/workspace-access";
import { describe, expect, it, vi } from "vitest";
import { workspaceAccessRequest, type AgentCommand } from "./workspace-access-request";

const repositoryId = "71";
const sessionRef = "a".repeat(43);
const signal = new AbortController().signal;
const id = "9c754841-b19d-4d19-adcf-0c2a41a02160";
const githubId = "7103";
const workspaceCommands: WorkspaceCommand[] = [
  { action: "invite", role: "member", githubId }, { action: "revoke", id },
  { action: "accept", id }, { action: "decline", id }, { action: "remove", githubId },
  { action: "role", githubId, role: "manager" }, { action: "transfer", githubId },
  { action: "cancel-transfer", id }, { action: "accept-transfer", id },
];
const agentCommands: (AgentCommand | undefined)[] = [
  undefined, { action: "issue", name: "Testing", days: 7 }, { action: "revoke", id },
  { action: "discard", assetId: "asset_screen" },
];

describe("workspace access and credential requests", () => {
  it("sends a continuation only for a scoped inventory read", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ agents: [], pending: [] }));
    const input = { panel: "agents", repositoryId, sessionRef, cursor: "next_123." + "b".repeat(43) } as const;
    await workspaceAccessRequest(input, signal, send);
    expect(send).toHaveBeenCalledWith("/api/repos/71/agents?cursor=" + input.cursor, expect.objectContaining({ method: "GET" }));
    await expect(workspaceAccessRequest({ ...input, cursor: "../wrong" }, signal, send)).rejects.toThrow();
    await expect(workspaceAccessRequest({ ...input, command: { action: "revoke", id } }, signal, send)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("pins each membership and invitation action to the reviewed session without changing the request body", async () => {
    for (const command of workspaceCommands) {
      const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status: "ok" }));
      await workspaceAccessRequest({ panel: "people", repositoryId, sessionRef, command }, signal, send);
      expect(send).toHaveBeenCalledWith("/api/workspace-access", expect.objectContaining({
        method: "POST", body: JSON.stringify({ repositoryId, command }), signal, credentials: "same-origin",
        cache: "no-store", redirect: "error",
      }));
      expect(new Headers(send.mock.calls[0]?.[1]?.headers).get("x-nutshell-session")).toBe(sessionRef);
    }
  });

  it("binds listing, issuance, revocation and discard to the original grant without retrying a stale request", async () => {
    for (const command of agentCommands) {
      const send = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 403 }));
      const response = await workspaceAccessRequest({ panel: "agents", repositoryId, sessionRef, command }, signal, send);
      expect(response.status).toBe(403);
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith("/api/repos/71/agents", expect.objectContaining({
        method: command ? "POST" : "GET", body: JSON.stringify(command), cache: "no-store", redirect: "error",
      }));
      expect(new Headers(send.mock.calls[0]?.[1]?.headers).get("x-nutshell-session")).toBe(sessionRef);
    }
  });

  it("sends nothing if the grant or repository ID is missing or malformed", async () => {
    const send = vi.fn<typeof fetch>();
    for (const input of [{ repositoryId, sessionRef: "" }, { repositoryId, sessionRef: "new" }, { repositoryId: "1/2", sessionRef }]) {
      await expect(workspaceAccessRequest({ ...input, panel: "agents" }, signal, send)).rejects.toThrow();
      await expect(workspaceAccessRequest({ ...input, panel: "people", command: { action: "accept", id } }, signal, send)).rejects.toThrow();
    }
    expect(send).not.toHaveBeenCalled();
  });
});
