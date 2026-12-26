import { beforeEach, describe, expect, it, vi } from "vitest";
import * as draft from "./repos/[repositoryId]/draft/route";
import * as proposal from "./repos/[repositoryId]/draft-proposal/route";
import * as history from "./repos/[repositoryId]/history/route";
import * as memory from "./repos/[repositoryId]/history/[changeId]/route";
import * as noteSearch from "./repos/[repositoryId]/notes/search/route";
import * as taskSearch from "./repos/[repositoryId]/tasks/search/route";
import * as notes from "./repos/[repositoryId]/notes/route";
import * as note from "./repos/[repositoryId]/notes/[noteId]/route";
import * as screenshots from "./repos/[repositoryId]/screenshots/route";
import * as metadata from "./repos/[repositoryId]/screenshots/[assetId]/route";
import * as image from "./repos/[repositoryId]/screenshots/[assetId]/image/route";
import * as setup from "./repos/[repositoryId]/setup/route";
import * as tasks from "./repos/[repositoryId]/tasks/route";
import * as task from "./repos/[repositoryId]/tasks/[taskId]/route";

// A shared spy catches any fixture call, even if its result would also have been a 404.
const { loadConfig, fixture } = vi.hoisted(() => ({ loadConfig: vi.fn(), fixture: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig }));
vi.mock("@nutshell/server/fixture-onboarding", () => ({
  readFixtureOnboarding: fixture, openFixtureSetup: fixture, simulateFixtureSetupMerge: fixture,
}));
vi.mock("@nutshell/server/fixture-drafts", async (original) => ({
  ...await original<typeof import("@nutshell/server/fixture-drafts")>(),
  listFixtureNewDrafts: fixture, readFixtureDraft: fixture, createFixtureDraft: fixture, saveFixtureDraft: fixture,
}));
vi.mock("@nutshell/server/fixture-draft-proposals", () => ({
  readFixtureDraftProposal: fixture, proposeFixtureDraft: fixture, mergeFixtureDraftProposal: fixture,
}));
vi.mock("@nutshell/server/fixture-history", () => ({
  readFixtureProductHistory: fixture, readFixtureHistoryMemory: fixture,
}));
vi.mock("@nutshell/server/screenshot-assets", () => ({ readScreenshotAsset: fixture, uploadScreenshotAsset: fixture }));
vi.mock("@nutshell/server/team-tasks", async (original) => ({
  ...await original<typeof import("@nutshell/server/team-tasks")>(),
  listTeamTasks: fixture, searchTeamTasks: fixture, createTeamTask: fixture, updateTeamTask: fixture, deleteTeamTask: fixture,
}));
vi.mock("@nutshell/server/team-notes", async (original) => ({
  ...await original<typeof import("@nutshell/server/team-notes")>(),
  listTeamNotes: fixture, searchTeamNotes: fixture, createTeamNote: fixture, updateTeamNote: fixture, deleteTeamNote: fixture,
}));

const origin = "https://localhost:3000";
const id = "0b945c41-122d-4a30-875b-831f028ce1bf";
const params = { repositoryId: "1001", changeId: "calendar", assetId: "asset_" + id, taskId: id, noteId: id };
const path = "nutshell-vault/features/calendar.md";
const sourceRevision = "a".repeat(40);
const query = "?path=" + encodeURIComponent(path);
type Handler = (request: Request, context: { params: Promise<typeof params> }) => Promise<Response>;
type Route = [method: string, target: string, handler: Handler, input?: object];

const routes: Route[] = [
  ["GET", "setup", setup.GET],
  ["POST", "setup", setup.POST, { action: "open" }],
  ["POST", "setup", setup.POST, { action: "merge", expectedHead: sourceRevision }],
  ["GET", "draft", draft.GET],
  ["GET", "draft" + query, draft.GET],
  ["POST", "draft", draft.POST, { path, sourceRevision, title: "Calendar" }],
  ["PATCH", "draft", draft.PATCH, { path, sourceRevision, markdown: "# Calendar", version: 1 }],
  ["GET", "draft-proposal" + query, proposal.GET],
  ["POST", "draft-proposal", proposal.POST, { action: "propose", path, version: 1 }],
  ["POST", "draft-proposal", proposal.POST, { action: "merge", path, proposalId: id, expectedHead: sourceRevision }],
  ["GET", "history", history.GET],
  ["GET", "history/" + params.changeId + query, memory.GET],
  ["POST", "screenshots", screenshots.POST, new Uint8Array([137, 80, 78, 71])],
  ["GET", "screenshots/" + params.assetId, metadata.GET],
  ["GET", "screenshots/" + params.assetId + "/image", image.GET],
  ["GET", "tasks", tasks.GET],
  ["POST", "tasks/search", taskSearch.POST, { q: "schedule" }],
  ["POST", "tasks", tasks.POST, { title: "Review calendar" }],
  ["PATCH", "tasks/" + params.taskId, task.PATCH, { version: 1, changes: { title: "Calendar" } }],
  ["DELETE", "tasks/" + params.taskId, task.DELETE, { version: 1 }],
  ["GET", "notes", notes.GET],
  ["POST", "notes/search", noteSearch.POST, { q: "schedule" }],
  ["POST", "notes", notes.POST, { title: "Calendar" }],
  ["PATCH", "notes/" + params.noteId, note.PATCH, { version: 1, changes: { title: "Calendar" } }],
  ["DELETE", "notes/" + params.noteId, note.DELETE, { version: 1 }],
];

describe.each([
  { mode: "live", status: 404 },
  { mode: "invalid configuration", status: 503 },
])("fixture-only repository APIs in $mode", ({ mode, status }) => {
  beforeEach(() => {
    vi.resetAllMocks();
    loadConfig.mockImplementation(() => {
      if (mode !== "live") throw new Error("Private configuration details");
      return { mode, deployment: "local", origin };
    });
  });

  it.each(routes)("refuses %s %s before fixture access (#%#)", async (method, target, handle, input) => {
    const request = new Request(origin + "/api/repos/" + params.repositoryId + "/" + target, {
      method, headers: { origin, cookie: "session=opaque", "content-type": input instanceof Uint8Array ? "image/png" : "application/json" },
      body: input instanceof Uint8Array ? input.slice() : JSON.stringify(input),
    });
    const result = await handle(request, { params: Promise.resolve(params) });
    expect(fixture).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
    expect(result.status).toBe(status);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.has("x-nutshell-provider")).toBe(false);
    expect(await result.json()).toEqual({ status: "unavailable" });
  });
});
