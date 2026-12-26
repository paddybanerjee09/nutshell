import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const { config, inbox, count, change } = vi.hoisted(() => ({
  config: vi.fn(), inbox: vi.fn(), count: vi.fn(), change: vi.fn(),
}));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/task-notifications", () => ({
  getTaskInbox: inbox, countUnreadTasks: count, changeTaskInbox: change,
}));

const origin = "https://127.0.0.1:3443";
const endpoint = origin + "/api/repos/71/notifications";
const params = { params: Promise.resolve({ repositoryId: "71" }) };
const session = "a".repeat(43);
const id = "8b2dca24-7f58-4056-8800-81e10df37f5c";
const action = { action: "read", id };
function post(input: unknown = action, headers: Record<string, string> = {}, url = endpoint) {
  return new Request(url, {
    method: "POST", headers: { origin, "Content-Type": "application/json", "x-nutshell-session": session, ...headers },
    body: JSON.stringify(input),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({ mode: "live", githubApp: {}, origin });
});

describe("private notification endpoint", () => {
  it("reads only the requested repository, count or cursor and never acknowledges on read", async () => {
    const first = new Request(endpoint);
    const page = new Request(endpoint + "?before=" + id);
    inbox.mockResolvedValue({ entries: [], unread: 0 });
    count.mockResolvedValue(0);
    for (const request of [first, page, new Request(endpoint + "?count=1")]) {
      const result = await GET(request, params);
      expect(result.headers.get("cache-control")).toBe("private, no-store");
      expect(result.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(await result.json()).toEqual(request === first || request === page ? { entries: [], unread: 0 } : { unread: 0 });
    }
    expect(inbox).toHaveBeenNthCalledWith(1, first.headers, "71");
    expect(inbox).toHaveBeenNthCalledWith(2, page.headers, "71", id);
    expect(count).toHaveBeenCalledExactlyOnceWith(expect.any(Headers), "71");
    expect(change).not.toHaveBeenCalled();
  });

  it("rejects ambiguous selectors, invalid provider modes and foreign requests before accessing any records", async () => {
    for (const query of ["?count=2", "?before=", "?before=../other", "?count=1&before=x", "?before=a&before=b", "?who=123"]) {
      expect((await GET(new Request(endpoint + query), params)).status).toBe(400);
    }
    expect((await GET(new Request(endpoint), { params: Promise.resolve({ repositoryId: "071" }) })).status).toBe(404);
    for (const [key, value] of [["origin", "https://remote.invalid"], ["sec-fetch-site", "cross-site"], ["host", "remote.invalid"]] as const) {
      const headers = { [key]: value };
      expect((await GET(new Request(endpoint, { headers }), params)).status).toBe(403);
      expect((await POST(post(action, headers), params)).status).toBe(403);
    }
    for (const mode of ["local-alpha", "live"]) {
      config.mockReturnValue({ origin, mode });
      expect((await GET(new Request(endpoint + "?count=1"), params)).status).toBe(404);
      expect((await POST(post(), params)).status).toBe(404);
    }
    expect(inbox).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it("requires bounded, exact commands and a session reference before dispatching", async () => {
    expect((await POST(post(action, { "x-nutshell-session": "" }), params)).status).toBe(403);
    expect((await POST(post(action, { "Content-Type": "text/plain" }), params)).status).toBe(415);
    expect((await POST(post("A".repeat(600)), params)).status).toBe(413);
    expect((await POST(post(action, {}, endpoint + "?count=1"), params)).status).toBe(400);
    for (const input of [{ ...action, userId: "another" }, { action: "preferences" }, { action: "read-all", id }]) {
      expect((await POST(post(input), params)).status).toBe(400);
    }
    expect(change).not.toHaveBeenCalled();
    change.mockResolvedValue("ok");
    for (const command of [action, { action: "retry", id }, { action: "read-all" }, { action: "preferences", email: false, reminders: true }]) {
      const request = post(command);
      const response = await POST(request, params);
      expect(await response.json()).toEqual({ status: "ok" });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(change).toHaveBeenLastCalledWith(request.headers, "71", command);
    }
  });

  it("withholds details on lost access, superseded jobs and provider errors", async () => {
    inbox.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("private details"));
    count.mockResolvedValueOnce(null);
    change.mockResolvedValueOnce("denied").mockResolvedValueOnce("conflict").mockRejectedValueOnce(new Error("private details"));
    const results = [
      await GET(new Request(endpoint), params), await GET(new Request(endpoint), params), await GET(new Request(endpoint + "?count=1"), params),
      await POST(post(), params), await POST(post(), params), await POST(post(), params),
    ];
    expect(results.map(result => result.status)).toEqual([404, 503, 404, 403, 409, 503]);
    for (const result of results) {
      expect(await result.json()).toEqual({ status: "unavailable" });
      expect(result.headers.get("cache-control")).toBe("private, no-store");
    }
  });
});
