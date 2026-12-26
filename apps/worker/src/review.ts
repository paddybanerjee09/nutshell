import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { isAbsolute, join } from "node:path";
import { createReviewMailHandler } from "@nutshell/server/review-mail";

function startMailWorker() {
  const directory = process.env.NUTSHELL_REVIEW_DIRECTORY;
  const captureKey = process.env.NUTSHELL_REVIEW_CAPTURE_KEY;
  if (!process.connected || !directory || !isAbsolute(directory) || !captureKey) throw new Error();

  const handler = createReviewMailHandler({
    origin: "https://127.0.0.1:3444", captureKey,
    logo: readFileSync("assets/brand/nutshell-transparent.png"),
    viewerKey: readFileSync(join(directory, "viewer-key.txt"), "utf8").trim(),
  });
  const server = createServer({
    key: readFileSync(join(directory, "key.pem")),
    cert: readFileSync(join(directory, "cert.pem")),
    handshakeTimeout: 5_000, headersTimeout: 5_000, requestTimeout: 10_000,
  }, handler);

  const shutdown = new AbortController();
  function stop() {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    server.closeAllConnections();
    if (process.connected) process.disconnect?.();
  }
  process.on("message", (message) => { if (message === "stop") stop(); });
  process.once("disconnect", stop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  server.on("error", () => {
    process.exitCode = 1;
    stop();
  });
  server.listen({ host: "127.0.0.1", port: 3444, signal: shutdown.signal }, () => {
    if (!process.connected || shutdown.signal.aborted) return stop();
    process.send?.("ready", (error) => { if (error) stop(); });
  });
}

if (import.meta.main) {
  try {
    startMailWorker();
  } catch {
    console.error("Nutshell local mail could not start.");
    process.exitCode = 1;
    if (process.connected) process.disconnect?.();
  }
}
