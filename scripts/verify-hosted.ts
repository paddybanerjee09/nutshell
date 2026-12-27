import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { get } from "node:http";
import { createServer } from "node:net";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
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
const run = (args: string[], env: NodeJS.ProcessEnv, cwd?: string) => {
  const result = spawnSync(process.execPath, args, { cwd, env: { ...base, ...env }, stdio: "inherit", windowsHide: true });
  assert.equal(result.status, 0, "Isolated check failed");
};
function stagedRelease() {
  const root = readFileSync(".local/hosted-build-path", "utf8").trim();
  assert.ok(root.startsWith(resolve(".local/kit-")) && resolve(root) === root);
  return root;
}
async function smoke(env: NodeJS.ProcessEnv, root: string) {
  const environment = { ...base, ...env, STATE_DIRECTORY: dir, NEXT_TELEMETRY_DISABLED: "1" };
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  probe.close();
  await once(probe, "close");
  const check = (path: string, host = "nutshelldev.com") => new Promise<number>((resolve, reject) => {
    const req = get({ hostname: "127.0.0.1", port, path, headers: { Host: host },
      signal: AbortSignal.timeout(5000) }, response => {
      response.resume();
      resolve(response.statusCode!);
    });
    req.on("error", reject);
  });
  const web = fork("node_modules/next/dist/bin/next", ["start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: environment, cwd: join(root, "apps/web"), stdio: "ignore",
  });
  const exited = once(web, "exit");
  try {
    for (let i = 0; i < 90; i++) {
      assert.equal(web.exitCode, null, "Next start failed or port occupied.");
      if (await check("/api/health").catch(() => 0) === 200) break;
      await delay(500);
    }
    assert.equal(await check("/api/health"), 200);
    assert.equal(await check("/"), 200);
    assert.equal(await check("/login"), 200);
    assert.ok([302, 303, 307, 308].includes(await check("/app")));
    assert.equal(await check("/api/auth/get-session", "untrusted.example"), 421);
    for (let attempt = 0; attempt < 2; attempt++) {
      const worker = fork("apps/worker/src/main.ts", { cwd: root, env: environment, stdio: "ignore" });
      const stopped = once(worker, "exit");
      try {
        const file = join(dir, "worker.ready");
        for (let i = 0; i < 90; i++) {
          assert.equal(worker.exitCode, null, "Worker stopped.");
          if (existsSync(file) && readFileSync(file, "utf8") === String(worker.pid)) break;
          await delay(500);
        }
        assert.equal(readFileSync(file, "utf8"), String(worker.pid));
        worker.send({ type: "shutdown" });
        const result = await Promise.race([stopped, delay(20000, [], { ref: false })]);
        assert.equal(result[0], 0);
      } finally { if (worker.exitCode === null) worker.kill(); }
    }
    console.log("Extracted Next app and two worker starts passed on loopback.");
  } finally {
    if (web.exitCode === null) web.kill();
    await exited;
  }
}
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
  const staged = process.argv[2] === "--smoke" ? stagedRelease() : undefined;
  run(["scripts/live-migrate.ts"], env, staged);
  run(["scripts/live-migrate.ts"], env, staged);
  const sql = (name: string, query: string) => tool("psql", [...client, "-XAt", "-v", "ON_ERROR_STOP=1", "-d", name, "-c", query], db.password);
  assert.equal(await sql(target, "select count(*) from auth_user"), "0");
  assert.equal(await sql(target, readFileSync("deploy/metrics.sql", "utf8")), "0|0|0|0|0");
  await sql(target, "create table recovery_probe as select decode('00ff42','hex') as image");
  const archive = join(dir, "isolated.dump");
  await tool("pg_dump", [...client, "-Fc", "-f", archive, target], db.password);
  await createdb(restore);
  await tool("pg_restore", [...client, "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges", "-d", restore, archive], db.password);
  const summary = "select encode(image,'hex'), (select count(*) from drizzle.__drizzle_migrations) from recovery_probe";
  assert.equal(await sql(restore, summary), await sql(target, summary));
  assert.equal(await sql(restore, "select encode(image,'hex') from recovery_probe"), "00ff42");
  console.log("Repeated live migration and isolated binary restore passed.");
  if (staged) {
    await smoke(env, staged);
    process.argv.splice(2, 1);
  }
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
