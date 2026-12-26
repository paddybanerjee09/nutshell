import { describe, expect, it } from "vitest";
import { canInWorkspace, connectionActionSchema, workspaceRequestSchema, type WorkspaceAction, type WorkspaceRole } from "./workspace-access.ts";

it("requires a deliberate connection action for an exact positive epoch", () => {
  const disconnect = { action: "disconnect", connectionEpoch: 1 };
  const reconnect = { action: "reconnect", installationId: 2, connectionEpoch: 3 };
  expect(connectionActionSchema.parse(disconnect)).toEqual(disconnect);
  expect(connectionActionSchema.parse(reconnect)).toEqual(reconnect);
  for (const input of [{ action: "disconnect" }, { ...disconnect, installationId: 2 }, { ...reconnect, userId: "me" },
    { ...reconnect, connectionEpoch: 0 }, { ...reconnect, installationId: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(connectionActionSchema.safeParse(input).success).toBe(false);
  }
});

describe("independent workspace capabilities", () => {
  it.each(["owner", "manager", "member", "viewer"] as const)("enforces scope for %s", role => {
    const contributes = role !== "viewer";
    const manages = role === "owner" || role === "manager";
    expect(canInWorkspace(role, "read-shared")).toBe(true);
    for (const action of ["manage-access", "manage-settings", "manage-agents", "disconnect"] as const) {
      expect(canInWorkspace(role, action, { canWriteGitHub: true })).toBe(role === "owner");
    }
    for (const action of ["create-task", "post", "create-note", "create-group"] as const) {
      expect(canInWorkspace(role, action)).toBe(contributes);
    }
    for (const action of ["moderate", "submit-evidence"] as const) {
      expect(canInWorkspace(role, action)).toBe(manages);
    }
    for (const action of ["edit-note", "delete-note", "edit-task"] as const) {
      expect(canInWorkspace(role, action, { own: true })).toBe(contributes);
      expect(canInWorkspace(role, action, { own: false })).toBe(manages);
    }
    for (const action of ["message", "participate-group", "manage-group"] as const) {
      expect(canInWorkspace(role, action, { groupLead: true })).toBe(false);
      expect(canInWorkspace(role, action, { participant: true, groupLead: true })).toBe(contributes);
    }
    expect(canInWorkspace(role, "manage-group", { participant: true })).toBe(false);
    expect(canInWorkspace(role, "propose-change")).toBe(false);
    expect(canInWorkspace(role, "propose-change", { canWriteGitHub: true })).toBe(contributes);
    for (const action of ["assign-task", "reassign-task"] as const) {
      expect(canInWorkspace(role, action, { targetRole: "viewer" })).toBe(false);
      expect(canInWorkspace(role, action, { targetRole: "member" })).toBe(manages);
    }
    expect(canInWorkspace(role, "delete-task", { own: true })).toBe(manages);
    expect(canInWorkspace(role, "delete-task", { own: true, unassigned: true })).toBe(contributes);
    expect(canInWorkspace(role, "update-status", { own: true })).toBe(manages);
    expect(canInWorkspace(role, "update-status", { assignedToSelf: true })).toBe(contributes);
  });

  it("distinguishes first self-assignment from reassigning another person's task", () => {
    const facts = { own: true, unassigned: true, assigningSelf: true, targetRole: "member" } as const;
    expect(canInWorkspace("member", "assign-task", facts)).toBe(true);
    expect(canInWorkspace("member", "assign-task", { ...facts, own: false })).toBe(false);
    expect(canInWorkspace("member", "reassign-task", facts)).toBe(false);
    expect(canInWorkspace("admin" as WorkspaceRole, "read-shared")).toBe(false);
    expect(canInWorkspace("owner", "other" as WorkspaceAction)).toBe(false);
  });
});

describe("workspace request boundary", () => {
  const invite = { action: "invite", githubId: "42", role: "manager" };
  it("accepts canonical identifiers and rejects authority supplied by the caller", () => {
    expect(workspaceRequestSchema.safeParse({ repositoryId: "9", command: invite }).success).toBe(true);
    for (const command of [ { ...invite, role: "owner" }, { ...invite, admin: true }, { ...invite, githubId: "042" },
      { ...invite, githubId: "9007199254740992" }, { action: "accept", id: "42" }, { action: "transfer", githubId: 2 }]) {
      expect(workspaceRequestSchema.safeParse({ repositoryId: "9", command }).success).toBe(false);
    }
    expect(workspaceRequestSchema.safeParse({ repositoryId: "9", actor: "owner", command: invite }).success).toBe(false);
  });
});
