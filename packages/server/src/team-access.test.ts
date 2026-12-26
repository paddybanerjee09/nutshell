import { emptyTeamNoteContent } from "@nutshell/core/team-note-content";
import { describe, expect, it, vi } from "vitest";
import { workspaceReference } from "./account-controls.ts";
import { withTeamAccess } from "./team-access.ts";
import { createTeamNote, deleteTeamNote, searchTeamNotes, updateTeamNote } from "./team-notes.ts";
import { createTeamTask, deleteTeamTask, searchTeamTasks, updateTeamTask } from "./team-tasks.ts";

const locked = vi.hoisted(() => ({
  userId: "u1", sessionId: "s1", role: "owner", repositoryId: 71, connectionEpoch: 3,
  tx: { select: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn() },
}));
vi.mock("./config.ts", () => ({
  loadConfig: () => ({ mode: "live", githubApp: {}, authSecret: "isolated-test-secret" }),
}));
vi.mock("./fixture-sync.ts", () => ({
  withFixtureRepositoryAccess: vi.fn(), fixtureSchemaVersion: 1, fixturePolicyVersion: 1,
}));
vi.mock("./runtime.ts", () => ({
  withLiveWorkspace: (_headers: Headers, _repository: string, run: (value: typeof locked) => unknown) => run(locked),
}));

const repo = "71";
const id = "b38b7453-7d01-44fd-930c-b49d759de03e";
function reference(change: Partial<typeof locked> = {}) {
  return workspaceReference("isolated-test-secret", { ...locked, ...change });
}

describe("connected task and note access", () => {
  it("issues the workspace reference on authenticated reads and accepts it for the current connection", async () => {
    const ref = await withTeamAccess(new Headers(), repo, async scope => scope.sessionRef, undefined, "read");
    expect(ref).toBe(reference());
    const headers = new Headers({ "x-nutshell-session": String(ref) });
    await expect(withTeamAccess(headers, repo, async scope => scope.sessionRef)).resolves.toBe(ref);
  });

  it.each([undefined, reference({ userId: "u2" }), reference({ sessionId: "s2" }),
    reference({ repositoryId: 72 }), reference({ connectionEpoch: 1 })])(
    "rejects an unbound, foreign or stale reference before accessing team records", async ref => {
      const headers = new Headers();
      if (ref) headers.set("x-nutshell-session", ref);
      const edit = { version: 1, changes: { title: "Changed" } };
      const result = await Promise.all([
        searchTeamTasks(headers, repo, { status: "todo" }), searchTeamNotes(headers, repo, { q: "private" }),
        createTeamTask(headers, repo, { title: "Task" }), createTeamNote(headers, repo, { title: "Note", content: emptyTeamNoteContent }),
        updateTeamTask(headers, repo, id, edit), updateTeamNote(headers, repo, id, edit),
        deleteTeamTask(headers, repo, id, { version: 1 }), deleteTeamNote(headers, repo, id, { version: 1 }),
      ]);
      for (const response of result) expect(response).toMatchObject({ status: "forbidden" });
      for (const operation of Object.values(locked.tx)) expect(operation).not.toHaveBeenCalled();
    },
  );
});
