import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { inflateSync } from "node:zlib";

const hash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const decoder = new TextDecoder("utf-8", { fatal: true });

function requireDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error("Expected a private verification directory.");
  return path;
}

function store(directory: string) {
  if (dirname(directory) !== resolve(".local") || !/^verify-[\w-]+$/u.test(basename(directory))) {
    throw new Error("Controlled Git data requires an isolated verification run.");
  }
  requireDirectory(dirname(directory));
  return join(requireDirectory(directory), "controlled-objects");
}

function read(path: string, limit: number) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) throw new Error("Unexpected verification data.");
  return readFileSync(path);
}

// The test creates a small fresh checkout. Read only its loose, committed Git
// objects. No hooks, config, untracked files, working tree filters or network.
export function publishControlledTree(directory: string, checkout: string): string {
  const target = store(directory);
  if (checkout !== join(directory, "calendar")) throw new Error("Unexpected verification checkout.");
  const git = requireDirectory(join(requireDirectory(checkout), ".git"));
  const objects = requireDirectory(join(git, "objects"));
  let head = read(join(git, "HEAD"), 512).toString("ascii").trim();
  if (head.startsWith("ref: refs/heads/")) {
    const parts = head.slice(5).split("/");
    if (!parts.every(part => /^[\w-][\w.-]*$/u.test(part))) throw new Error("Unsupported test branch.");
    const name = parts.pop()!;
    const branch = parts.reduce((dir, part) => requireDirectory(join(dir, part)), git);
    head = read(join(branch, name), 256).toString("ascii").trim();
  }
  if (!hash.test(head)) throw new Error("Expected a committed verification revision.");

  function object(sha: string, type: "commit" | "tree" | "blob") {
    if (!hash.test(sha)) throw new Error("Invalid controlled object ID.");
    const bucket = requireDirectory(join(objects, sha.slice(0, 2)));
    const bytes = inflateSync(read(join(bucket, sha.slice(2)), 512 * 1024), { maxOutputLength: 512 * 1024 });
    const boundary = bytes.indexOf(0);
    const payload = bytes.subarray(boundary + 1);
    if (boundary < 1 || bytes.toString("ascii", 0, boundary) !== type + " " + payload.length ||
        createHash(sha.length === 40 ? "sha1" : "sha256").update(bytes).digest("hex") !== sha) {
      throw new Error("Controlled Git object integrity check failed.");
    }
    return payload;
  }

  if (!existsSync(target)) mkdirSync(target, { mode: 0o700 });
  requireDirectory(target);
  function publish(name: string, value: unknown) {
    const path = join(target, name);
    if (name !== "head" && existsSync(path)) return;
    const temporary = join(target, randomUUID());
    writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  }

  const tree = /^tree ([a-f0-9]+)\n/u.exec(object(head, "commit").toString("ascii", 0, 80))?.[1];
  if (!tree || tree.length !== head.length) throw new Error("Missing test commit tree.");
  const entries: { path: string; mode: string; type: "blob"; sha: string; size?: number }[] = [];
  let remaining = 500;
  let total = 0;
  function visit(id: string, prefix: string, depth: number) {
    if (depth > 32) throw new Error("Verification tree too deep.");
    const bytes = object(id, "tree");
    for (let i = 0; i < bytes.length;) {
      const space = bytes.indexOf(32, i);
      const end = bytes.indexOf(0, space + 1);
      const next = end + 1 + head.length / 2;
      if (--remaining < 0 || space <= i || end <= space + 1 || next > bytes.length) throw new Error("Invalid test tree.");
      const mode = bytes.toString("ascii", i, space);
      const path = prefix + decoder.decode(bytes.subarray(space + 1, end));
      const sha = bytes.toString("hex", end + 1, next);
      i = next;
      if (mode === "40000") {
        visit(sha, path + "/", depth + 1);
        continue;
      }
      if (mode !== "100644" && mode !== "100755") throw new Error("Expected regular verification files.");
      const entry = { path, mode, type: "blob" as const, sha };
      // Implementation files contribute Git identities only, just as in the actual adapter.
      if (!["AGENTS.md", "README.md", "SPEC.md"].includes(path) &&
          !/^nutshell-vault\/.+\.md$/iu.test(path) && !/^\.nutshell\/(?:config|(?:changes|entities)\/[\w.-]+)\.json$/u.test(path)) {
        entries.push(entry);
        continue;
      }
      const body = object(sha, "blob");
      total += body.length;
      if (body.length > 256 * 1024 || total > 8 * 1024 * 1024 || /nsa_[A-Za-z0-9_-]{43}|-----BEGIN .*PRIVATE KEY-----/u.test(decoder.decode(body))) {
        throw new Error("Unexpected verification blob.");
      }
      publish("blobs-" + sha, { sha, size: body.length, encoding: "base64", content: body.toString("base64") });
      entries.push({ ...entry, size: body.length });
    }
  }
  visit(tree, "", 0);
  publish("trees-" + tree, { sha: tree, truncated: false, tree: entries });
  publish("commits-" + head, { sha: head, tree: { sha: tree } });
  // Last step only. Older immutable objects stay available for in-flight reads.
  publish("head", { ref: "refs/heads/main", object: { type: "commit", sha: head } });
  return head;
}

export function controlledTreeResponse(directory: string, route: string): Response | undefined {
  const target = store(directory);
  if (!existsSync(target) || !existsSync(join(requireDirectory(target), "head"))) return;
  const match = /^\/git\/(commits|trees|blobs)\/([a-f0-9]{40}|[a-f0-9]{64})$/u.exec(route);
  const name = route === "/git/ref/heads/main" ? "head" : match ? match[1] + "-" + match[2] : null;
  if (!name) return;
  const path = join(target, name);
  if (!existsSync(path)) return Response.json({ message: "Not Found" }, { status: 404 });
  return Response.json(JSON.parse(decoder.decode(read(path, 512 * 1024))));
}
