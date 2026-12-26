import type { NotificationCommand, TaskInbox } from "@nutshell/core/task-notifications";

type Result = { status: "ready"; inbox: TaskInbox; conflict: boolean } | { status: "denied" | "unavailable" };
const denied = { status: "denied" } as const;
const unavailable = { status: "unavailable" } as const;
const privateRequest = { credentials: "same-origin", cache: "no-store", redirect: "error" } as const;

function endpoint(repositoryId: string) {
  return "/api/repos/" + encodeURIComponent(repositoryId) + "/notifications";
}

export async function unreadCount(repositoryId: string, signal: AbortSignal, send: typeof fetch = fetch): Promise<number | null> {
  try {
    const response = await send(endpoint(repositoryId) + "?count=1", { ...privateRequest, signal });
    if (!response.ok || response.redirected) return null;
    const { unread } = await response.json();
    return Number.isSafeInteger(unread) && unread >= 0 ? unread : null;
  } catch {
    return null;
  }
}

function lostAccess(response: Response) {
  return [401, 403, 404].includes(response.status);
}

export async function refreshInbox(input: {
  repositoryId: string; sessionRef: string; cursor?: string; command?: NotificationCommand; signal: AbortSignal;
}, send: typeof fetch = fetch): Promise<Result> {
  const { repositoryId, sessionRef, cursor, command, signal } = input;
  if (!/^[A-Za-z0-9_-]{43}$/u.test(sessionRef)) return denied;
  const url = endpoint(repositoryId);
  try {
    let conflict = false;
    if (command) {
      const written = await send(url, {
        ...privateRequest, method: "POST", signal, body: JSON.stringify(command),
        headers: { "Content-Type": "application/json", "x-nutshell-session": sessionRef },
      });
      if (lostAccess(written)) return denied;
      conflict = written.status === 409;
      if (written.redirected || (!conflict && (!written.ok || (await written.json()).status !== "ok"))) return unavailable;
    }
    // Refresh the current page after the command, including on a concurrent change.
    const query = cursor ? "?" + new URLSearchParams({ before: cursor }) : "";
    const response = await send(url + query, { ...privateRequest, signal });
    if (lostAccess(response)) return denied;
    if (!response.ok || response.redirected) return unavailable;
    const inbox = await response.json() as TaskInbox;
    if (inbox.sessionRef !== sessionRef) return denied;
    if (!Array.isArray(inbox.entries) || !Number.isSafeInteger(inbox.unread)) return unavailable;
    return { status: "ready", inbox, conflict };
  } catch {
    return unavailable;
  }
}
