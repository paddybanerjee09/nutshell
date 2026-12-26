import { trackedPath } from "@nutshell/core/snapshot";
import { readGit, resolveCommit, unpackUtf8 } from "./vault-files.ts";

// Never reflect arbitrary tree names, credentials, dotfiles or shell syntax to an
// agent. This intentionally omits some legitimate paths. Report gaps to callers.
const sensitive = /secret|credential|password|passwd|token|passphrase|private|api[_. -]?key|access[_. -]?key|id_(?:rsa|ed25519|dsa|ecdsa)|(?:^|[./ _-])(?:keys?|auth|login|sign[-_]?in|cookies?|sessions?|certs?|certificates?|env|secrets?|nsa|github_pat|gh[pousr])(?:[./ _-]|$)|[a-z0-9_-]{40,}/iu;
const omitted = /^(?:node_modules|vendor|third[_-]party|dist|build|out|generated|coverage|__tests__|tests?|fixtures?|__fixtures__|mocks?|__mocks__|snapshots?|__snapshots__|cache|archive|logs?|tmp|temp)$/iu;

export function safeMapLabel(value: string) {
  return /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/u.test(value) && !sensitive.test(value);
}

export function isMappingPath(path: string): boolean {
  return trackedPath.safeParse(path).success && path.split("/").length <= 32 &&
    path.split("/").every(part => {
      // Inspect the name inside a validated parameter or a route group, so
      // [token], [[...auth]] and (private) still fail the ordinary filters.
      const label = part.startsWith("[") ? part.replace(/^\[\[?(?:\.\.\.)?|\]\]?/gu, "")
        : part.replace(/^\((\w[\w-]*)\)$/u, "$1");
      return safeMapLabel(label) && !omitted.test(label);
    }) &&
    !/^(?:nutshell-vault\/|(?:AGENTS|SPEC|README)\.md$)/iu.test(path) &&
    !/(?:^|\.)(?:test|spec|stories|generated|min|bundle|pem|key|p12|pfx|jks|crt|der|csr|kdbx|keystore|sqlite|db|bak|dump)(?:\.|$)/iu.test(path);
}

function git(cwd: string, args: string[], limit: number) {
  return readGit(cwd, ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], limit, "inspect local source");
}

function implementationDirty(cwd: string) {
  try {
    // A racy file timestamp can cause Git status to invoke a configured clean
    // filter. Disable drivers here, including Git LFS, and never recurse into
    // submodule worktrees. Do not echo their names or any status output.
    const config = git(cwd, ["config", "--name-only", "--list", "-z"], 256 * 1024);
    const filters = new Set<string>();
    for (const name of unpackUtf8(config, "Git configuration").split("\0")) {
      if (!/^filter\./iu.test(name)) continue;
      const match = /^filter\.([A-Za-z0-9_.-]{1,64})\.\w+$/iu.exec(name);
      if (!match || filters.size >= 64) return null;
      filters.add(match[1]!);
    }
    const disable = [...filters].flatMap(name => [
      "-c", "filter." + name + ".process=", "-c", "filter." + name + ".clean=", "-c", "filter." + name + ".required=false",
    ]);
    const result = git(cwd, [...disable, "status", "--porcelain=v1", "-z", "--no-renames",
      "--untracked-files=normal", "--ignore-submodules=dirty"], 4 * 1024 * 1024);
    return unpackUtf8(result, "Git status").split("\0").some(row =>
      row !== "" && !/^(?:\.nutshell|nutshell-vault)\//u.test(row.slice(3)));
  } catch {
    return null;
  }
}

export function readMappingSource(cwd: string) {
  const root = git(cwd, ["rev-parse", "--is-inside-work-tree", "--show-prefix"], 1024);
  if (!/^true\r?\n\r?\n$/u.test(root.toString("utf8"))) throw new Error("Run from the root of a Git checkout.");
  const head = resolveCommit(cwd, "HEAD");
  const listing = git(cwd, ["ls-tree", "-rz", "--full-tree", head], 8 * 1024 * 1024);
  const paths = new Set<string>();
  let omitted = 0;
  let count = 0;
  for (const row of unpackUtf8(listing, "Git tree").split("\0")) {
    if (!row) continue;
    const path = row.slice(row.indexOf("\t") + 1);
    if (++count > 5_000 || Buffer.byteLength(path) > 512) throw new Error("Local tree exceeds the survey limits.");
    if (/^(?:\.nutshell|nutshell-vault)\//u.test(path) || /^(?:AGENTS|README|SPEC)\.md$/u.test(path)) continue;
    if (/^100(?:644|755) blob [a-f0-9]{40}(?:[a-f0-9]{24})?\t/u.test(row) && isMappingPath(path)) paths.add(path);
    else omitted++;
  }
  const dirty = implementationDirty(cwd);
  if (resolveCommit(cwd, "HEAD") !== head) throw new Error("HEAD changed during the local survey.");
  return { head, paths, dirty, omitted };
}
