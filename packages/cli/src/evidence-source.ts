import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { agentSourceDigest } from "@nutshell/core/agent-source";
import type { AgentCapture } from "@nutshell/core/snapshot";
import { readGit, resolveCommit, unpackUtf8 } from "./vault-files.ts";

function git(cwd: string, args: string[], limit = 4096) {
  return readGit(cwd, ["-c", "core.fsmonitor=false", "--no-optional-locks", ...args], limit, "read local Git state");
}

function remote(cwd: string, args: string[]) {
  const url = git(cwd, args).toString("utf8").trim();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}?)(?:\.git)?\/?$/iu.exec(url);
  if (!match || /\/\.{1,2}$/u.test(match[1]!)) throw new Error("Set one credential-free GitHub origin URL for this checkout.");
  return match[1]!.toLowerCase();
}

// Evidence jobs live only in the current worktree's private Git administration
// directory. Never trust a repository file or user option as a cache path.
export function evidenceDirectory(cwd: string) {
  const root = realpathSync(cwd);
  const top = git(cwd, ["rev-parse", "--show-toplevel"]).toString("utf8").trimEnd();
  if (realpathSync(top) !== root) throw new Error("Run evidence commands at the root of a Git worktree.");
  const gitDir = realpathSync(git(cwd, ["rev-parse", "--absolute-git-dir"]).toString("utf8").trimEnd());
  const dotGit = join(root, ".git");
  if (gitDir !== dotGit) {
    const back = join(gitDir, "gitdir");
    if (!lstatSync(dotGit).isFile() || !lstatSync(back).isFile() ||
        realpathSync(resolve(gitDir, readFileSync(back, "utf8").trimEnd())) !== dotGit) {
      throw new Error("Expected a local Git directory or linked worktree.");
    }
  }
  return join(gitDir, "nutshell-evidence");
}

export function inspectSource(cwd: string) {
  const repository = remote(cwd, ["config", "--local", "--get-all", "remote.origin.url"]);
  if (remote(cwd, ["remote", "get-url", "--all", "origin"]) !== repository) {
    throw new Error("GitHub origin is ambiguous or rewritten.");
  }
  const source_revision = resolveCommit(cwd, "HEAD");
  const status = git(cwd, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"], 4_194_304);
  const dirty = unpackUtf8(status, "worktree status").split("\0").some(line => line && !/^(?:\.nutshell|nutshell-vault)\//u.test(line.slice(3)));
  const tree = git(cwd, ["ls-tree", "-rz", "--full-tree", source_revision], 16_777_216);
  const entries = unpackUtf8(tree, "Git tree").split("\0").filter(Boolean).map(line => {
    const tab = line.indexOf("\t");
    const [mode, , sha] = line.slice(0, tab).split(" ");
    if (tab < 0 || !mode || !sha) throw new Error("Cannot read the implementation tree.");
    return { mode, sha, path: line.slice(tab + 1) };
  });
  return { repository, source_revision, source_digest: agentSourceDigest(entries), dirty };
}

export type EvidenceSource = ReturnType<typeof inspectSource>;

export function sourceProblem(current: EvidenceSource, repository: string, capture?: AgentCapture) {
  if (repository.toLowerCase() !== current.repository) return "remote-mismatch";
  if (current.dirty) return "dirty";
  if (capture && current.source_digest !== capture.source_digest) return "stale";
  return null;
}

export function requireSource(current: EvidenceSource, repository: string, capture?: AgentCapture) {
  const issue = sourceProblem(current, repository, capture);
  if (issue === "remote-mismatch") throw new Error("GitHub origin must match the selected owner/repository.");
  if (issue === "dirty") throw new Error("Commit implementation changes first. Only .nutshell and nutshell-vault edits may be pending.");
  if (issue === "stale") throw new Error("Stale evidence. Capture a new reference for the current implementation.");
}
