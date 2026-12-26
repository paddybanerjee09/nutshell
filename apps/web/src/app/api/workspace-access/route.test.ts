import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { config, change } = vi.hoisted(() => ({ config: vi.fn(), change: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/runtime", () => ({ changeWorkspaceAccess: change }));

const origin = "https://nutshell.example.invalid";
const repositoryId = "12";
const githubId = "34";
const role = "member";
const id = "7a729868-ee2e-48c3-a7b2-15849eeaeb79";
const invite = { repositoryId, command: { action: "invite", githubId, role } };

function request(data: unknown = invite, source: string | null = origin, type = "application/json") {
  const headers = new Headers({ "Content-Type": type, "x-nutshell-session": "r".repeat(43) });
  if (source) headers.set("Origin", source);
  return new Request(origin + "/api/workspace-access", {
    method: "POST", headers, body: typeof data === "string" ? data : JSON.stringify(data),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({ mode: "live", origin, githubApp: {} });
});

it("rejects cross-origin, oversized, malformed and non-GitHub requests before runtime", async () => {
  const unbound = request();
  unbound.headers.delete("x-nutshell-session");
  expect((await POST(unbound)).status).toBe(403);
  expect((await POST(request(invite, null))).status).toBe(403);
  expect((await POST(request(invite, "https://foreign.invalid"))).status).toBe(403);
  expect((await POST(request(invite, origin, "text/plain"))).status).toBe(415);
  expect((await POST(request("x".repeat(513)))).status).toBe(413);
  expect((await POST(request("{"))).status).toBe(400);
  for (const mode of [{ mode: "local-alpha" }, { mode: "live", reviewMail: {} }, { mode: "live", smtp: {} }]) {
    config.mockReturnValue({ origin, ...mode });
    expect((await POST(request())).status).toBe(404);
  }
  expect(change).not.toHaveBeenCalled();
});

it("rejects forged authority, ambiguous identities, owner grants and unknown commands", async () => {
  for (const body of [
    { ...invite, repositoryId: "012" }, { ...invite, repositoryId: 12 }, { ...invite, userId: "owner" },
    ...[{ ...invite.command, role: "owner" }, { ...invite.command, githubId: "@handle" },
      { ...invite.command, admin: true }, { action: "role", githubId, role: "owner" }, { action: "accept", id, githubId },
      { action: "remove", githubId: "0" }, { action: "accept-transfer", id: "fake" }, { action: "disconnect" },
    ].map(command => ({ repositoryId, command })),
  ]) {
    expect((await POST(request(body))).status).toBe(400);
  }
  expect(change).not.toHaveBeenCalled();
});

it("forwards only validated commands with the original session and repository", async () => {
  change.mockResolvedValue({ status: "ok", private: "never return this" });
  for (const command of [
    invite.command, { action: "role", role: "viewer", githubId }, { action: "remove", githubId }, { action: "transfer", githubId },
    ...["accept", "decline", "revoke", "accept-transfer", "cancel-transfer"].map(action => ({ action, id })),
  ]) {
    const input = request({ repositoryId, command });
    const response = await POST(input);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "ok" });
    expect(change).toHaveBeenLastCalledWith(input.headers, repositoryId, command);
  }
});

it.each([["denied", 403], ["conflict", 409], ["expired", 410], ["unavailable", 503]] as const)(
  "keeps %s outcomes private", async (status, code) => {
    change.mockResolvedValue({ status });
    const response = await POST(request());
    expect(response.status).toBe(code);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status });
  },
);

it("withholds provider and session errors", async () => {
  change.mockRejectedValue(new Error("private details"));
  const response = await POST(request());
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ status: "unavailable" });
});
