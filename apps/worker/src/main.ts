import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadConfig } from "@nutshell/server/config";
import { processNextFixtureDelivery } from "@nutshell/server/fixture-sync";
import { processNextLivePullCheck } from "@nutshell/server/github-live-checks";
import { checkLiveSyncDatabase, processNextLivePush } from "@nutshell/server/github-live-sync";
import { closeRuntime } from "@nutshell/server/runtime";
import { createTaskProcessor } from "@nutshell/server/task-delivery";
import { PgBoss } from "pg-boss";
import { workerProbeQueue, type WorkerProbe } from "./probe.ts";

async function pollReceipts(signal: AbortSignal, processNext: (signal: AbortSignal) => Promise<boolean>,
  report?: (success: boolean) => void): Promise<void> {
  while (!signal.aborted) {
    try {
      const worked = await processNext(signal);
      report?.(true);
      if (worked) continue;
    } catch {
      report?.(false);
      console.error("Nutshell sync database operation failed.");
    }
    try {
      await delay(1_000, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}

// A live event loop alone does not prove the queues are moving. One repository
// iteration can spend 45s indexing and 65s on a Check, plus database locks.
export function reviewProgress(notify: (ready: boolean) => void) {
  const progress = { sync: 0, tasks: 0 };
  function pulse() {
    const last = Math.min(progress.sync, progress.tasks);
    notify(last > 0 && last >= Date.now() - 135_000);
  }
  const timer = setInterval(pulse, 5_000);
  timer.unref();
  return {
    sync: (ok: boolean) => { progress.sync = ok ? Date.now() : 0; },
    tasks: (ok: boolean) => { progress.tasks = ok ? Date.now() : 0; },
    close: () => clearInterval(timer),
  };
}

export async function runWorker(): Promise<void> {
  const config = loadConfig();
  const boss = config.mode === "local-alpha" ? new PgBoss({
    connectionString: config.databaseUrl,
    application_name: "nutshell-worker",
    connectionTimeoutMillis: 2_000,
    schedule: false,
  }) : undefined;
  boss?.on("error", () => console.error("Nutshell worker database operation failed."));

  const shutdown = new AbortController();
  const { signal } = shutdown;
  function requestShutdown(): void {
    shutdown.abort();
  }
  function onMessage(message: unknown): void {
    if (message && typeof message === "object" && "type" in message && message.type === "shutdown") {
      requestShutdown();
    }
  }
  process.on("message", onMessage);
  process.once("disconnect", requestShutdown);
  process.on("SIGINT", requestShutdown);
  process.on("SIGTERM", requestShutdown);

  let progress: ReturnType<typeof reviewProgress> | undefined;
  try {
    if (process.send && !process.connected) return;
    if (boss) {
      await boss.start({ attempts: 3 });
      if (signal.aborted) return;
      await boss.createQueue(workerProbeQueue, {
        expireInSeconds: 10,
        retentionSeconds: 120,
        deleteAfterSeconds: 120,
        retryLimit: 2,
        retryDelay: 1,
        retryBackoff: true,
        retryDelayMax: 4,
      });
      if (signal.aborted) return;
      await boss.work<WorkerProbe, WorkerProbe | undefined>(
        workerProbeQueue,
        { pollingIntervalSeconds: 1 },
        async ([job]) => job?.data,
      );
    } else {
      await checkLiveSyncDatabase();
    }
    if (!signal.aborted && process.connected) {
      process.send?.({ type: "ready" }, (error) => {
        if (error) requestShutdown();
      });
      if (config.mode === "live" && (config.smtp || config.reviewMail) && config.githubApp) {
        progress = reviewProgress(ready => {
          if (signal.aborted || !process.connected) return;
          process.send?.({ type: "review-health", ready }, error => { if (error) requestShutdown(); });
        });
      }
    }
    if (config.deployment === "hosted") {
      progress?.close();
      progress = reviewProgress(ready => {
        // A fresh timestamp from this process requires both queue loops to have succeeded.
        if (ready && !signal.aborted) {
          writeFileSync(join(process.env.STATE_DIRECTORY ?? "/var/lib/nutshell", "worker.ready"),
            String(process.pid), { mode: 0o600 });
        }
      });
    }
    const receipts = pollReceipts(signal, config.mode === "live" ? async (signal) => {
      const indexed = await processNextLivePush(signal);
      const checked = await processNextLivePullCheck(signal);
      return indexed || checked;
    } : processNextFixtureDelivery, progress?.sync);
    await Promise.all([receipts, config.mode === "live" && pollReceipts(signal, createTaskProcessor(), progress?.tasks)]);
  } finally {
    progress?.close();
    try {
      try {
        await boss?.stop({ graceful: true, timeout: 5_000 });
      } finally {
        await closeRuntime();
      }
    } finally {
      process.off("message", onMessage);
      process.off("disconnect", requestShutdown);
      process.off("SIGINT", requestShutdown);
      process.off("SIGTERM", requestShutdown);
      if (process.connected) process.disconnect?.();
    }
  }
}

if (import.meta.main) {
  try {
    await runWorker();
  } catch {
    console.error("Nutshell worker could not start or shut down cleanly.");
    process.exitCode = 1;
  }
}
