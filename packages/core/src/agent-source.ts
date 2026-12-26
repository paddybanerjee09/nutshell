import { createHash } from "node:crypto";

/** Git tree entries, independent of branch names, commit IDs, order and vault metadata. */
export function agentSourceDigest(entries: readonly { path: string; mode: string; sha: string }[]): string {
  const paths = new Map<string, [string, string]>();
  for (const { path, mode, sha } of entries) {
    if (!path || !path.isWellFormed() || path.includes("\0") || paths.has(path) ||
        !/^(?:100644|100755|120000|160000)$/u.test(mode) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sha)) {
      throw new Error("Invalid Git source inventory.");
    }
    if (!path.startsWith(".nutshell/") && !path.startsWith("nutshell-vault/")) paths.set(path, [mode, sha]);
  }
  const digest = createHash("sha256").update("nutshell-source-v1\n");
  for (const path of [...paths.keys()].sort()) digest.update(JSON.stringify([path, ...paths.get(path)!]) + "\n");
  return digest.digest("hex");
}
