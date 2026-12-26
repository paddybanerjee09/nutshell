import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const { config, change, read } = vi.hoisted(() => ({ config: vi.fn(), change: vi.fn(), read: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/messaging", () => ({ getBoard: read, changeBoard: change }));
const origin = "https://127.0.0.1:3443";
const url = origin + "/api/repos/71/messages";
const room = randomUUID();
const params = { params: Promise.resolve({ repositoryId: "71" }) };
const send = { action: "send", roomId: room, body: "A private message.", nonce: randomUUID() };
function post(data: unknown = send, options = {}, query = "") {
  return new Request(url + query, {
    method: "POST", body: JSON.stringify(data),
    headers: { origin, "content-type": "application/json", "x-nutshell-session": "a".repeat(43), ...options },
  });
}
async function unavailable(result: Response, status: number) {
  expect(result.status).toBe(status);
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  expect(result.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(await result.json()).toEqual({ status: "unavailable" });
}

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({ mode: "live", origin, githubApp: {} });
});

it("reads an authorized page only, with no implicit read receipt", async () => {
  const request = new Request(url + "?room=" + room + "&before=20");
  read.mockResolvedValueOnce({ messages: [] });
  const result = await GET(request, params);
  expect(await result.json()).toEqual({ messages: [] });
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  expect(read).toHaveBeenCalledWith(request.headers, "71", room, 20);
  expect(change).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("private invite"));
  await unavailable(await GET(request, params), 404);
  await unavailable(await GET(request, params), 503);
});

it("withholds data on ambiguous page, account, provider and origin requests", async () => {
  for (const suffix of ["?room=" + room + "&room=" + room, "?before=2", "?room=bad", "?person=other"]) {
    await unavailable(await GET(new Request(url + suffix), params), 400);
  }
  for (const [key, value] of [["origin", "https://other.test"], ["host", "other.test"], ["sec-fetch-site", "cross-site"]] as const) {
    await unavailable(await GET(new Request(url, { headers: { [key]: value } }), params), 403);
  }
  for (const mode of ["local-alpha", "live"]) {
    config.mockReturnValue({ mode, origin });
    await unavailable(await GET(new Request(url), params), 404);
    await unavailable(await POST(post(), params), 404);
  }
  expect(read).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
});

it("rejects unbound, oversized and forged writes before the service", async () => {
  for (const headers of [{ origin: "" }, { "x-nutshell-session": "" }, { "sec-fetch-site": "none" }]) {
    await unavailable(await POST(post(send, headers), params), 403);
  }
  await unavailable(await POST(post(send, { "content-type": "text/plain" }), params), 415);
  await unavailable(await POST(post({ ...send, authorId: "owner" }), params), 400);
  await unavailable(await POST(post({ ...send, body: "雪".repeat(5500) }), params), 413);
  await unavailable(await POST(post(send, {}, "?room=" + room), params), 400);
  expect(change).not.toHaveBeenCalled();
});

it("never reflects private messages or actor details in command responses", async () => {
  const input = post();
  change.mockResolvedValueOnce({ status: "ok", ...send, token: "secret" });
  const result = await POST(input, params);
  expect(change).toHaveBeenCalledWith(input.headers, "71", send);
  expect(await result.json()).toEqual({ status: "ok", roomId: room });
  for (const [status, code] of [["denied", 403], ["unavailable", 404], ["conflict", 409], ["limited", 429]] as const) {
    change.mockResolvedValueOnce({ status, details: send });
    await unavailable(await POST(post(), params), code);
  }
  change.mockRejectedValueOnce(new Error("private message"));
  await unavailable(await POST(post(), params), 503);
});
