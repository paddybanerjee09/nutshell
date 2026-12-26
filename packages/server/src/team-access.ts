import type { WorkspaceRole } from "@nutshell/core/workspace-access";
import { loadConfig } from "./config.ts";
import { withFixtureRepositoryAccess, type FixtureRepositoryScope } from "./fixture-sync.ts";
import { withLiveWorkspace } from "./runtime.ts";

export type TeamScope = FixtureRepositoryScope & {
  role?: WorkspaceRole;
  verifiedTarget?: string;
  connectionEpoch: number;
};

export async function withTeamAccess<T>(headers: Headers, repositoryId: string,
  perform: (scope: TeamScope) => Promise<T>, targetUserId?: string | null): Promise<T | null> {
  const config = loadConfig();
  if (config.mode === "local-alpha" && config.deployment === "local") {
    return withFixtureRepositoryAccess(headers, repositoryId, scope => perform({ ...scope, connectionEpoch: 0 }));
  }
  if (config.mode !== "live" || !config.githubApp) return null;
  return withLiveWorkspace(headers, repositoryId, scope => perform({
    ...scope, epoch: scope.connectionEpoch, canWrite: scope.role === "owner" || scope.role === "manager",
    canConfigure: false, verifiedTarget: targetUserId === scope.userId ? scope.userId : scope.verifiedTarget,
  }), false, targetUserId);
}
