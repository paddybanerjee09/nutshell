import { beforeEach, expect, it, vi } from "vitest";
import { GET, POST, PATCH } from "./route";
import { GET as read, POST as propose } from "../markdown-proposal/route";

const { settings, run } = vi.hoisted(() => ({ settings: vi.fn(), run: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: settings }));
vi.mock("@nutshell/server/runtime", () => ({ withGitHubEditor: run }));

const origin = "https://127.0.0.1:3443";
const url = origin + "/api/repos/83/markdown";
const context = { params: Promise.resolve({ repositoryId: "83" }) };
const path = "nutshell-vault/features/calendar/CONTEXT.md";
const session = "s".repeat(43);
const sourceRevision = "e".repeat(40);
const save = { path, sourceRevision, version: 1, markdown: "Private" };

function request(body?: unknown, headers = {}, suffix = "") {
  return new Request(url + suffix, {
    method: body ? "POST" : "GET", headers: { origin, "x-nutshell-session": session, "content-type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  settings.mockReturnValue({ mode: "live", origin, githubApp: {} });
});

it("blocks ambiguous reads, sessionless reads, malformed writes and fixture deployments", async () => {
  for (const suffix of ["?path=a&path=b", "?user=other", "?path=nutshell-vault/_INDEX.md"]) {
    expect((await GET(request(undefined, {}, suffix), context)).status).toBe(400);
  }
  expect((await GET(request(undefined, { "x-nutshell-session": "" }), context)).status).toBe(404);
  expect((await read(request(), context)).status).toBe(400);
  expect((await PATCH(request(save, { origin: "https://example.org" }), context)).status).toBe(403);
  expect((await PATCH(request(save, { "content-type": "text/plain" }), context)).status).toBe(415);
  expect((await PATCH(request({ ...save, userId: "other" }), context)).status).toBe(400);
  expect((await POST(request({ path, title: "x".repeat(8192), sourceRevision }), context)).status).toBe(413);
  for (const action of ["merge", "propose"]) {
    expect((await propose(request({ action, path, sourceRevision, expectedHead: null, version: 1 }), context)).status).toBe(400);
  }
  settings.mockReturnValue({ mode: "local-alpha", origin });
  expect((await GET(request(), context)).status).toBe(404);
  expect(run).not.toHaveBeenCalled();
});

it("keeps version conflicts and invalid candidates private and reports failures without diagnostics", async () => {
  run.mockResolvedValueOnce({ status: "conflict", draft: save, source: "Original" })
    .mockResolvedValueOnce({ status: "invalid_candidate", issues: [] })
    .mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("Private text"));
  const conflict = await PATCH(request(save), context);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ draft: save, source: "Original" });
  expect(conflict.headers.get("cache-control")).toBe("private, no-store");
  const invalid = await propose(request({ path, action: "preview", version: 1, expectedHead: null, sourceRevision }), context);
  expect(invalid.status).toBe(422);
  for (const status of [404, 503]) {
    const result = await GET(request(), context);
    expect(result.status).toBe(status);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toEqual({ status: "unavailable" });
  }
});
