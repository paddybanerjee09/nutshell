import type { ChildProcess } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import type { RequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rootCertificates, type PeerCertificate } from "node:tls";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reviewProgress } from "../apps/worker/src/main.ts";
import { reviewHealth, startReviewHealth } from "./review-health.ts";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("node:https", async original => ({ ...await original<typeof import("node:https")>(), get }));

const id = "a".repeat(43);
const cert = new X509Certificate(rootCertificates[0]!);
const webUrl = "https://127.0.0.1:3443/api/health";
const mailUrl = "https://127.0.0.1:3444/";
const ready = { web: "ready", database: "ready", mail: "ready", worker: "ready" };
const unavailable = { web: "unavailable", database: "unavailable", mail: "unavailable", worker: "unavailable" };
const form = '<form action="/" method="post" autocomplete="off"><input name="key" type="password"></form>';
let root: string;
let local: string;
let directory: string;
let lock: string;
let monitor: ReturnType<typeof startReviewHealth> | undefined;

type Reply = { status: number; type: string; body: string };
const healthy = { status: 200, type: "application/json", body: '{"ok":true}' };
const viewer = { status: 200, type: "text/html; charset=utf-8", body: form };

function respond(web: Reply = healthy, mail: Reply = viewer) {
  get.mockImplementation((url: string, _: RequestOptions, callback: (res: EventEmitter) => void) => {
    const request = new EventEmitter();
    queueMicrotask(() => {
      const { status, type, body } = url === webUrl ? web : mail;
      const response = new EventEmitter();
      Object.assign(response, {
        statusCode: status, headers: { "content-type": type }, destroy: () => response.emit("close"),
      });
      callback(response);
      response.emit("data", Buffer.from(body));
      response.emit("end");
    });
    return request;
  });
}

function worker() {
  const child = new EventEmitter() as ChildProcess;
  const pulse = (ready = true) => child.emit("message", { type: "review-health", ready });
  return { child, pulse };
}

beforeEach(() => {
  get.mockReset();
  respond();
  root = mkdtempSync(join(realpathSync.native(tmpdir()), "nutshell-health-test-"));
  local = join(root, ".local");
  directory = join(local, "account-review");
  lock = join(local, "account-review.lock");
  mkdirSync(local);
  mkdirSync(directory);
  writeFileSync(lock, id);
  writeFileSync(join(directory, "cert.pem"), cert.toString());
});

afterEach(() => {
  vi.useRealTimers();
  monitor?.close();
  monitor = undefined;
  unlinkSync(join(directory, "cert.pem"));
  unlinkSync(lock);
  rmdirSync(directory);
  rmdirSync(local);
  rmdirSync(root);
});

it("probes only pinned loopback HTTPS and the locked mail viewer, with no credentials or redirects", async () => {
  monitor = startReviewHealth(directory, id, false);
  const files = readdirSync(directory);
  expect(await reviewHealth(directory)).toEqual({ ...ready, worker: "disabled" });
  expect(readdirSync(directory)).toEqual(files);
  expect(get.mock.calls.map(call => call[0])).toEqual([webUrl, mailUrl]);
  for (const [, options] of get.mock.calls) {
    expect(options).toMatchObject({ ca: cert.toString(), allowPartialTrustChain: true, agent: false,
      rejectUnauthorized: true, signal: expect.any(AbortSignal) });
    expect(options.headers).toBeUndefined();
    expect(options.auth).toBeUndefined();
    const peer = { subjectaltname: "IP Address:127.0.0.1", fingerprint256: cert.fingerprint256 } as PeerCertificate;
    expect(options.checkServerIdentity("127.0.0.1", peer)).toBeUndefined();
    expect(options.checkServerIdentity("127.0.0.1", { ...peer, fingerprint256: "different" })).toBeInstanceOf(Error);
    expect(options.checkServerIdentity("127.0.0.2", peer)).toBeInstanceOf(Error);
  }
  respond({ ...healthy, status: 302 }, { ...viewer, status: 301 });
  expect(await reviewHealth(directory)).toEqual({ ...unavailable, worker: "disabled" });
  expect(get).toHaveBeenCalledTimes(4);
});

