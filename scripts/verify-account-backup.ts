import { randomBytes } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { runAccountPostgresTool } from "./account-postgres.ts";

const source = "nutshell_account_review";
const port = "55441";
const client = ["-w", "-h", "127.0.0.1", "-p", port, "-U", "nutshell_review"];

export async function verifyAccountBackup(directory: string): Promise<void> {
  const local = resolve(".local");
  const data = join(directory, "pgdata");
  const secret = join(directory, "postgres-password");
  if (dirname(directory) !== local || !/^verify-[\w-]+$/u.test(basename(directory)) ||
      ![local, directory, data].every(path => lstatSync(path).isDirectory()) || !lstatSync(secret).isFile()) {
    throw new Error("Backup verification requires a dedicated verification directory.");
  }
  const instance = /\bcluster_name=(nutshell_[a-f0-9]{32})\b/u.exec(readFileSync(join(data, "postmaster.opts"), "utf8"))?.[1];
  const runningPort = readFileSync(join(data, "postmaster.pid"), "utf8").split(/\r?\n/u)[3];
  const password = readFileSync(secret, "utf8").trim();
  if (!instance || runningPort !== port || !/^[A-Za-z0-9_-]{43}$/u.test(password)) {
    throw new Error("The account verification cluster is unavailable.");
  }

  // Return only a boolean. The account identity and session data must stay in the private cluster.
  async function check(database: string) {
    const query = `SELECT current_setting('cluster_name') = '${instance}'
      AND inet_server_addr() = '127.0.0.1'::inet AND inet_server_port() = 55441
      AND count(*) = 1 AND bool_and(email_verified AND email <> '')
      AND NOT EXISTS (SELECT FROM public.auth_account)
      AND NOT EXISTS (SELECT FROM public.auth_session)
      AND NOT EXISTS (SELECT FROM public.repository)
      AND NOT EXISTS (SELECT FROM public.repository_membership)
      FROM public.auth_user`;
    const result = await runAccountPostgresTool("psql", [...client, "-XAt", "-d", database, "-c", query], password);
    if (result !== "t") throw new Error("Unexpected account verification database state.");
  }

  await check(source);
  const archive = join(mkdtempSync(join(directory, "backup-")), "account.dump");
  const restored = "nutshell_verify_restore_" + randomBytes(12).toString("hex");
  await runAccountPostgresTool("pg_dump", [...client, "-Fc", "-f", archive, "-d", source], password);
  await runAccountPostgresTool("createdb", [...client, "-T", "template0", restored], password);
  await runAccountPostgresTool("pg_restore", [...client, "--single-transaction", "--exit-on-error", "--no-owner",
    "--no-privileges", "-d", restored, archive], password);
  await check(restored);
}
