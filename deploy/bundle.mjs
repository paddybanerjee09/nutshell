import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 8 << 20 }).trim();
const sha = process.argv[2];
if (!/^[a-f0-9]{40}$/u.test(sha) || git("rev-parse", "HEAD") !== sha ||
    git("status", "--porcelain=v1", "--untracked-files=normal")) {
  throw new Error("Supply the approved full HEAD SHA from a clean checkout.");
}
const tracked = git("ls-tree", "-r", "--full-tree", sha).split("\n").map(line => {
  const [entry, path] = line.split("\t");
  if (!/^100(?:644|755) blob /u.test(entry) || !path || path.includes("\\") || path.includes('"')) {
    throw new Error("Unexpected Git tree entry.");
  }
  return path;
});
// Positive selection only. Historical migrations and shared mode guards remain.
// No seed data, test helpers, browser harness, operator checkout or dependency tree.
const selected = tracked.filter(path => /^(?:\.node-version|package\.json|tsconfig\.json|pnpm-(?:workspace|lock)\.yaml|scripts\/live-migrate\.ts|assets\/brand\/nutshell-(?:transparent|logo)\.png|packages\/cli\/package\.json)$/u.test(path)
  || path === "nutshell-vault/design/TOKENS.css"
  || /^(?:apps\/(?:web|worker)|packages\/(?:core|server))\/(?:package\.json|tsconfig\.json|next\.config\.ts|src\/.+\.(?:tsx?|css|png)|migrations\/(?:\d+_\w+\.sql|meta\/_journal\.json))$/u.test(path)
  || /^deploy\/(?:host\/[\w.-]+|[\w-]+\.(?:mjs|sh|ts|service|timer|sql)|nutshell)$/u.test(path))
  .filter(path => !/(?:\.test\.|-test-support\.|\/local-fixtures\.ts$|\/verification-reset\.ts$|\/__fixtures__\/|\/fixtures\/|\/serve\.ts$|\/review\.ts$)/u.test(path));
if (!selected.includes("deploy/nutshell") || !selected.includes("deploy/empty-seed.ts") ||
    selected.some(path => /(?:^|\/)(?:\.env|\.local|node_modules|credentials|.*\.(?:pem|crt|key)$)/iu.test(path))) {
  throw new Error("Unsafe or incomplete hosted bundle.");
}
const directory = "dist/hosted/" + sha;
mkdirSync(directory, { recursive: true });
const archive = directory + "/release.tar";
// Keep pins and Drizzle SQL checksums identical across Windows and Linux operators.
git("-c", "core.autocrlf=false", "-c", "core.eol=lf", "--literal-pathspecs",
  "archive", "--format=tar", "--output=" + archive, sha, "--", ...selected);
const version = execFileSync("tar", ["-xOf", archive, ".node-version"], { encoding: "utf8" });
if (version !== git("show", sha + ":.node-version") + "\n") throw new Error("Unexpected runtime pin encoding.");
const hash = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(directory + "/release.sha256", hash + "  release.tar\n");
writeFileSync(directory + "/manifest.json", JSON.stringify({ sha, sha256: hash, files: selected }, null, 2) + "\n");
process.stdout.write("Prepared " + directory + " SHA256 " + hash + "\n");
