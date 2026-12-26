import { existsSync } from "node:fs";
import { join } from "node:path";
import { projectRepositoryTree } from "@nutshell/core/snapshot";
import { hasOnlyHistoricalReferenceIssues, readLocalChangeHistory } from "./git-comparison.ts";
import { resolveCommit } from "./vault-files.ts";

export async function projectForAuthoring(cwd: string, files: ReadonlyMap<string, string>) {
  const result = projectRepositoryTree(files);
  if (result.ok || !hasOnlyHistoricalReferenceIssues(result.issues) || !existsSync(join(cwd, ".git"))) return result;
  const history = await readLocalChangeHistory(cwd, resolveCommit(cwd, "HEAD"));
  if (!history.ok) return history;
  return projectRepositoryTree(files, { acceptedChanges: history.acceptedChanges });
}
