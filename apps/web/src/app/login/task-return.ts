import { taskPath } from "@nutshell/core/task-notifications";
import { taskTarget } from "../app/repos/[repositoryId]/workspace/workspace-work";

const key = "nutshell.task-return";
const lifetime = 10 * 60_000;

// Never accept or persist a redirect URL. Rebuild the route from the same
// validated fields used by the task panel and notification links.
export function taskReturnPath(repositoryId: unknown, taskId: unknown) {
  if (typeof repositoryId !== "string" || typeof taskId !== "string" || !taskTarget(taskId)) return null;
  try {
    return taskPath(repositoryId, taskId);
  } catch {
    return null;
  }
}

export function clearTaskReturn() {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Sign-in and sign-out must still work when storage is disabled.
  }
}

export function rememberTaskReturn(repositoryId: string, taskId: string) {
  clearTaskReturn();
  if (!taskReturnPath(repositoryId, taskId)) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ repositoryId, taskId, expiresAt: Date.now() + lifetime }));
  } catch {
    // A normal sign-in will land on the repository list.
  }
}

export function consumeTaskReturn() {
  try {
    const storage = window.sessionStorage;
    const stored = storage.getItem(key);
    storage.removeItem(key);
    if (!stored || stored.length > 256) return null;
    const value: unknown = JSON.parse(stored);
    const now = Date.now();
    if (!value || typeof value !== "object" || Object.keys(value).length !== 3 ||
        !("repositoryId" in value) || !("taskId" in value) || !("expiresAt" in value) ||
        typeof value.expiresAt !== "number" || !Number.isSafeInteger(value.expiresAt) ||
        value.expiresAt <= now || value.expiresAt > now + lifetime) return null;
    return taskReturnPath(value.repositoryId, value.taskId);
  } catch {
    return null;
  }
}
