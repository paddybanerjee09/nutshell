import type { ChildProcess } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from "node:fs";
import { get } from "node:https";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { checkServerIdentity } from "node:tls";

type Status = "ready" | "unavailable";
type ReviewHealth = { web: Status; database: Status; mail: Status | "smtp-configured"; worker: Status | "disabled" };
const unavailable: ReviewHealth = { web: "unavailable", database: "unavailable", mail: "unavailable", worker: "unavailable" };

function read(path: string, limit: number) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error();
  return readFileSync(path, "utf8").trim();
}

// The launcher uses one lock for the ordinary directory and isolated verifiers.
// A fresh lock can never inherit another run's disabled or healthy status.
function marker(directory: string, expectedId?: string) {
  const parent = dirname(directory);
  if (!isAbsolute(directory) || basename(parent) !== ".local" || !/^(account-review|verify-[A-Za-z0-9_-]+)$/u.test(basename(directory)) ||
      !lstatSync(parent).isDirectory() || !lstatSync(directory).isDirectory() ||
      relative(realpathSync.native(directory), directory) !== "") throw new Error();
  const id = read(join(parent, "account-review.lock"), 128);
  if (!/^[A-Za-z0-9_-]{43}$/u.test(id) || (expectedId !== undefined && id !== expectedId)) throw new Error();
  return join(directory, ".health-" + createHash("sha256").update(id).digest("hex"));
}

export function startReviewHealth(directory: string, id: string, enabled: boolean, external = false) {
  if (external && !enabled) throw new Error();
  const path = marker(directory, id);
  // Keep one exclusively created file open. Replacing the path must never
  // redirect subsequent writes or cause cleanup to unlink someone else's file.
  const fd = openSync(path, "wx", 0o600);
  const own = fstatSync(fd, { bigint: true });
  let closed = false;
  let detach: (() => void) | undefined;
  function record(state: "D" | "R" | "U") {
    // The external worker never runs a capture listener. Keep its marker distinct.
    const bytes = Buffer.from((external ? (state === "R" ? "E" : "X") : state) + String(Date.now()).padStart(16, "0"));
    if (writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error();
  }
  function close() {
    if (closed) return;
    closed = true;
    detach?.();
    closeSync(fd);
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (current?.isFile() && current.dev === own.dev && current.ino === own.ino) unlinkSync(path);
  }
  try {
    record(enabled ? "U" : "D");
  } catch (error) {
    close();
    throw error;
  }
  function attach(worker: ChildProcess) {
    if (!enabled || closed) throw new Error();
    detach?.();
    record("U");
    const update = (ready: boolean) => {
      try { record(ready ? "R" : "U"); }
      catch { /* A missing heartbeat expires without stopping queue processing. */ }
    };
    function message(data: unknown) {
      if (data && typeof data === "object" && "type" in data && data.type === "review-health") {
        update("ready" in data && data.ready === true);
      }
    }
    function down() {
      detach?.();
      update(false);
    }
    detach = () => {
      worker.off("message", message);
      worker.off("exit", down);
      worker.off("close", down);
      worker.off("disconnect", down);
      detach = undefined;
    };
    worker.on("message", message);
    worker.once("exit", down);
    worker.once("close", down);
    worker.once("disconnect", down);
  }
  return { attach, close };
}

function workerHealth(value: string): ReviewHealth["worker"] {
  try {
    if (!/^[DRUEX]\d{16}$/u.test(value)) return "unavailable";
    if (value[0] === "D") return "disabled";
    const age = Date.now() - Number(value.slice(1));
    if ((value[0] === "R" || value[0] === "E") && age >= 0 && age <= 15_000) return "ready";
  } catch { /* A stopped supervisor has no marker. */ }
  return "unavailable";
}

type Probe = { status: number; type: string; body: string };
function probe(service: "web" | "mail", cert: X509Certificate): Promise<Probe | null> {
  const url = service === "web" ? "https://127.0.0.1:3443/api/health" : "https://127.0.0.1:3444/";
  return new Promise<Probe | null>((resolve) => {
    // Trust this exact leaf, including when the local issuer is absent from
    // Node's default root store. Keep TLS chain, expiry and IP checks enabled.
    const req = get(url, {
      agent: false, ca: cert.toString(), allowPartialTrustChain: true, rejectUnauthorized: true,
      signal: AbortSignal.timeout(5_000),
      checkServerIdentity: (host, peer) => checkServerIdentity(host, peer) ??
        (peer.fingerprint256 === cert.fingerprint256 ? undefined : new Error()),
    }, response => {
      const status = response.statusCode;
      const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (!status || !type || (status !== 200 && status !== 503)) {
        resolve(null);
        response.destroy();
        return;
      }
      const parts: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 16_384) {
          resolve(null);
          response.destroy();
        } else parts.push(chunk);
      });
      response.once("end", () => resolve({ status, type, body: Buffer.concat(parts).toString("utf8") }));
      response.once("error", () => resolve(null));
      response.once("close", () => resolve(null));
    });
    req.once("error", () => resolve(null));
  }).catch(() => null);
}

function webHealth(result: Probe | null): Pick<ReviewHealth, "web" | "database"> {
  if (result?.type === "application/json") {
    try {
      const body = JSON.parse(result.body);
      if (Object.keys(body).length === 1) {
        if (result.status === 200 && body.ok === true) return { web: "ready", database: "ready" };
        if (result.status === 503 && body.ok === false) return { web: "ready", database: "unavailable" };
      }
    } catch { /* Never expose an error page or a server diagnostic. */ }
  }
  return { web: "unavailable", database: "unavailable" };
}

export async function reviewHealth(directory = resolve(".local/account-review")): Promise<ReviewHealth> {
  try {
    const path = marker(directory);
    const cert = new X509Certificate(read(join(directory, "cert.pem"), 32_768));
    const external = /^[EX]\d{16}$/u.test(read(path, 17));
    const [web, mail] = await Promise.all([probe("web", cert), external ? null : probe("mail", cert)]);
    if (marker(directory) !== path) return unavailable;
    const locked = mail?.status === 200 && mail.type === "text/html" &&
      mail.body.includes('<form action="/" method="post"') && mail.body.includes('name="key" type="password"');
    return { ...webHealth(web), mail: external ? "smtp-configured" : locked ? "ready" : "unavailable",
      worker: workerHealth(read(path, 17)) };
  } catch {
    return unavailable;
  }
}

if (import.meta.main) {
  const status = process.argv.length === 2 ? await reviewHealth() : unavailable;
  console.log(JSON.stringify(status));
  if (Object.values(status).includes("unavailable")) process.exitCode = 1;
}
