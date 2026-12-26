import { canInWorkspace } from "@nutshell/core/workspace-access";
import { teamTaskIdSchema, type TeamNoteSearch, type TeamTaskSearch } from "@nutshell/core/team-search";
import type { TeamTask, TeamTaskList } from "@nutshell/server/team-tasks";
import type { TeamNote, TeamNoteList } from "@nutshell/server/team-notes";

export const tasksTabId = "view:team-tasks";

// Keep malformed and absent links distinct. Never store the URL or task ID in layout preferences.
export function taskTarget(value: string | string[] | undefined) {
  if (value === undefined) return undefined;
  return teamTaskIdSchema.safeParse(value).data ?? null;
}

export function taskHref(repositoryHref: string, id: string) {
  return repositoryHref + "/workspace?" + new URLSearchParams({ task: id });
}

export function taskSelection(tasks: TeamTask[], target?: string | null) {
  const selected = tasks.find(task => task.id === target) ?? null;
  return { selected, missing: target !== undefined && !selected };
}

export function matchesProvider(data: TeamTaskList | TeamNoteList, live: boolean, sessionRef?: string) {
  const role = data.workspaceRole;
  if (data.status !== "ready") return false;
  if (!live) return role === undefined && data.sessionRef === undefined;
  return Boolean(role && canInWorkspace(role, "read-shared") && sessionRef &&
    /^[A-Za-z0-9_-]{43}$/u.test(sessionRef) && data.sessionRef === sessionRef);
}

export function teamMutation(view: { sessionRef?: string }, method: "POST" | "PATCH" | "DELETE", input: unknown): RequestInit {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (view.sessionRef) headers.set("x-nutshell-session", view.sessionRef);
  return { method, headers, credentials: "same-origin", redirect: "error", cache: "no-store",
    body: JSON.stringify(input), signal: AbortSignal.timeout(15_000) };
}

export type WorkFilters = Omit<TeamTaskSearch, "focusTaskId" | "cursor" | "today">;
export type WorkPage = { filters: WorkFilters; today?: string; focusTaskId?: string; cursors: string[] };

// Resolve relative deadlines once per search so paging across midnight keeps a consistent date.
export function firstWorkPage({ q, status, assignee, deadline }: WorkFilters, focusTaskId?: string, date = new Date()): WorkPage {
  const filters = { q: q?.trim() || undefined, status: status || undefined, assignee: assignee || undefined, deadline: deadline || undefined };
  const today = deadline && deadline !== "none"
    ? [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, "0")).join("-")
    : undefined;
  return { filters, today, focusTaskId: Object.values(filters).some(Boolean) ? undefined : focusTaskId, cursors: [] };
}

export function workPageRequest(endpoint: string, page: WorkPage, sessionRef?: string) {
  const { filters, today, focusTaskId, cursors } = page;
  const cursor = cursors.at(-1);
  if (cursor || Object.values(filters).some(Boolean)) {
    const input: TeamTaskSearch | TeamNoteSearch = { ...filters, today, cursor, focusTaskId };
    return { url: endpoint + "/search", init: teamMutation({ sessionRef }, "POST", input) };
  }
  const query = focusTaskId ? "?" + new URLSearchParams({ task: focusTaskId }) : "";
  return { url: endpoint + query, init: { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) } as RequestInit };
}

export function taskControls(data: TeamTaskList, task?: TeamTask | null, newAssignee = data.viewerId) {
  const { workspaceRole: role, viewerId } = data;
  const own = !task || task.creatorId === viewerId;
  const assignedToSelf = (task ? task.assigneeId : newAssignee) === viewerId;
  const unassigned = !task || task.assigneeId === null;
  if (!role) {
    return {
      details: data.canManage || own, status: data.canManage || own || assignedToSelf,
      remove: data.canManage || own, unassign: false,
      assignees: data.members.filter(({ id }) => data.canManage || id === viewerId || id === task?.assigneeId),
    };
  }
  return {
    details: canInWorkspace(role, task ? "edit-task" : "create-task", { own }),
    status: canInWorkspace(role, "update-status", { assignedToSelf }),
    remove: canInWorkspace(role, "delete-task", { own, unassigned }),
    unassign: task ? data.canManage && canInWorkspace(role, "reassign-task", { targetRole: role }) : canInWorkspace(role, "create-task"),
    assignees: data.members.filter(({ id, role: targetRole }) => canInWorkspace(role, unassigned ? "assign-task" : "reassign-task",
      { own, unassigned, assigningSelf: id === viewerId, targetRole })),
  };
}

export function noteControls(data: TeamNoteList, note?: TeamNote | null) {
  const role = data.workspaceRole;
  const own = !note || note.creatorId === data.viewerId;
  if (!role) return { edit: own || data.canManage, remove: own || data.canManage };
  return {
    edit: canInWorkspace(role, note ? "edit-note" : "create-note", { own }),
    remove: canInWorkspace(role, "delete-note", { own }),
  };
}
