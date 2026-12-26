import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const role = "nutshell_review";
const host = "127.0.0.1";
const portable = resolve(".local/postgres-18.7/pgsql/bin");

export { run as runAccountPostgresTool };
async function run(tool: "initdb" | "pg_ctl" | "createdb" | "psql" | "pg_dump" | "pg_restore", args: string[], password?: string) {
  const binary = process.platform === "win32" ? tool + ".exe" : tool;
  const bundled = join(portable, binary);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:PATH|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|LD_LIBRARY_PATH)$/iu.test(key)));
  if (password) {
    env.PGPASSWORD = password;
    env.PGCONNECT_TIMEOUT = "5";
    env.PGREQUIREAUTH = "scram-sha-256";
  }
  try {
    const program = existsSync(bundled) ? bundled : binary;
    // The Windows postmaster can inherit pg_ctl's pipes and hold them open long
    // after the control command exits. Startup already logs to the private file.
    if (tool === "pg_ctl") {
      const child = spawn(program, args, { env, windowsHide: true, timeout: 90_000, stdio: "ignore" });
      if ((await once(child, "exit"))[0] !== 0) throw new Error();
      return "";
    }
    const { stdout } = await execute(program, args, {
      env, windowsHide: true, timeout: 90_000, encoding: "utf8",
    });
    return stdout.trim();
  } catch {
    // Child diagnostics can include connection details. Only disclose the failed operation.
    throw new Error("Account review " + tool + " failed. Check PostgreSQL tools, the dedicated directory and loopback port.");
  }
}

export async function startAccountPostgres(directory: string, port: 55440 | 55441 | 55442): Promise<{
  url: string; stop: () => Promise<void>;
}> {
  const name = basename(directory);
  const database = port === 55442 ? "nutshell_provider_review" : "nutshell_account_review";
  if (dirname(directory) !== resolve(".local") || !lstatSync(directory).isDirectory() ||
      !(port === 55440 && name === "account-review" || port === 55441 && /^verify-[\w-]+$/u.test(name) ||
        port === 55442 && name === "provider-review")) {
    throw new Error("Use a dedicated account review directory and its matching port.");
  }
  const data = join(directory, "pgdata");
  const secret = join(directory, "postgres-password");
  if (existsSync(data) && (!lstatSync(data).isDirectory() || !existsSync(join(data, "PG_VERSION")) || !existsSync(secret))) {
    throw new Error("The account review cluster is incomplete. Restore its data and password together.");
  }
  if (!existsSync(secret)) writeFileSync(secret, randomBytes(32).toString("base64url") + "\n", { flag: "wx", mode: 0o600 });
  if (!lstatSync(secret).isFile()) throw new Error("Expected a private account review password file.");
  const password = readFileSync(secret, "utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/u.test(password)) throw new Error("The account review database password file is invalid.");
  if (!existsSync(data)) {
    await run("initdb", ["-D", data, "--no-locale", "--encoding=UTF8", "--auth=scram-sha-256", "-U", role, "--pwfile=" + secret]);
  }

  const pid = join(data, "postmaster.pid");
  if (existsSync(pid)) throw new Error("Check the existing account review database process before starting another.");
  const instance = "nutshell_" + randomBytes(16).toString("hex");
  const control = ["-D", data, "-w", "-t", "60"];
  const settings = [
    "-h " + host, "-p " + port, "-c cluster_name=" + instance, "-c unix_socket_directories=",
    "-c password_encryption=scram-sha-256", "-c log_error_verbosity=terse", "-c log_min_error_statement=panic",
  ];
  const client = ["-w", "-h", host, "-p", String(port), "-U", role];
  // A stop callback can outlive this server. Never stop a replacement using the same path or port.
  async function stopOwned() {
    if (!existsSync(pid)) return;
    const opts = join(data, "postmaster.opts");
    if (!existsSync(opts) || !readFileSync(opts, "utf8").includes("cluster_name=" + instance)) return;
    await run("pg_ctl", [...control, "-m", "fast", "stop"]);
  }
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= stopOwned();
  try {
    await run("pg_ctl", [...control, "-l", join(directory, "postgres.log"), "-o", settings.join(" "), "start"]);
    const query = "SELECT EXISTS (SELECT FROM pg_database WHERE datname = '" + database +
      "') WHERE current_setting('cluster_name') = '" + instance + "'";
    const present = await run("psql", [...client, "-XAt", "-d", "postgres", "-c", query], password);
    if (present !== "t" && present !== "f") throw new Error("The database does not match this review session.");
    if (present === "f") await run("createdb", [...client, database], password);
    return { url: `postgresql://${role}:${password}@${host}:${port}/${database}`, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
