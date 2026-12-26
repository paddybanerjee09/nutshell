import { downloadPageSchema, type DownloadPage, type DownloadRequest } from "@nutshell/core/personal-download";
import type { ChatRoom } from "@nutshell/core/messaging";

export type DownloadSource =
  | { kind: "account" }
  | { kind: "tasks" | "notes"; repositoryId: string }
  | { kind: "messages"; repositoryId: string; roomId: string; conversation: ChatRoom["kind"]; participationId?: string };

export type NextFile = { cursor: string; part: number };
const targetBytes = 8 * 1024 * 1024;
const maxPages = 20;
const encoder = new TextEncoder();

export class DownloadFailure extends Error {}

function denied(status: number) {
  if (status === 401 || status === 403 || status === 404) return "Access changed. Reload this page to check your access.";
  if (status === 400) return "This selection is no longer available. Start again.";
  if (status === 429) return "Too many requests. Wait a minute and try again.";
  return "Couldn’t prepare this file. Try again.";
}

async function readPage(source: DownloadSource, sessionRef: string, cursor: string | undefined, signal: AbortSignal) {
  const { kind } = source;
  const url = kind === "account" ? "/api/account/download" : "/api/repos/" + encodeURIComponent(source.repositoryId) + "/download";
  const request: DownloadRequest = kind === "account" ? { kind } : kind === "messages"
    ? { kind, roomId: source.roomId, participationId: source.participationId, cursor }
    : { kind, cursor };
  const response = await fetch(url, {
    method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/json", "x-nutshell-session": sessionRef },
    body: JSON.stringify(request), signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (response.status !== 200 || response.redirected) throw new DownloadFailure(denied(response.status));
  const page = downloadPageSchema.parse(await response.json());
  if (page.kind !== kind || (page.kind === "messages" && (kind !== "messages" || page.conversation !== source.conversation))) {
    throw new Error("Unexpected download scope.");
  }
  return page;
}

// Only complete, validated pages become a file. Continuations remain in this view
// and never appear in the JSON, the filename, browser storage or a URL.
export async function prepareDownload(source: DownloadSource, sessionRef: string, signal: AbortSignal, from?: NextFile) {
  if (!/^[a-zA-Z0-9_-]{43}$/u.test(sessionRef)) throw new DownloadFailure(denied(403));
  const records: DownloadPage["records"][number][] = [];
  const seen = new Set<string | undefined>();
  let cursor = from?.cursor;
  const part = from?.part ?? 1;
  let first: DownloadPage | undefined;
  let size = 0;
  do {
    signal.throwIfAborted();
    seen.add(cursor);
    const page = await readPage(source, sessionRef, cursor, signal);
    signal.throwIfAborted();
    first ??= page;
    if (first.kind !== "account" && page.kind !== "account" && first.repository !== page.repository) {
      throw new DownloadFailure("The repository changed. Reload the page and try again.");
    }
    cursor = page.kind === "account" ? undefined : page.nextCursor;
    if (cursor && (seen.has(cursor) || !page.records.length)) throw new Error("Invalid continuation.");
    records.push(...page.records);
    size += encoder.encode(JSON.stringify(page.records)).byteLength;
  } while (cursor && size < targetBytes && seen.size < maxPages);

  const { format, kind, exportedAt } = first;
  const data = { format, kind, exportedAt, part, hasMore: Boolean(cursor),
    ...(kind !== "account" && { repository: first.repository }),
    ...(kind === "messages" && { conversation: first.conversation }), records };
  return {
    file: new Blob([JSON.stringify(data)], { type: "application/json" }),
    filename: "nutshell-" + kind + (part > 1 || cursor ? "-part-" + part : "") + ".json",
    count: records.length, next: cursor ? { cursor, part: part + 1 } : undefined,
  };
}
