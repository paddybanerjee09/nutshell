import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import { pathToFileURL } from "node:url";
import { loadConfig } from "@nutshell/server/config";
import { migrateLiveDatabase } from "@nutshell/server/setup";
import { startAccountPostgres } from "./account-postgres.ts";
import { reviewHealth, startReviewHealth } from "./review-health.ts";
import { checkedProviders, providerDirectory } from "./provider-settings.ts";
import { setupHandler, setupOrigin, type VerifiedProviders } from "./provider-setup.ts";

const local = resolve(".local");
const lock = join(local, "account-review.lock");
function stopPath(id: string) {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(id)) throw new Error();
  return join(local, "account-review-" + id + ".stop");
}
const visualTest = process.argv[2] === "verify-visual";
const workTest = process.argv[2] === "verify-work";
const linkedTest = process.argv[2] === "verify-linked" || visualTest || workTest;
const verifier = process.argv[2] === "verify" || linkedTest;
const randomKey = () => randomBytes(32).toString("base64url");
const options = { mode: 0o600, flag: "wx" };
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(PATH|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|LD_LIBRARY_PATH|LANG)$/iu.test(name)));
let phase = "private launcher configuration";

function read(path: string) {
  if (!lstatSync(path).isFile()) throw new Error();
  return readFileSync(path, "utf8").trim();
}

function secret(directory: string, name: string) {
  const path = join(directory, name);
  if (!existsSync(path)) writeFileSync(path, randomKey(), options);
  const value = read(path);
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) throw new Error();
  return value;
}

function linkedSettings(directory: string) {
  if (linkedTest) {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return { NUTSHELL_LINKED_REVIEW: "1", GITHUB_APP_CLIENT_ID: "Iv1.controlled", GITHUB_APP_ID: "7111",
      GITHUB_APP_CLIENT_SECRET: randomKey(), GITHUB_APP_WEBHOOK_SECRET: randomKey(),
      GITHUB_APP_PRIVATE_KEY: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  }
  if (process.argv[2] !== "--github") return {};
  const settings = parseEnv(read(join(directory, "github.env")));
  const keys = ["GITHUB_APP_ID", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY",
    "GITHUB_APP_WEBHOOK_SECRET"];
  if (Object.keys(settings).some(key => !keys.includes(key))) throw new Error();
  return { ...settings, NUTSHELL_LINKED_REVIEW: "1" };
}

function certificate(directory: string) {
  const cert = join(directory, "cert.pem");
  const key = join(directory, "key.pem");
  if (!existsSync(cert) && !existsSync(key)) {
    const bundled = "C:/Program Files/Git/usr/bin/openssl.exe";
    execFileSync(process.platform === "win32" && existsSync(bundled) ? bundled : "openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365", "-subj", "/CN=127.0.0.1",
      "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert,
    ], { stdio: "ignore", windowsHide: true, timeout: 30_000, env: environment });
  }
  if (!lstatSync(key).isFile()) throw new Error();
  const chain = read(cert);
  if (!new X509Certificate(chain).checkPrivateKey(createPrivateKey(read(key)))) throw new Error();
  return chain;
}

function checkBuild(build: boolean) {
  const cwd = resolve("apps/web");
  if (build) {
    execFileSync(process.execPath, ["--max-old-space-size=896", "--max-semi-space-size=8",
      "node_modules/next/dist/bin/next", "build", "--webpack"], {
      cwd, env: { ...environment, NEXT_TELEMETRY_DISABLED: "1", RAYON_NUM_THREADS: "2", NUTSHELL_MODE: "live" },
      stdio: "inherit", windowsHide: true,
    });
  }
  const files = JSON.parse(read(join(cwd, ".next/required-server-files.json")));
  if (files.config?.env?.NUTSHELL_WEB_TARGET !== "live") throw new Error();
}

