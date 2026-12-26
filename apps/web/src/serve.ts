import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { createServer as createHttpsServer, get } from "node:https";
import { join } from "node:path";
import type { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import next from "next";
import { loadConfig, loadLocalConfig } from "@nutshell/server/config";
import { closeRuntime } from "@nutshell/server/runtime";
import { waitForStartupDatabase } from "./startup-database.ts";

function reportStartupFailure(error: unknown, phase: string) {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" && /^[A-Z0-9_]{2,30}$/u.test(error.code)
    ? ` (${error.code})` : "";
  console.error(`Nutshell web startup failed during ${phase}${code}.`);
}

async function start() {
  const args = process.argv.slice(2);
  const review = args.length === 1 && args[0] === "--account-review";
  const optimized = review || (args.length === 1 && args[0] === "--optimized");
  if (args.length && !optimized) throw new Error("Unexpected web startup arguments.");

  const config = review ? loadConfig() : loadLocalConfig();
  const url = new URL(config.origin);
  const ca = review && config.mode === "live" && (config.smtp ? process.env.NUTSHELL_REVIEW_CERT : config.reviewMail?.ca);
  const directory = process.env.NUTSHELL_REVIEW_DIRECTORY;
  if (review && (!ca || !directory || !process.connected)) throw new Error("Use the private account launcher.");

  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port || 80);
  const app = next({ dev: !optimized, dir: fileURLToPath(new URL("../", import.meta.url)), hostname, port });
  const handle = app.getRequestHandler();
  const listener: RequestListener = (request, response) => {
    if (request.headers.host !== url.host) {
      response.writeHead(421).end("Invalid request host");
      return;
    }
    void handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500).end("Unexpected server error");
      else response.destroy();
    });
  };
  const server = ca && directory
    ? createHttpsServer({ key: readFileSync(join(directory, "key.pem")), cert: ca }, listener)
    : createServer(listener);

  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  const stopping = new AbortController();
  const { signal } = stopping;
  async function shutdown(exitCode = 0) {
    if (signal.aborted) return;
    stopping.abort();
    const timeout = setTimeout(() => {
      for (const socket of sockets) socket.destroy();
    }, 2_000);
    timeout.unref();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearTimeout(timeout);
    const results = await Promise.allSettled([app.close(), closeRuntime()]);
    if (process.connected) process.disconnect();
    // Next's dev watchers can remain active after its cleanup promise settles.
    process.exit(results.some((result) => result.status === "rejected") ? 1 : exitCode);
  }

  const stop = () => void shutdown();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.once("disconnect", stop);
  process.on("message", (message: unknown) => {
    if (message === "shutdown" || (review && message === "stop") ||
      (message !== null && typeof message === "object" && "type" in message && message.type === "shutdown")) stop();
  });

  if (process.send && !process.connected) {
    await shutdown();
    return;
  }

  let phase = "Next.js preparation";
  try {
    await app.prepare();
    if (signal.aborted) return;
    phase = "loopback binding";
    server.listen(port, hostname);
    await once(server, "listening", { signal });
    if (signal.aborted) return;
    phase = "served PostgreSQL readiness";
    await waitForStartupDatabase(async () => {
      if (ca) return new Promise<boolean>((resolve, reject) => {
        get(new URL("/api/health", url), { ca, agent: false, rejectUnauthorized: true,
          signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]) }, (response) => {
          response.resume();
          resolve(response.statusCode === 200);
        }).on("error", reject);
      });
      const response = await fetch(new URL("/api/health", url), {
        cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
      });
      await response.arrayBuffer();
      if (response.status === 503) return false;
      if (response.status !== 200) throw new Error("The health endpoint returned " + response.status + ".");
      return true;
    }, signal);
    if (signal.aborted) return;

    console.log(`Nutshell web listening at ${url.origin}`);
    if (process.connected) process.send?.({ type: "ready" }, (error) => {
      if (error) stop();
    });
  } catch (error) {
    if (signal.aborted) return;
    reportStartupFailure(error, phase);
    await shutdown(1);
  }
}

try {
  await start();
} catch (error) {
  reportStartupFailure(error, "configuration");
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
