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
import { matchesProvider, noteControls, taskControls, taskHref, taskSelection, taskTarget, teamMutation } from "./workspace-work";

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

function panel(role: WorkspaceRole, selected: TeamTask | null, edit = false) {
  const fields = fieldsFor("user", selected ?? undefined);
  vi.mocked(useWorkspaceTasks).mockReturnValue({
    data: tasks(role), selected, editor: edit ? { task: selected, baseline: fields, fields, conflict: null } : null,
    missing: false, loading: false, error: "", status: "", pending: false, deleteConfirmation: null,
    load: vi.fn(), select: vi.fn(), edit: vi.fn(), change: vi.fn(), cancel: vi.fn(), resolveConflict: vi.fn(),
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
    const editor = panel("member", null, true).split('<form')[1]!;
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
      error: "", status: "", refresh: vi.fn(), select: vi.fn(), edit: vi.fn(), change: vi.fn(), resolveConflict: vi.fn(),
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