async function run(providers?: VerifiedProviders, ready?: () => void) {
  const id = randomKey();
  const shutdown = new AbortController();
  const stopFile = stopPath(id);
  const children = new Map<ChildProcess, Promise<number | null>>();
  const retiring = new WeakSet<ChildProcess>();
  let monitor: ReturnType<typeof startReviewHealth> | undefined;
  const syncScript = "apps/worker/src/main.ts";
  const stop = () => shutdown.abort();
  let db: Awaited<ReturnType<typeof startAccountPostgres>> | undefined;
  let failed = false;

  async function launch(script: string, args: string[], env: NodeJS.ProcessEnv) {
    shutdown.signal.throwIfAborted();
    const execArgv = linkedTest && (script === "apps/web/src/serve.ts" || script === "apps/worker/src/main.ts")
      ? ["--import", pathToFileURL(resolve("scripts/controlled-identity-provider.ts")).href] : [];
    const child = fork(script, args, { env, execArgv, stdio: ["ignore", "inherit", "inherit", "ipc"] });
    children.set(child, new Promise(resolve => child.once("close", resolve)));
    if (script === syncScript) monitor?.attach(child);
    child.on("error", () => {
      if (!shutdown.signal.aborted && !retiring.has(child)) {
        failed = true;
        stop();
      }
    });
    child.once("exit", () => {
      if (!shutdown.signal.aborted && !retiring.has(child)) {
        failed = true;
        stop();
      }
    });
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(90_000)]);
    const [ready] = await once(child, "message", { signal });
    if (ready !== "ready" && ready?.type !== "ready") throw new Error();
    return child;
  }

  async function retire(child: ChildProcess) {
    const closed = children.get(child);
    if (!closed) throw new Error();
    retiring.add(child);
    const deadline = setTimeout(() => child.kill("SIGKILL"), 12_000);
    try {
      if (child.connected) child.send(child.spawnargs.includes(syncScript) ? { type: "shutdown" } : "stop", () => {});
      if (await closed !== 0) throw new Error();
    } finally {
      clearTimeout(deadline);
      children.delete(child);
    }
  }

  mkdirSync(local, { recursive: true, mode: 0o700 });
  if (!lstatSync(local).isDirectory()) throw new Error();
  phase = "exclusive startup (stop any other review first)";
  writeFileSync(lock, id, options);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const watch = setInterval(() => {
    try {
      if (existsSync(stopFile) && read(stopFile) === id) stop();
    } catch { stop(); }
  }, 500);
  try {
    phase = "optimized real-account build";
    checkBuild(!process.argv.includes("--built"));
    shutdown.signal.throwIfAborted();
    phase = "loopback certificate and private keys";
    const directory = verifier ? mkdtempSync(join(local, "verify-")) : join(local, "account-review");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) throw new Error();
    const cert = certificate(directory);
    const data = providers ? providerDirectory() : directory;
    const viewerKey = providers ? "" : secret(directory, "viewer-key.txt");
    const authSecret = secret(data, "session-secret");
    if (viewerKey === authSecret) throw new Error();
    phase = "private provider selection";
    const github = providers ?? linkedSettings(directory);
    phase = "dedicated PostgreSQL startup";
    console.log("Starting isolated PostgreSQL…");
    db = await startAccountPostgres(data, providers ? 55442 : verifier ? 55441 : 55440);
    const common = {
      ...environment, NODE_ENV: "production", NUTSHELL_REVIEW_DIRECTORY: directory,
      ...providers ? {} : { NUTSHELL_REVIEW_CAPTURE_KEY: randomKey() },
    };
    const web = {
      ...common, ...github,
      ...(!providers && !verifier && { GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET }),
      NEXT_TELEMETRY_DISABLED: "1", NUTSHELL_ACCOUNT_REVIEW: "1", NUTSHELL_MODE: "live",
      NUTSHELL_DEPLOYMENT: "local", NUTSHELL_ORIGIN: "https://127.0.0.1:3443",
      NUTSHELL_REVIEW_CERT: cert, BETTER_AUTH_SECRET: authSecret, DATABASE_URL: db.url,
    };
    phase = "account configuration and migrations";
    const config = loadConfig(web);
    await migrateLiveDatabase(config.databaseUrl);
    if (config.mode !== "live") throw new Error();
    if (!!providers !== !!config.smtp) throw new Error();
    monitor = startReviewHealth(directory, id, Boolean(config.githubApp), !!providers);
    if (!providers) {
      phase = "mail worker on port 3444";
      console.log("Starting the local mail worker and HTTPS server…");
      await launch("apps/worker/src/review.ts", [], common);
    }
    // The worker needs GitHub and mail for sync and notifications. Sign-in belongs to the web process.
    const workerEnv: NodeJS.ProcessEnv = { ...web };
    delete workerEnv.GOOGLE_CLIENT_ID;
    delete workerEnv.GOOGLE_CLIENT_SECRET;
    let sync: ChildProcess | undefined;
    if (config.githubApp) {
      phase = "connected repository sync worker";
      sync = await launch(syncScript, [], workerEnv);
    }
    phase = "HTTPS server and database health on port 3443";
    await launch("apps/web/src/serve.ts", ["--account-review"], web);
    phase = "private review health checks";
    async function verifyServices() {
      const deadline = Date.now() + 45_000;
      do {
        shutdown.signal.throwIfAborted();
        const status = await reviewHealth(directory);
        if (status.web === "ready" && status.database === "ready" && status.mail === (providers ? "smtp-configured" : "ready") &&
          status.worker === (sync ? "ready" : "disabled")) return;
        await delay(750, undefined, { signal: shutdown.signal });
      } while (Date.now() < deadline);
      throw new Error();
    }
    await verifyServices();
    if (verifier) {
      phase = "isolated browser verification";
      const browsers = join(local, "playwright-preflight/browsers");
      if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers;
      if (linkedTest) {
        const { verifyLinkedBrowser, verifyRevokedInstallation } = await import("./verify-linked-browser.ts");
        if (!config.githubApp) throw new Error();
        const restartSync = async (whileStopped: () => Promise<void>) => {
          if (!sync || !linkedTest || !verifier) throw new Error();
          await retire(sync);
          sync = undefined;
          const stopped = await reviewHealth(directory);
          if (stopped.worker !== "unavailable") throw new Error("Worker health after stop");
          await whileStopped();
          sync = await launch(syncScript, [], workerEnv);
          await verifyServices();
        };
        await verifyLinkedBrowser(viewerKey, visualTest || workTest
          ? { directory, webhookKey: config.githubApp.webhookSecret, workOnly: workTest, restartSync } : undefined);
        if (failed) throw new Error();
        console.log("Passed GitHub linking, fresh proof, workspace invitations, roles and removal with controlled responses.");
        if (visualTest) {
          phase = "isolated visual history backup and restore";
          const { verifyAccountBackup } = await import("./verify-account-backup.ts");
          await verifyAccountBackup(directory, true);
          console.log("Verified restored accepted changes, private image hashes and active membership.");
          phase = "controlled installation and identity revocation";
          await verifyRevokedInstallation(config.githubApp.webhookSecret);
        }
        return;
      }
      const { verifyAccountReview } = await import("./verify-account-review.ts");
      await verifyAccountReview(viewerKey);
      console.log("Passed desktop signup, protected mail, returning mobile sign-in, fixture denial, sign-out and password recovery.");
      phase = "isolated PostgreSQL backup and restore";
      const { verifyAccountBackup } = await import("./verify-account-backup.ts");
      await verifyAccountBackup(directory);
      console.log("Restored the account backup to a new database and checked account and repository counts.");
    } else {
      phase = "review service operation";
      ready?.();
      console.log(providers ? "Open https://127.0.0.1:3443 for GitHub and external mail. Local capture is off."
        : "Open https://127.0.0.1:3443 and https://127.0.0.1:3444 in separate browser profiles.");
      console.log("Local certificate SHA-256 fingerprint", new X509Certificate(cert).fingerprint256);
      console.log("Run pnpm review:stop to stop.");
      if (!shutdown.signal.aborted) await once(shutdown.signal, "abort");
    }
    if (failed) throw new Error();
  } finally {
    stop();
    clearInterval(watch);
    try {
      const results = await Promise.allSettled(Array.from(children.keys(), retire));
      if (results.some(r => r.status === "rejected")) {
        console.error("A private review service exited abnormally.");
        process.exitCode = 1;
      }
    } finally {
      try {
        try { monitor?.close(); } finally { await db?.stop(); }
      } finally {
        if (read(lock) === id) unlinkSync(lock);
        if (existsSync(stopFile) && read(stopFile) === id) unlinkSync(stopFile);
      }
    }
  }
}

