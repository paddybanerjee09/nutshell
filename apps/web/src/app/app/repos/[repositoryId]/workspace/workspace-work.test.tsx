import { emptyTeamNoteContent } from "@nutshell/core/team-note-content";
import type { WorkspaceRole } from "@nutshell/core/workspace-access";
import type { TeamTask, TeamTaskList } from "@nutshell/server/team-tasks";
import type { TeamNote, TeamNoteList } from "@nutshell/server/team-notes";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceData } from "./workspace-data";
import { WorkspaceTaskPanel } from "./workspace-task-panel";
import { fieldsFor, requestFields, useWorkspaceTasks } from "./workspace-tasks";
import { WorkspaceTeamNotePanel } from "./workspace-team-note-panel";
import { useWorkspaceTeamNotes } from "./workspace-team-notes";
import { firstWorkPage, matchesProvider, noteControls, taskControls, taskHref, taskSelection, taskTarget, teamMutation, workPageRequest } from "./workspace-work";
import { WorkSearch } from "./workspace-work-search";

vi.mock("./workspace-tasks", async (original) => ({
  ...await original<typeof import("./workspace-tasks")>(), useWorkspaceTasks: vi.fn(),
}));
vi.mock("./workspace-team-notes", () => ({ useWorkspaceTeamNotes: vi.fn() }));

const task: TeamTask = {
  id: "0c631201-d328-446c-938b-3b15272ef2ba", title: "Review icons", description: "Check toolbar labels",
  creatorId: "user", assigneeId: null, status: "todo", blocker: null, deadline: "2032-02-29", version: 1,
  entityIds: [], issueNumbers: [], pullRequestNumbers: [], createdAt: "", updatedAt: "",
};
const note: TeamNote = { id: "draft", title: "Review", creatorId: "user", content: emptyTeamNoteContent,
  version: 1, createdAt: "", updatedAt: "" };
const repository: WorkspaceData = {
  provider: "github", repositoryId: "71", repositoryName: "orchard", repositoryHref: "/app/repos/71", status: "current",
  canEdit: false, layoutKey: "workspace", revision: "b".repeat(40), headRevision: null, initialItemId: null, items: [], changes: [],
};

const sessionRef = "v".repeat(43);

function tasks(role?: WorkspaceRole): TeamTaskList {
  return { status: "ready", viewerId: "user", workspaceRole: role, sessionRef: role ? sessionRef : undefined,
    canManage: role === "owner" || role === "manager",
    members: [
      { id: "user", name: "GitHub user 7101", role },
      { id: "artist", name: "GitHub user 7102", role: "member" },
      { id: "guest", name: "GitHub user 7103", role: "viewer" },
    ], tasks: [task], entities: [], sourceRevision: null, truncated: false };
}

function notes(role?: WorkspaceRole): TeamNoteList {
  return { status: "ready", viewerId: "user", workspaceRole: role, sessionRef: role ? sessionRef : undefined,
    canManage: role === "owner" || role === "manager",
    notes: [note], truncated: false };
}

function navigation() {
  return {
    filters: {}, query: "", setQuery: vi.fn(), page: 1, search: vi.fn(), move: vi.fn(), activate: vi.fn(), refresh: vi.fn(),
  };
}

function panel(role: WorkspaceRole, selected: TeamTask | null, edit = false) {
  const fields = fieldsFor("user", selected ?? undefined);
  vi.mocked(useWorkspaceTasks).mockReturnValue({
    data: tasks(role), selected, editor: edit ? { task: selected, baseline: fields, fields, conflict: null } : null,
    missing: false, loading: false, error: "", status: "", pending: false, deleteConfirmation: null,
    navigation: navigation(), select: vi.fn(), edit: vi.fn(), change: vi.fn(), cancel: vi.fn(), resolveConflict: vi.fn(),
    save: vi.fn(), confirmDelete: vi.fn(), cancelDelete: vi.fn(), remove: vi.fn(),
  });
  return renderToStaticMarkup(<WorkspaceTaskPanel data={repository} onOpen={vi.fn()} />);
}

