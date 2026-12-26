import { beforeEach, expect, it, vi } from "vitest";
import { personalDownloadFormat } from "@nutshell/core/personal-download";
import { POST as account } from "./account/download/route";
import { POST as team } from "./repos/[repositoryId]/download/route";

const { config, download } = vi.hoisted(() => ({ config: vi.fn(), download: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/runtime", () => ({ getPersonalDownload: download }));

const origin = "https://127.0.0.1:3443";
const params = { params: Promise.resolve({ repositoryId: "1001" }) };
const time = "2026-01-02T03:04:05.000Z";
const base = { format: personalDownloadFormat, exportedAt: time };
const sessions = [{ browser: "Firefox", current: true, createdAt: time, expiresAt: time }];
const person = { name: "Reviewer", email: null, githubLinked: false, githubId: null, sessions, sessionsTruncated: false,
  timeZone: "UTC", createdAt: time, updatedAt: time };
const profile = { ...base, kind: "account", records: [person] };
const notes = { ...base, kind: "notes", repository: "team/app", records: [] };
const live = { mode: "live", origin, reviewMail: {}, githubApp: {} };

function post(kind: string, extra = {}, query = "") {
  const url = origin + (kind === "account" ? "/api/account" : "/api/repos/1001") + "/download" + query;
  return new Request(url, { method: "POST", headers: {
    origin, "x-nutshell-session": "s".repeat(43), "content-type": "application/json", "sec-fetch-site": "same-origin",
  }, body: JSON.stringify({ kind, ...extra }) });
}

async function failure(response: Response, code: number) {
  expect(response.status).toBe(code);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ status: "unavailable" });
}

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue(live);
});

it("serves only the requested private shape with the initiating session", async () => {
  const personal = post("account");
  const workspace = post("notes", { cursor: "next" });
  download.mockResolvedValueOnce(profile).mockResolvedValueOnce(notes);
  const first = await account(personal);
  const second = await team(workspace, params);
  for (const response of [first, second]) {
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.has("set-cookie")).toBe(false);
  }
  expect(await first.json()).toEqual(profile);
  expect(await second.json()).toEqual(notes);
  expect(download).toHaveBeenCalledWith(personal.headers, { kind: "account" }, undefined);
  expect(download).toHaveBeenCalledWith(workspace.headers, { kind: "notes", cursor: "next" }, "1001");
});

it("rejects fixture entry, unbound sessions and foreign or malformed origins before parsing content", async () => {
  for (const send of [account, (request: Request) => team(request, params)]) {
    config.mockReturnValueOnce({ ...live, mode: "local-alpha" });
    await failure(await send(post("account")), 404);
    for (const [name, value] of [["host", "elsewhere.invalid"], ["origin", "https://foreign.invalid"],
      ["sec-fetch-site", "cross-site"], ["x-nutshell-session", "invalid"]] as const) {
      const req = post("account");
      req.headers.set(name, value);
      await failure(await send(req), 403);
      expect(req.bodyUsed).toBe(false);
    }
  }
  config.mockReturnValueOnce({ mode: "live", origin, reviewMail: {} });
  await failure(await team(post("tasks"), params), 404);
  expect(download).not.toHaveBeenCalled();
});

it("refuses cross-scope inputs, target overrides and oversized bodies", async () => {
  await failure(await account(post("notes")), 400);
  await failure(await team(post("account"), params), 400);
  await failure(await account(post("account", { userId: "other" })), 400);
  await failure(await team(post("messages"), params), 400);
  await failure(await team(post("tasks", {}, "?repositoryId=2"), params), 400);
  await failure(await team(post("notes", { cursor: "x".repeat(1025) }), params), 413);
  expect(download).not.toHaveBeenCalled();
});

it("withholds unknown fields, mismatched records and failure details", async () => {
  for (const result of [notes, { ...profile, records: [{ ...person, sessions: [{ ...sessions[0], ref: "private" }] }] }]) {
    download.mockResolvedValueOnce(result);
    await failure(await account(post("account")), 503);
  }
  download.mockResolvedValueOnce(null).mockResolvedValueOnce("limited").mockRejectedValueOnce(new Error("private"));
  for (const code of [404, 429, 503]) await failure(await team(post("notes"), params), code);
});