async function requestStop(expected?: string) {
  phase = "stopping the matching local review";
  if (!existsSync(lock)) return;
  const current = read(lock);
  if (expected && expected !== current) throw new Error();
  const stopFile = stopPath(current);
  if (!existsSync(stopFile)) writeFileSync(stopFile, current, options);
  for (let i = 0; i < 90; i++) {
    if (!existsSync(lock) || read(lock) !== current) return;
    await delay(500);
  }
  throw new Error();
}

async function setup() {
  phase = "private provider setup";
  const data = providerDirectory();
  const directory = join(local, "account-review");
  if (!lstatSync(directory).isDirectory()) throw new Error();
  const cert = certificate(directory);
  const key = readFileSync(join(directory, "key.pem"));
  const setupKey = secret(data, "setup-key.txt");
  const server = createServer({ cert, key, requestTimeout: 15_000, headersTimeout: 10_000 },
    setupHandler(setupKey, async (settings, ready) => {
      if (existsSync(lock)) {
        const id = read(lock);
        const current = await reviewHealth();
        // Never interrupt a running verification, linked app or unknown process.
        if (current.worker !== "disabled" || current.web !== "ready" || current.mail !== "ready") throw new Error();
        await requestStop(id);
      }
      await run(settings, () => {
        ready();
        setTimeout(() => server.close(), 120_000).unref();
      });
      server.close();
    }));
  server.listen(3445, "127.0.0.1");
  await once(server, "listening");
  console.log("Private sign-in and email setup at " + setupOrigin + "/");
  console.log("Unlock locally with .local/provider-review/setup-key.txt. Never share this key.");
  await once(server, "close");
}

try {
  if (process.argv.length === 3 && process.argv[2] === "setup") await setup();
  else if (process.argv.length === 3 && process.argv[2] === "--providers") {
    phase = "GitHub and SMTP connection verification";
    await run(await checkedProviders());
  }
  else if (process.argv[2] === "stop") await requestStop();
  else if (["", "--built", "--github", "verify", "verify --built", "verify-linked", "verify-linked --built",
    "verify-work", "verify-work --built", "verify-visual", "verify-visual --built"].includes(process.argv.slice(2).join(" "))) await run();
  else throw new Error();
  console.log(process.argv[2] === "setup" ? "Private setup closed." : "Nutshell account review stopped.");
} catch (error) {
  const detail = error instanceof Error &&
    /^(?:Account review|Controlled revocation review) failed during [A-Za-z -]+\.$/u.test(error.message) ? error.message : "";
  console.error("Nutshell could not complete " + phase + ".", detail);
  process.exitCode = 1;
}