it("distinguishes an unavailable database and rejects malformed, oversized or unexpected response bodies without echoing them", async () => {
  monitor = startReviewHealth(directory, id, false);
  respond({ ...healthy, status: 503, body: '{"ok":false}' });
  expect(await reviewHealth(directory)).toEqual({ ...ready, database: "unavailable", worker: "disabled" });
  const privateText = "private details";
  respond({ ...healthy, body: JSON.stringify({ ok: true, debug: privateText }) }, { ...viewer, body: privateText });
  expect(await reviewHealth(directory)).toEqual({ ...unavailable, worker: "disabled" });
  respond({ ...healthy, body: " ".repeat(17_000) + healthy.body }, { ...viewer, body: form.repeat(500) });
  expect(await reviewHealth(directory)).toEqual({ ...unavailable, worker: "disabled" });
  get.mockImplementation(() => { throw new Error(privateText); });
  expect(await reviewHealth(directory)).toEqual({ ...unavailable, worker: "disabled" });
});

it.each(["disconnect", "exit", "close"])("withdraws health on %s, ignores old IPC and rejects stale pulses", async event => {
  vi.useFakeTimers({ toFake: ["Date"] });
  monitor = startReviewHealth(directory, id, true);
  const first = worker();
  monitor.attach(first.child);
  first.child.emit("message", { type: "ready" });
  expect(await reviewHealth(directory)).toEqual({ ...ready, worker: "unavailable" });
  first.pulse();
  expect(await reviewHealth(directory)).toEqual(ready);
  first.child.emit(event);
  first.pulse();
  expect((await reviewHealth(directory)).worker).toBe("unavailable");
  const next = worker();
  monitor.attach(next.child);
  next.pulse();
  first.child.emit("close");
  expect(await reviewHealth(directory)).toEqual(ready);
  next.pulse(false);
  expect((await reviewHealth(directory)).worker).toBe("unavailable");
  next.pulse();
  vi.setSystemTime(Date.now() + 15_001);
  expect((await reviewHealth(directory)).worker).toBe("unavailable");
  next.pulse();
  expect((await reviewHealth(directory)).worker).toBe("ready");
  monitor.close();
  next.pulse();
  expect((await reviewHealth(directory)).worker).toBe("unavailable");
});

it("refuses to overwrite another run or claim readiness from the wrong directory or lock", async () => {
  expect(() => startReviewHealth(directory, "b".repeat(43), false)).toThrow();
  expect(() => startReviewHealth(local, id, false)).toThrow();
  monitor = startReviewHealth(directory, id, false);
  expect(() => startReviewHealth(directory, id, true)).toThrow();
  writeFileSync(lock, "b".repeat(43));
  const replacement = startReviewHealth(directory, "b".repeat(43), true);
  try {
    monitor.close();
    expect((await reviewHealth(directory)).worker).toBe("unavailable");
    const current = worker();
    replacement.attach(current.child);
    current.pulse();
    expect(await reviewHealth(directory)).toEqual(ready);
    writeFileSync(lock, "invalid");
    get.mockClear();
    expect(await reviewHealth(directory)).toEqual(unavailable);
    expect(get).not.toHaveBeenCalled();
  } finally {
    replacement.close();
  }
});

it("reports SMTP configuration without probing or requiring a local inbox", async () => {
  expect(() => startReviewHealth(directory, id, false, true)).toThrow();
  monitor = startReviewHealth(directory, id, true, true);
  const current = worker();
  monitor.attach(current.child);
  current.pulse();
  expect(await reviewHealth(directory)).toEqual({ ...ready, mail: "smtp-configured" });
  expect(get.mock.calls.map(call => call[0])).toEqual([webUrl]);
  current.child.emit("exit");
  expect(await reviewHealth(directory)).toEqual({ ...ready, mail: "smtp-configured", worker: "unavailable" });
});

it("reports a stalled or failing queue even while the other loop is progressing", () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const progress = reviewProgress(send);
  vi.advanceTimersByTime(5_000);
  expect(send).toHaveBeenLastCalledWith(false);
  progress.sync(false);
  progress.tasks(true);
  vi.advanceTimersByTime(5_000);
  expect(send).toHaveBeenLastCalledWith(false);
  progress.sync(true);
  vi.advanceTimersByTime(5_000);
  expect(send).toHaveBeenLastCalledWith(true);
  vi.advanceTimersByTime(130_000);
  progress.sync(true);
  vi.advanceTimersByTime(5_000);
  expect(send).toHaveBeenLastCalledWith(false);
  progress.tasks(true);
  vi.advanceTimersByTime(5_000);
  expect(send).toHaveBeenLastCalledWith(true);
  progress.close();
  send.mockClear();
  vi.advanceTimersByTime(10_000);
  expect(send).not.toHaveBeenCalled();
});
