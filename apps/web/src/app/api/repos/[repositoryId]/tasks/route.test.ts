import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, PATCH } from "./[taskId]/route";
import { GET, POST } from "./route";

const services = vi.hoisted(() => ({ config: vi.fn(), list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: services.config }));
vi.mock("@nutshell/server/team-tasks", async (importOriginal) => ({
  ...await importOriginal<typeof import("@nutshell/server/team-tasks")>(),
  listTeamTasks: services.list, createTeamTask: services.create, updateTeamTask: services.update, deleteTeamTask: services.remove,
}));

describe.each([
  { mode: "local-alpha", deployment: "local", origin: "http://127.0.0.1:3000" },
  { mode: "live", deployment: "local", origin: "https://127.0.0.1:3443", githubApp: {}, reviewMail: {} },
  { mode: "live", deployment: "hosted", origin: "https://example.invalid", githubApp: {} },
])("team task HTTP routes in $mode on $deployment", config => {
  const { origin } = config;
  const endpoint = origin + "/api/repos/1001/tasks";
  const repositoryId = "1001";
  const taskId = "0b945c41-122d-4a30-875b-831f028ce1bf";
  const params = { params: Promise.resolve({ repositoryId }) };
  const item = { params: Promise.resolve({ repositoryId, taskId }) };

  function mutation(method: string, body: unknown, options: { origin?: string; contentType?: string; raw?: boolean } = {}) {
    const url = method === "POST" ? endpoint : endpoint + "/" + taskId;
    return new Request(url, { method, headers: {
      origin: options.origin ?? origin, "content-type": options.contentType ?? "application/json", cookie: "test-session=1",
      ...(config.mode === "live" && { "x-nutshell-session": "x".repeat(43) }),
    }, body: options.raw ? String(body) : JSON.stringify(body) });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    services.config.mockReturnValue(config);
  });

  it.runIf(config.mode === "live")("rejects missing or malformed task view references before reading the body", async () => {
    const create = mutation("POST", { title: "Outdated" });
    create.headers.delete("x-nutshell-session");
    const update = mutation("PATCH", { version: 1, changes: { title: "Outdated" } });
    update.headers.set("x-nutshell-session", "x".repeat(42) + "!");
    const remove = mutation("DELETE", { version: 1 });
    remove.headers.append("x-nutshell-session", "x".repeat(43));
    const denied = await Promise.all([POST(create, params), PATCH(update, item), DELETE(remove, item)]);
    expect(denied.map(row => row.status)).toEqual([403, 403, 403]);
    expect([create, update, remove].every(row => !row.bodyUsed)).toBe(true);
    for (const service of [services.create, services.update, services.remove]) expect(service).not.toHaveBeenCalled();
  });

  it("returns current authorized list data with private cache control", async () => {
    const ready = { status: "ready", tasks: [], members: [{ id: "reader", name: "Reader" }], viewerId: "reader",
      ...(config.mode === "live" && { sessionRef: "x".repeat(43) }),
      canManage: false, entities: [], sourceRevision: null, truncated: false };
    services.list.mockResolvedValueOnce({ status: "unavailable" }).mockResolvedValueOnce(ready);
    expect((await GET(new Request(endpoint), params)).status).toBe(404);
    const response = await GET(new Request(endpoint, { headers: { cookie: "test-session=1" } }), params);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(ready);
    expect(services.list).toHaveBeenLastCalledWith(expect.any(Headers), repositoryId);
    expect(services.list.mock.calls[1]?.[0].get("cookie")).toBe("test-session=1");
  });

  it("forwards one valid task focus to the scoped list and rejects malformed or ambiguous selectors", async () => {
    for (const query of ["task=", "task=../other", "task=123", "task=" + taskId + "&task=" + taskId,
      "task=" + taskId + "&repositoryId=44", "focus=" + taskId]) {
      const invalid = await GET(new Request(endpoint + "?" + query), params);
      expect(invalid.status).toBe(400);
      expect(invalid.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(services.list).not.toHaveBeenCalled();
    const request = new Request(endpoint + "?task=" + taskId, { headers: { cookie: "test-session=1" } });
    services.list.mockResolvedValueOnce({ status: "ready", tasks: [{ id: taskId }] })
      .mockResolvedValueOnce({ status: "unavailable" }).mockRejectedValueOnce(new Error("private provider failure"));
    expect((await GET(request, params)).status).toBe(200);
    expect(services.list).toHaveBeenCalledWith(request.headers, repositoryId, taskId);
    expect((await GET(request, params)).status).toBe(404);
    const failure = await GET(request, params);
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({ status: "unavailable" });
  });

  it("rejects ambiguous repository identifiers and foreign reads before accessing task records", async () => {
    for (const repositoryId of ["01", "0", "+7", "1e2", "not-a-repo", "9007199254740992"]) {
      const route = { params: Promise.resolve({ repositoryId }) };
      expect((await GET(new Request(endpoint), route)).status).toBe(404);
      const write = mutation("POST", { title: "Review" });
      expect((await POST(write, route)).status).toBe(404);
      expect(write.bodyUsed).toBe(false);
    }
    expect((await GET(new Request(endpoint, { headers: { origin: "https://other.invalid" } }), params)).status).toBe(403);
    expect((await GET(new Request(endpoint, { headers: { "sec-fetch-site": "cross-site" } }), params)).status).toBe(403);
    expect(services.list).not.toHaveBeenCalled();
    expect(services.create).not.toHaveBeenCalled();
  });

  it("rejects cross-origin writes, invalid JSON, unsupported media, and oversized requests before data access", async () => {
    const body = { title: "Check the report" };
    const denied = await POST(mutation("POST", body, { origin: "https://untrusted.invalid" }), params);
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toBe("private, no-store");
    expect((await POST(mutation("POST", "{", { raw: true }), params)).status).toBe(400);
    expect((await PATCH(mutation("PATCH", { version: 1 }, { contentType: "text/plain" }), item)).status).toBe(415);
    expect((await DELETE(mutation("DELETE", { oversized: "x".repeat(65_536) }), item)).status).toBe(413);
    services.config.mockReturnValueOnce({ mode: "live", deployment: "hosted" });
    expect((await POST(mutation("POST", body), params)).status).toBe(404);
    expect(services.create).not.toHaveBeenCalled();
    expect(services.update).not.toHaveBeenCalled();
    expect(services.remove).not.toHaveBeenCalled();
  });

  it("passes date-only values and task data unchanged, mapping server validation and authority results", async () => {
    const original = { title: "Check the report", deadline: "2027-03-14", description: "  Retain original text.  " };
    const saved = { status: "created", task: { ...original, id: taskId, version: 1 } };
    services.create.mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ status: "forbidden" })
      .mockResolvedValueOnce({ status: "invalid", message: "Provide a valid task deadline." });
    const response = await POST(mutation("POST", original, { contentType: "application/json; charset=utf-8" }), params);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(saved);
    expect(services.create).toHaveBeenNthCalledWith(1, expect.any(Headers), repositoryId, original);
    expect((await POST(mutation("POST", { ...original, assigneeId: "other" }), params)).status).toBe(403);
    const invalid = await POST(mutation("POST", { ...original, deadline: "2027-03-14T00:00:00Z" }), params);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ status: "invalid", message: "Provide a valid task deadline." });
  });

  it("rejects malformed task IDs and preserves optimistic conflicts for edits and deletes", async () => {
    const malformed = { params: Promise.resolve({ repositoryId, taskId: "../another-task" }) };
    expect((await PATCH(mutation("PATCH", { version: 1 }), malformed)).status).toBe(400);
    expect(services.update).not.toHaveBeenCalled();

    const attempted = { version: 1, changes: { description: "  My draft stays here.  ", deadline: "2027-03-14" } };
    const task = { id: taskId, version: 2, description: "Stored text", deadline: "2027-03-15" };
    const conflict = { status: "conflict", reason: "version", task, attempted };
    services.update.mockResolvedValueOnce(conflict);
    const edit = await PATCH(mutation("PATCH", attempted), item);
    expect(edit.status).toBe(409);
    expect(edit.headers.get("cache-control")).toBe("private, no-store");
    expect(await edit.json()).toEqual(conflict);
    expect(services.update).toHaveBeenCalledWith(expect.any(Headers), repositoryId, taskId, attempted);

    const staleDelete = { status: "conflict", reason: "version", task, attempted: { version: 1 } };
    services.remove.mockResolvedValueOnce(staleDelete).mockResolvedValueOnce({ status: "deleted" });
    const removed = await DELETE(mutation("DELETE", { version: 1 }), item);
    expect(removed.status).toBe(409);
    expect(await removed.json()).toEqual(staleDelete);
    expect((await DELETE(mutation("DELETE", { version: 2 }), item)).status).toBe(200);
    expect(services.remove).toHaveBeenLastCalledWith(expect.any(Headers), repositoryId, taskId, { version: 2 });
  });
});
