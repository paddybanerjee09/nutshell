import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { config, change } = vi.hoisted(() => ({ config: vi.fn(), change: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/runtime", () => ({ changeGitHubConnection: change }));

const origin = "https://127.0.0.1:3443";
const context = { params: Promise.resolve({ repositoryId: "83" }) };
const disconnect = { action: "disconnect", connectionEpoch: 1 };
const reconnect = { action: "reconnect", installationId: 12, connectionEpoch: 2 };

function post(body: unknown, headers = {}, suffix = "") {
  return POST(new Request(origin + "/api/repos/83/connection" + suffix, {
    method: "POST", headers: { origin, "content-type": "application/json", "x-nutshell-session": "s".repeat(43), ...headers },
    body: JSON.stringify(body),
  }), context);
}

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({ mode: "live", origin, githubApp: {} });
});

it("requires a same-origin JSON confirmation with an exact connection and no client-supplied identity", async () => {
  expect((await post(disconnect, { origin: "https://example.com" })).status).toBe(403);
  expect((await post(disconnect, { "x-nutshell-session": "" })).status).toBe(403);
  expect((await post(reconnect, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await post(reconnect, {}, "?action=connect")).status).toBe(400);
  expect((await post(disconnect, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post({ ...disconnect, userId: "other" })).status).toBe(400);
  expect((await post({ action: "reconnect", installationId: 12 })).status).toBe(400);
  expect((await post({ ...reconnect, role: "x".repeat(512) })).status).toBe(413);
  config.mockReturnValue({ mode: "local-alpha", origin });
  expect((await post(disconnect)).status).toBe(404);
  expect(change).not.toHaveBeenCalled();
});

it("returns only confirmation or a private failure, including stale and unconfirmed requests", async () => {
  for (const [status, input] of [["disconnected", disconnect], ["connected", reconnect]] as const) {
    const success = { status, repositoryId: "83" };
    change.mockResolvedValueOnce(success);
    const result = await post(input);
    expect(change).toHaveBeenLastCalledWith(expect.any(Headers), "83", input);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual(success);
  }
  for (const [status, code] of [["conflict", 409], ["denied", 403], ["reauthorize", 401], ["unavailable", 503]] as const) {
    change.mockResolvedValueOnce({ status, repositoryId: "private" });
    const error = await post(reconnect);
    expect(error.status).toBe(code);
    expect(error.headers.get("cache-control")).toBe("private, no-store");
    expect(await error.json()).toEqual({ status: "unavailable" });
  }
  change.mockRejectedValueOnce(new Error("private"));
  expect((await post(disconnect)).status).toBe(503);
});