describe("connected workspace collaboration", () => {
  it("keeps fixture authority separate from live roles", () => {
    expect(matchesProvider(tasks(), true)).toBe(false);
    expect(matchesProvider(notes("member"), false)).toBe(false);
    expect(matchesProvider(tasks("viewer"), true, sessionRef)).toBe(true);
    expect(matchesProvider(notes(), false)).toBe(true);
    expect(taskControls(tasks(), { ...task, assigneeId: "artist" })).toMatchObject({
      details: true, status: true, remove: true, unassign: false,
    });
    expect(noteControls(notes(), note)).toEqual({ edit: true, remove: true });
  });

  it("binds both lists to the displayed workspace and uses its reference for each write method", () => {
    for (const list of [tasks("manager"), notes("member")]) {
      expect(matchesProvider(list, true, sessionRef)).toBe(true);
      expect(matchesProvider(list, true)).toBe(false);
      expect(matchesProvider(list, true, "z".repeat(43))).toBe(false);
      expect(matchesProvider({ ...list, sessionRef: undefined }, true, sessionRef)).toBe(false);
      expect(matchesProvider({ ...list, sessionRef: "short" }, true, "short")).toBe(false);
      for (const method of ["POST", "PATCH", "DELETE"] as const) {
        const init = teamMutation(list, method, { version: 1 });
        expect(new Headers(init.headers).get("x-nutshell-session")).toBe(sessionRef);
        expect(init).toMatchObject({ method, body: '{"version":1}', credentials: "same-origin", redirect: "error", cache: "no-store" });
      }
    }
    expect(new Headers(teamMutation(notes(), "POST", {}).headers).has("x-nutshell-session")).toBe(false);
  });

  it("defaults to self, round trips null and only offers a Member their own identity for new tasks", () => {
    expect(requestFields(fieldsFor("user")).assigneeId).toBe("user");
    expect(requestFields(fieldsFor("user", task)).assigneeId).toBeNull();
    expect(taskControls(tasks("member"), null, "").status).toBe(false);
    const editor = panel("member", null, true).split('aria-label="New task"')[1]!;
    expect(editor).toContain('value="">Unassigned');
    expect(editor).toContain('value="user" selected="">GitHub user 7101');
    expect(editor).not.toMatch(/GitHub user 710[23]/u);
  });

  it("requires a saved self-assignment before enabling status and only allows deletion of an unassigned own task", () => {
    const list = tasks("member");
    expect(taskControls(list, task)).toMatchObject({ details: true, remove: true, status: false });
    expect(panel("member", task, true)).toContain("Assign this task to yourself and save");
    expect(taskControls(list, { ...task, assigneeId: "user" })).toMatchObject({ status: true, remove: false, unassign: false });
    expect(taskControls(list, { ...task, assigneeId: "artist" })).toMatchObject({ details: true, status: false, assignees: [] });
    const assigned = panel("member", { ...task, creatorId: "artist", assigneeId: "user" }, true);
    expect(assigned).toContain("Edit task");
    expect(assigned).toContain(">Status</span>");
    expect(assigned).not.toContain("<label>Title");
    expect(noteControls(notes("member"), { ...note, creatorId: "artist" })).toEqual({ edit: false, remove: false });
  });

  it.each(["owner", "manager"] as const)("allows %s to reassign or release shared tasks and edit notes", role => {
    const actions = taskControls(tasks(role), { ...task, creatorId: "artist", assigneeId: "artist" });
    expect(actions).toMatchObject({ details: true, status: true, remove: true, unassign: true });
    expect(actions.assignees.map(member => member.id)).toEqual(["user", "artist"]);
    expect(noteControls(notes(role), { ...note, creatorId: "artist" })).toEqual({ edit: true, remove: true });
  });

  it("keeps Viewer records readable even for a former creator without advertising changes", () => {
    const markup = panel("viewer", task);
    expect(markup).toContain("Copy task brief");
    expect(markup).toContain('href="/app/repos/71/workspace?task=' + task.id + '"');
    expect(markup).not.toMatch(/New task|Edit task|Delete task/u);
    vi.mocked(useWorkspaceTeamNotes).mockReturnValue({
      data: notes("viewer"), selected: note, editor: null, loading: false, pending: false, dirty: false,
      error: "", status: "", navigation: navigation(), select: vi.fn(), edit: vi.fn(), change: vi.fn(), resolveConflict: vi.fn(),
      cancel: vi.fn(), save: vi.fn(), remove: vi.fn(),
    });
    const markupNotes = renderToStaticMarkup(<WorkspaceTeamNotePanel />);
    expect(markupNotes).toContain("Selected note");
    expect(markupNotes).not.toMatch(/New note|Edit note|Delete note/u);
  });

  it("selects only the linked task and never substitutes the first visible entry for a missing or malformed ID", () => {
    const path = taskHref(repository.repositoryHref, task.id);
    const id = taskTarget(new URL(path, "https://example.test").searchParams.get("task")!);
    expect(id).toBe(task.id);
    const unrelated = { ...task, id: "dcb1e651-7863-4e10-9038-6c0053bd6d6c" };
    expect(taskSelection([unrelated, task], id)).toEqual({ selected: task, missing: false });
    expect(taskSelection([unrelated], id)).toEqual({ selected: null, missing: true });
    expect(taskSelection([task], taskTarget([task.id, task.id]))).toEqual({ selected: null, missing: true });
    expect(taskSelection([task], taskTarget("invalid"))).toEqual({ selected: null, missing: true });
    expect(taskSelection([task], taskTarget(undefined))).toEqual({ selected: null, missing: false });
  });
});

