import { z } from "zod";

export const inviteRoles = ["manager", "member", "viewer"] as const;
export type InviteRole = typeof inviteRoles[number];
export type WorkspaceRole = "owner" | InviteRole;

const numericId = z.string().regex(/^[1-9]\d{0,15}$/u).refine(value => Number.isSafeInteger(Number(value)));
const offerId = z.uuid();
const role = z.enum(inviteRoles);

const connectionEpoch = z.int().positive().max(2_147_483_647);
export const connectionActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("disconnect"), connectionEpoch }),
  z.strictObject({ action: z.literal("reconnect"), connectionEpoch, installationId: z.int().positive() }),
]);
export type ConnectionAction = z.infer<typeof connectionActionSchema>;
export type ConnectionConfirmation = { connectionEpoch: number; sessionRef: string };

export const workspaceCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("invite"), githubId: numericId, role }),
  z.strictObject({ action: z.literal("role"), githubId: numericId, role }),
  z.strictObject({ action: z.literal("remove"), githubId: numericId }),
  z.strictObject({ action: z.literal("transfer"), githubId: numericId }),
  z.strictObject({ action: z.literal("revoke"), id: offerId }),
  z.strictObject({ action: z.literal("accept"), id: offerId }),
  z.strictObject({ action: z.literal("decline"), id: offerId }),
  z.strictObject({ action: z.literal("accept-transfer"), id: offerId }),
  z.strictObject({ action: z.literal("cancel-transfer"), id: offerId }),
]);
export const workspaceRequestSchema = z.strictObject({ repositoryId: numericId, command: workspaceCommandSchema });
export type WorkspaceCommand = z.infer<typeof workspaceCommandSchema>;
export type WorkspaceInvite = { id: string; githubId: string; role: InviteRole; expiresAt: string };
export type WorkspaceAccess = {
  disconnect?: ConnectionConfirmation;
  role: WorkspaceRole;
  githubId: string;
  members: { githubId: string; role: WorkspaceRole }[];
  invites: WorkspaceInvite[];
  transfer: { id: string; githubId: string; expiresAt: string } | null;
};
export type WorkspaceResult = { status: "ok" | "denied" | "unavailable" | "conflict" | "expired" };

// Roles only narrow access after the server has verified the session, membership,
// installation and current repository grant. Resource facts come from storage.
export type WorkspaceAction =
  | "read-shared" | "manage-access" | "manage-agents" | "manage-settings" | "disconnect"
  | "create-task" | "edit-task" | "assign-task" | "reassign-task" | "update-status" | "delete-task"
  | "create-note" | "edit-note" | "delete-note" | "post" | "moderate" | "message" | "create-group"
  | "contact" | "participate-group" | "manage-group" | "submit-evidence" | "propose-change";

export function canInWorkspace(actor: WorkspaceRole, action: WorkspaceAction, facts: {
  own?: boolean;
  assignedToSelf?: boolean;
  unassigned?: boolean;
  assigningSelf?: boolean;
  targetRole?: WorkspaceRole;
  participant?: boolean;
  groupLead?: boolean;
  canWriteGitHub?: boolean;
} = {}): boolean {
  const manages = actor === "owner" || actor === "manager";
  const contributes = manages || actor === "member";
  switch (action) {
    case "read-shared": return contributes || actor === "viewer";
    case "manage-access": case "manage-agents": case "manage-settings": case "disconnect":
      return actor === "owner";
    case "create-task": case "create-note": case "post": case "create-group": case "contact": return contributes;
    case "edit-task": case "edit-note": case "delete-note":
      return manages || (contributes && facts.own === true);
    case "assign-task": case "reassign-task": {
      const eligible = facts.targetRole === "owner" || facts.targetRole === "manager" || facts.targetRole === "member";
      return eligible && (manages || (action === "assign-task" && actor === "member" && facts.own === true &&
        facts.unassigned === true && facts.assigningSelf === true && facts.targetRole === actor));
    }
    case "update-status": return manages || (contributes && facts.assignedToSelf === true);
    case "delete-task": return manages || (contributes && facts.own === true && facts.unassigned === true);
    case "moderate": case "submit-evidence": return manages;
    case "message": case "participate-group": return contributes && facts.participant === true;
    case "manage-group": return contributes && facts.participant === true && facts.groupLead === true;
    case "propose-change": return contributes && facts.canWriteGitHub === true;
    default: return false;
  }
}
