import type { WorkspaceRole } from "@nutshell/core/workspace-access";
import { workspaceReference } from "./account-controls.ts";
import { loadConfig } from "./config.ts";
import { withFixtureRepositoryAccess, type FixtureRepositoryScope } from "./fixture-sync.ts";
import { withLiveWorkspace } from "./runtime.ts";

export type TeamScope = FixtureRepositoryScope & {
  role?: WorkspaceRole;
  sessionRef?: string;
  verifiedTarget?: string;
  connectionEpoch: number;
};

type StaleView = { status: "forbidden"; message: string };

export async function withTeamAccess<T>(headers: Headers, repositoryId: string,
  perform: (scope: TeamScope) => Promise<T>, targetUserId?: string | null, operation: "read" | "write" = "write") {
  const config = loadConfig();
  if (config.mode === "local-alpha" && config.deployment === "local") {
    return withFixtureRepositoryAccess(headers, repositoryId, scope => perform({ ...scope, connectionEpoch: 0 }));
  }
  if (config.mode !== "live" || !config.githubApp) return null;
  return withLiveWorkspace<T | StaleView>(headers, repositoryId, async scope => {
    // Compare inside the transaction that pins the user, session, role and
    // connection. An old tab must never create records in a later connection.
    const sessionRef = workspaceReference(config.authSecret, scope);
    if (operation === "write" && headers.get("x-nutshell-session") !== sessionRef) {
      return { status: "forbidden", message: "Workspace access changed. Reload the workspace." };
    }
    return perform({
      ...scope, sessionRef, epoch: scope.connectionEpoch, canWrite: scope.role === "owner" || scope.role === "manager",
      canConfigure: false, verifiedTarget: targetUserId === scope.userId ? scope.userId : scope.verifiedTarget,
    });
  }, false, targetUserId);
}
