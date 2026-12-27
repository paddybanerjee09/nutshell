import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureLocalDatabase } from "@nutshell/server/provision";
import { migrateAndSeed } from "@nutshell/server/setup";
import { runAccountPostgresTool as tool, startAccountPostgres } from "./account-postgres.ts";

// Reuse the review harness's guarded, never-reused loopback cluster. No owner .env or provider keys.
mkdirSync(".local", { recursive: true });
const dir = mkdtempSync(resolve(".local/verify-"));
const cluster = await startAccountPostgres(dir, 55441);
const db = new URL(cluster.url);
const client = ["-w", "-h", db.hostname, "-p", db.port, "-U", db.username];
const secret = () => randomBytes(32).toString("hex");
const base = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:PATH|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|LD_LIBRARY_PATH)$/iu.test(key)));
const run = (args: string[], env: NodeJS.ProcessEnv) => {
  const result = spawnSync(process.execPath, args, { env: { ...base, ...env }, stdio: "inherit", windowsHide: true });
  assert.equal(result.status, 0, "Isolated check failed");
};
try {
  const target = "hosted_rehearsal";
  const restore = "hosted_restore";
  const createdb = (name: string) => tool("createdb", [...client, "-T", "template0", name], db.password);
  await createdb(target);
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const env = {
    NUTSHELL_MODE: "live", NUTSHELL_DEPLOYMENT: "hosted", NUTSHELL_ORIGIN: "https://nutshelldev.com",
    DATABASE_URL: new URL("/" + target, db).href, BETTER_AUTH_SECRET: secret(), NODE_ENV: "production",
    GITHUB_APP_ID: "123", GITHUB_APP_CLIENT_ID: "testclient", GITHUB_APP_CLIENT_SECRET: secret(),
    GITHUB_APP_PRIVATE_KEY: key.export({ format: "pem", type: "pkcs8" }).toString(), GITHUB_APP_WEBHOOK_SECRET: secret(),
    NUTSHELL_HOSTED_MAIL: "1", SMTP_HOST: "smtp.resend.com", SMTP_PORT: "465", SMTP_USER: "resend",
    SMTP_PASSWORD: secret(), SMTP_FROM: "notifications@mail.nutshelldev.com",
  };
  run(["scripts/live-migrate.ts"], env);
  run(["scripts/live-migrate.ts"], env);
  const sql = (name: string, query: string) => tool("psql", [...client, "-XAt", "-v", "ON_ERROR_STOP=1", "-d", name, "-c", query], db.password);
  assert.equal(await sql(target, "select count(*) from auth_user"), "0");
  await sql(target, "create table recovery_probe as select decode('00ff42','hex') as image");
  const archive = join(dir, "isolated.dump");
  await tool("pg_dump", [...client, "-Fc", "-f", archive, target], db.password);
  await createdb(restore);
  await tool("pg_restore", [...client, "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges", "-d", restore, archive], db.password);
  const summary = "select encode(image,'hex'), (select count(*) from drizzle.__drizzle_migrations) from recovery_probe";
  assert.equal(await sql(restore, summary), await sql(target, summary));
  assert.equal(await sql(restore, "select encode(image,'hex') from recovery_probe"), "00ff42");
  console.log("Repeated live migration and isolated binary restore passed.");
  const test = new URL("/nutshell_alpha_test", db).href;
  await ensureLocalDatabase(test);
  await migrateAndSeed(test);
  const vitest = fileURLToPath(new URL("vitest.mjs", import.meta.resolve("vitest/package.json")));
  run([vitest, "run", "--no-file-parallelism", "--pool=threads", "--testTimeout=60000", "--hookTimeout=60000", ...process.argv.slice(2)], {
    NUTSHELL_VERIFY: "1", NUTSHELL_MODE: "local-alpha", NUTSHELL_DEPLOYMENT: "local", NUTSHELL_ORIGIN: "http://127.0.0.1:3001",
    DATABASE_URL: new URL("/nutshell_alpha", db).href, TEST_DATABASE_URL: test, BETTER_AUTH_SECRET: secret(), NUTSHELL_WEBHOOK_SECRET: secret(),
  });
} finally {
  await cluster.stop();
}
