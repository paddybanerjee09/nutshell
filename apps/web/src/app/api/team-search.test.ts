import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as searchTasks } from "./repos/[repositoryId]/tasks/search/route";
import { POST as searchNotes } from "./repos/[repositoryId]/notes/search/route";

const services = vi.hoisted(() => ({ tasks: vi.fn(), notes: vi.fn(), config: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: services.config }));
vi.mock("@nutshell/server/team-tasks", () => ({ searchTeamTasks: services.tasks }));
vi.mock("@nutshell/server/team-notes", () => ({ searchTeamNotes: services.notes }));

const origin = "https://127.0.0.1:3443";
const context = { params: Promise.resolve({ repositoryId: "1001" }) };
const session = "s".repeat(43);

describe.each([
  { kind: "tasks", search: searchTasks, service: services.tasks },
  { kind: "notes", search: searchNotes, service: services.notes },
])("private $kind search endpoint", ({ kind, search, service }) => {
  const url = origin + "/api/repos/1001/" + kind + "/search";
  const input = { q: "Calendar", cursor: "opaque" };
  function request(body = JSON.stringify(input), suffix = "") {
    return new Request(url + suffix, { method: "POST", body, headers: {
      origin, "x-nutshell-session": session, "content-type": "application/json", "sec-fetch-site": "same-origin",
    } });
  }
  beforeEach(() => {
    vi.resetAllMocks();
    services.config.mockReturnValue({ mode: "live", deployment: "local", githubApp: {}, origin });
  });

  it("passes the original session and body and keeps authorized results private", async () => {
    const ready = { status: "ready", [kind]: [{ title: "Calendar" }], nextCursor: "next" };
    service.mockResolvedValue(ready);
    const req = request();
    const result = await search(req, context);
    expect(service).toHaveBeenCalledWith(req.headers, "1001", input);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(await result.json()).toEqual(ready);
  });

  it("denies foreign origins, missing session references and invalid scopes before reading the input", async () => {
    const cross = request();
    cross.headers.set("origin", "https://elsewhere.invalid");
    const stale = request();
    stale.headers.delete("x-nutshell-session");
    const scope = request();
    expect((await search(cross, context)).status).toBe(403);
    expect((await search(stale, context)).status).toBe(403);
    expect((await search(scope, { params: Promise.resolve({ repositoryId: "-1" }) })).status).toBe(404);
    expect([cross, stale, scope].some(req => req.bodyUsed)).toBe(false);
    expect(service).not.toHaveBeenCalled();
  });

  it("rejects URL filters, malformed and oversized payloads", async () => {
    expect((await search(request("{}", "?q=calendar"), context)).status).toBe(400);
    expect((await search(request("{"), context)).status).toBe(400);
    expect((await search(request("a".repeat(65537)), context)).status).toBe(413);
    expect(service).not.toHaveBeenCalled();
  });

  it("distinguishes changed access, invalid pages and transient failures without echoing content", async () => {
    service.mockResolvedValueOnce({ status: "forbidden" }).mockResolvedValueOnce({ status: "invalid" })
      .mockRejectedValueOnce(new Error("Calendar"));
    for (const status of [403, 400, 503]) {
      const response = await search(request(), context);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.text()).not.toContain("Calendar");
    }
  });
});