describe("private work search", () => {
  it("keeps the pinned task order for every continuation and drops it when filters change", () => {
    const first = firstWorkPage({}, task.id);
    const url = "/tasks?task=" + task.id;
    expect(workPageRequest("/tasks", first, sessionRef)).toMatchObject({ url, init: { cache: "no-store" } });
    const next = workPageRequest("/tasks", { ...first, cursors: ["second", "third"] }, sessionRef);
    expect(next.url).toBe("/tasks/search");
    expect(JSON.parse(String(next.init.body))).toEqual({ cursor: "third", focusTaskId: task.id });
    expect(new Headers(next.init.headers).get("x-nutshell-session")).toBe(sessionRef);
    const filtered = firstWorkPage({ status: "done", q: "  % private  ", assignee: "unassigned" }, task.id);
    const searched = workPageRequest("/tasks", filtered, sessionRef);
    expect(searched.url).toBe("/tasks/search");
    expect(searched.init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error" });
    expect(JSON.parse(String(searched.init.body))).toEqual({ q: "% private", status: "done", assignee: "unassigned" });
    expect(workPageRequest("/tasks", firstWorkPage({ q: " " })).url).toBe("/tasks");
  });

  it("sends a local date for relative deadlines and retains it across pages", () => {
    const date = new Date(2032, 1, 29, 23, 59);
    for (const deadline of ["today", "upcoming", "overdue", "none"] as const) {
      const first = firstWorkPage({ deadline }, undefined, date);
      const next = workPageRequest("/tasks", { ...first, cursors: ["next"] });
      expect(JSON.parse(String(next.init.body))).toEqual({
        deadline, cursor: "next", ...(deadline === "none" ? {} : { today: "2032-02-29" }),
      });
    }
    const result = workPageRequest("/notes", firstWorkPage({ q: "caption" }));
    expect(result.url).toBe("/notes/search");
    expect(JSON.parse(String(result.init.body))).toEqual({ q: "caption" });
    expect(new Headers(result.init.headers).has("x-nutshell-session")).toBe(false);
  });

  it("offers paging to readers, names the page and prevents navigation during edits", () => {
    const first = renderToStaticMarkup(<WorkSearch data={{ ...tasks("viewer"), truncated: true, nextCursor: "second" }}
      navigation={navigation()} locked={false} loading={false} />);
    expect(first).toContain('aria-label="Search tasks"');
    expect(first).toContain("1 task on page 1");
    expect(first).toMatch(/aria-label="Previous tasks"[^>]* disabled/u);
    expect(first).not.toMatch(/aria-label="Next tasks"[^>]* disabled/u);
    const last = renderToStaticMarkup(<WorkSearch data={notes("member")}
      navigation={{ ...navigation(), page: 2, filters: { q: "<text>" }, query: "<text>" }} locked loading={false} />);
    expect(last).toContain("1 note on page 2 for “&lt;text&gt;”");
    expect(last).toContain('aria-label="Clear note search"');
    expect(last).toMatch(/aria-label="Search notes"[^>]* disabled/u);
    expect(last).toMatch(/aria-label="Previous notes"[^>]* disabled/u);
    expect(last).toMatch(/aria-label="Next notes"[^>]* disabled/u);
    expect(last).not.toContain("Task status");
  });

  it("keeps pending text on screen and distinguishes an empty later page from an empty workspace", () => {
    const html = renderToStaticMarkup(<WorkSearch data={{ ...notes("viewer"), notes: [] }}
      navigation={{ ...navigation(), page: 2, query: "unsubmitted" }} locked={false} loading={false} />);
    expect(html).toContain("This page is empty.");
    expect(html).not.toContain("No repository notes");
    expect(html).toContain("Press Enter to search");
    expect(html).toMatch(/aria-label="Previous notes"[^>]* disabled/u);
  });
});
