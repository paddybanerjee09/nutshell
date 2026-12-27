import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { basename, join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";

const root = "/opt/nutshell";
const releases = root + "/releases";
const kit = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/u, "");
const sha = basename(kit);
const candidate = releases + "/" + sha;
const units = ["nutshell-web", "nutshell-worker"];
const read = path => readFileSync(path, "utf8").trim();
function requireState(value, message) { if (!value) throw new Error(message); }

function run(command, args, capture = false) {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: capture ? ["ignore", "pipe", "ignore"] : "inherit" })?.trim();
  } catch { throw new Error(command + " failed. Inspect the last reported stage privately."); }
}
const host = (...args) => run("bash", [kit + "/deploy/host/manage.sh", ...args]);
const backup = action => run("bash", [kit + "/deploy/recovery.sh", action]);
const service = (...args) => run("systemctl", args);
const sql = statement => run("runuser", ["-u", "postgres", "--", "psql", "-XwqAt", "-h", "/var/run/postgresql",
  "-p", "5432", "-d", "nutshell_live", "-v", "ON_ERROR_STOP=1", "-c", statement], true);
const fingerprint = file => createHash("sha256").update(readFileSync(file)).digest("hex");

export function schemaFor(path) {
  const dir = join(path, "packages/server/migrations");
  const rows = JSON.parse(read(join(dir, "meta/_journal.json"))).entries;
  return rows.map(({ idx, tag, when }, i) => {
    requireState(idx === i && /^\d+_\w+$/u.test(tag) && Number.isSafeInteger(when) &&
      (i === 0 || when > rows[i-1].when), "Invalid migration journal.");
    return when + ":" + fingerprint(join(dir, tag + ".sql"));
  });
}
function installed() {
  if (sql("select to_regclass('drizzle.__drizzle_migrations') is null") === "t") {
    requireState(sql("select count(*) from pg_tables where schemaname='public'") === "0", "Unrecognized schema.");
    return [];
  }
  return sql("select created_at || ':' || hash from drizzle.__drizzle_migrations order by id").split("\n").filter(Boolean);
}
export function compatible(actual, expected, allowPending = false) {
  return (allowPending || actual.length === expected.length) && actual.every((value, i) => value === expected[i]);
}
function current(link = "current") {
  const path = root + "/" + link;
  if (!existsSync(path)) return null;
  const result = realpathSync(path);
  requireState(/^\/opt\/nutshell\/releases\/[a-f0-9]{40}$/u.test(result) &&
    read(result + "/revision") === basename(result), "Invalid release pointer.");
  return result;
}
function point(name, path) {
  const temp = root + "/." + name + "-" + process.pid;
  symlinkSync(path, temp);
  renameSync(temp, root + "/" + name);
}
function stage() {
  if (!existsSync(candidate)) {
    mkdirSync(releases, { recursive: true, mode: 0o755 });
    run("chmod", ["755", releases]);
    const path = mkdtempSync(releases + "/.build-");
    run("chown", ["nutshell-build:nutshell-build", path]);
    run("systemd-run", ["--quiet", "--wait", "--collect", "--pipe", "--uid=nutshell-build",
      "--working-directory=" + path, "-p", "PrivateTmp=yes", "-p", "NoNewPrivileges=yes",
      "-p", "ProtectSystem=strict", "-p", "ProtectHome=yes", "-p", "MemoryMax=7G",
      "-p", "ReadWritePaths=" + path + " /var/lib/nutshell-build", "-p", "RuntimeMaxSec=2400",
      "/bin/bash", kit + "/deploy/build.sh", kit + "/release.tar"]);
    // No unprivileged process remains in the transient cgroup. Seal before activation.
    run("chown", ["-Rh", "root:root", path]);
    run("chmod", ["-R", "a+rX,go-w", path]);
    writeFileSync(path + "/revision", sha + "\n", { flag: "wx" });
    renameSync(path, candidate);
  }
  requireState(read(candidate + "/revision") === sha && existsSync(candidate + "/apps/web/.next/BUILD_ID"), "Incomplete build.");
  host("check", candidate);
}
function ready() {
  for (const unit of units) service("is-active", "--quiet", unit);
  const pid = run("systemctl", ["show", "-p", "MainPID", "--value", "nutshell-worker"], true);
  const file = "/var/lib/nutshell/worker.ready";
  requireState(pid !== "0" && existsSync(file) && read(file) === pid && Date.now() - statSync(file).mtimeMs < 20000,
    "Worker has no current queue progress.");
  requireState(run("curl", ["--noproxy", "*", "-fsS", "--max-time", "6", "-H", "Host: nutshelldev.com",
    "http://127.0.0.1:3000/api/health"], true) === '{"ok":true}', "Database or web unavailable.");
}
async function waitFor(probe) {
  for (let i = 0; i < 100; i++) {
    try { probe(); return; } catch (error) { if (i === 99) throw error; }
    await sleep(1500);
  }
}
function tls(mode) {
  const local = mode === "private";
  const port = local ? "8443" : "443";
  const args = ["--noproxy", "*", "-sS", "--max-time", "8", "--output", "/dev/null"];
  if (local) args.push("--cacert", "/var/lib/nutshell-edge/caddy/pki/authorities/local/root.crt");
  const request = (domain, path) => run("curl", [...args, "--resolve", domain + ":" + port + ":127.0.0.1",
    "-w", "%{http_code} %{redirect_url}", "https://" + domain + ":" + port + path], true);
  for (const path of ["/", "/login"]) requireState(request("nutshelldev.com", path) === "200", "HTTPS page unavailable.");
  requireState(request("nutshelldev.com", "/api/health") === "404", "Private endpoint exposed.");
  requireState(request("www.nutshelldev.com", "/app?probe=1") === "308 https://nutshelldev.com/app?probe=1", "Unexpected redirect.");
}
async function edge(mode, ...args) {
  try {
    host(mode, ...args);
    await waitFor(() => tls(mode));
  } catch (error) { host("maintenance"); throw error; }
}
async function activate(path) {
  point("current", path);
  service("enable", ...units);
  service("restart", ...units);
  await waitFor(ready);
  await edge("private");
}

// Compare the database itself even after a failed migration. A command can fail after commit.
export async function transition(op) {
  const expected = op.schema(op.target);
  const before = op.installed();
  requireState(compatible(before, expected, !op.rollback), "Unknown, newer or incompatible schema. Repair forward.");
  if (op.old === op.target && compatible(before, expected)) return op.verify();
  op.stop();
  try {
    op.backup();
    if (!compatible(before, expected)) op.migrate();
    requireState(compatible(op.installed(), expected), "Migration incomplete.");
    if (op.old && op.old !== op.target) op.previous(op.old);
    await op.activate(op.target);
  } catch (error) {
    op.stop();
    if (op.old && compatible(op.installed(), op.schema(op.old))) {
      await op.activate(op.old);
      throw new Error("Release failed. Compatible previous code restored privately. " + error.message, { cause: error });
    }
    throw new Error("Maintenance required. Do not restore automatically. Repair forward. " + error.message, { cause: error });
  }
}
function stop() { host("maintenance"); service("disable", "--now", ...units); }
export async function changeEnrollment(value, op) {
  requireState(["closed", "invited", "public"].includes(value), "Invalid enrollment policy.");
  requireState(op.old && op.old === op.target, "Operate from the kit for the active revision.");
  // A failed deployment can leave the old pointer in place after committing a migration.
  requireState(compatible(op.installed(), op.schema(op.old)), "Schema mismatch. Repair forward.");
  op.stop();
  op.host("enrollment", value);
  op.host("check", op.old);
  await op.activate(op.old);
}
function monitoring() {
  const metrics = sql(read(kit + "/deploy/metrics.sql"));
  process.stdout.write("queue delay seconds | failed jobs | 24h mail | 31d mail | recent failed mail\n" + metrics + "\n");
  const [seconds, failed, day, month, errors] = metrics.split("|").map(Number);
  const disk = Number(run("df", ["--output=pcent", "/var/lib/postgresql"], true).split("\n").pop().replace("%", ""));
  process.stdout.write("Disk " + disk + "%\n");
  requireState(disk < 80 && seconds < 300 && failed === 0 && day < 80 && month < 2400 && errors === 0,
    "Disk, queue or provider warning. Check private metrics.");
}
async function main([action, value]) {
  const old = current();
  if (action === "deploy" || action === "rollback") {
    const rollback = action === "rollback";
    const target = rollback ? current("previous") : candidate;
    requireState(target, "No previous release.");
    if (!rollback) stage();
    host("check", target);
    await transition({ target, rollback, old, schema: schemaFor, installed, stop, backup: () => backup("snapshot"),
      migrate: () => host("migrate", target), activate, previous: path => point("previous", path),
      verify: async () => { stop(); await activate(target); } });
    process.stdout.write("Private release healthy. No public listener.\n");
    return;
  }
  requireState(old, "Deploy privately first.");
  if (action === "enrollment") {
    return changeEnrollment(value, { old, target: candidate, installed, schema: schemaFor, stop, host, activate });
  }
  host("check", old);
  requireState(compatible(installed(), schemaFor(old)), "Schema mismatch.");
  ready();
  const mode = read("/etc/nutshell-edge/mode");
  if (action === "check") return;
  if (action === "status") {
    process.stdout.write("Revision " + basename(old) + ", web, database and both worker queues ready. Edge " + mode + "\n");
    requireState(["private","restricted","public"].includes(mode), "Maintenance active.");
    tls(mode);
    monitoring();
    backup("age");
    return;
  }
  requireState(old === candidate, "Operate from the kit for the active revision.");
  if (action === "private") return edge("private");
  if (action === "restricted" && isIP(value) && !value.includes("%")) {
    await edge("restricted", value);
    writeFileSync("/etc/nutshell/restricted", sha + "\n");
    return;
  }
  requireState(action === "launch" && mode === "restricted" && read("/etc/nutshell/restricted") === sha,
    "Launch requires restricted HTTPS verification on this release.");
  tls(mode);
  monitoring();
  backup("verified");
  await edge("public");
  process.stdout.write("Public HTTPS enabled. Enrollment policy unchanged.\n");
}
if (import.meta.main) {
  try { await main(process.argv.slice(2)); }
  catch (error) { process.stderr.write("Operation failed. " + error.message + "\n"); process.exitCode = 1; }
}
