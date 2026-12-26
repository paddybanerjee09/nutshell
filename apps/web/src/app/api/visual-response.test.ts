import { generateKeyPairSync, randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as agents, POST as manage } from "./repos/[repositoryId]/agents/route";
import { POST as upload } from "./repos/[repositoryId]/evidence/route";
import { GET as image } from "./repos/[repositoryId]/evidence/[assetId]/route";
import { GET as history } from "./repos/[repositoryId]/history/route";
import { GET as note } from "./repos/[repositoryId]/history/[changeId]/route";
import { GET as review } from "./repos/[repositoryId]/visual-review/route";

const { live, fixture } = vi.hoisted(() => ({
  live: {
    getVisualHistory: vi.fn(), getOriginalMemory: vi.fn(), getEvidenceImage: vi.fn(), getVisualReview: vi.fn(),
    listAgents: vi.fn(), manageAgent: vi.fn(), uploadEvidence: vi.fn(),
  },
  fixture: vi.fn(),
}));
vi.mock("@nutshell/server/visual-history", () => live);
vi.mock("@nutshell/server/fixture-history", () => ({ readFixtureProductHistory: fixture, readFixtureHistoryMemory: fixture }));

const origin = "https://127.0.0.1:3443";
const repositoryId = "8123";
const changeId = "calendar-grid";
const id = "7a729868-ee2e-48c3-a7b2-15849eeaeb79";
const assetId = "asset_" + id;
const context = { params: Promise.resolve({ repositoryId, changeId, assetId }) };
const base = origin + "/api/repos/" + repositoryId + "/";
const path = "nutshell-vault/features/Calendar grid.md";
const noteRoute = "history/" + changeId + "?path=" + encodeURIComponent(path);
const token = "nsa_" + "x".repeat(43);
const authorization = "Bearer " + token;
const cookie = "session=controlled";
const agentHeaders = { "x-nutshell-session": "r".repeat(43) };
const issue = { action: "issue", name: "Calendar upkeep", days: 7 };
const capture = {
  entity_id: "calendar", source_revision: "a".repeat(40), source_digest: "b".repeat(64), route: "/calendar",
  state: "month", viewport: { width: 800, height: 600 }, environment: "controlled", captured_at: "2026-12-25T10:30:00Z", method: "browser",
};
const submission = { capture, repository: "review-org/review-project", mimeType: "image/png", content: "iVBORw==" };
const evidence = { ...capture, kind: "screenshot", agent_id: id, asset_id: assetId, capture_ref: "capture_" + id, sha256: "c".repeat(64) };

// Exercise the normal config checks with ephemeral settings. Only the provider services are substituted.
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
beforeEach(() => {
  vi.resetAllMocks();
  const env = {
    NUTSHELL_WEB_TARGET: "live", NUTSHELL_MODE: "live", NUTSHELL_DEPLOYMENT: "local", NUTSHELL_VERIFY: "0",
    NUTSHELL_ACCOUNT_REVIEW: undefined, NUTSHELL_LINKED_REVIEW: undefined, NUTSHELL_ORIGIN: origin,
    DATABASE_URL: "postgresql://test@127.0.0.1:55441/isolated_visual_test", BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GITHUB_APP_ID: "7111", GITHUB_APP_CLIENT_ID: "Iv1.controlled", GITHUB_APP_PRIVATE_KEY: key,
    GITHUB_APP_CLIENT_SECRET: randomBytes(32).toString("hex"), GITHUB_APP_WEBHOOK_SECRET: randomBytes(32).toString("hex"),
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  expect(fixture).not.toHaveBeenCalled();
});

function read(route: string) {
  return new Request(base + route, { headers: { cookie, ...(route.startsWith("agents") && agentHeaders) } });
}

function post(route: "agents" | "evidence", body: BodyInit, headers: Record<string, string>) {
  return new Request(base + route, { method: "POST", body, headers: {
    "content-type": "application/json; charset=utf-8", ...(route === "agents" && agentHeaders), ...headers,
  } });
}

function privateResponse(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}

async function result(response: Response, data: unknown) {
  privateResponse(response, 200);
  expect(response.headers.get("x-nutshell-provider")).toBe("github");
  expect(await response.json()).toEqual(data);
}

async function denial(response: Response, status: number) {
  privateResponse(response, status);
  expect(response.headers.has("x-nutshell-provider")).toBe(false);
  expect(await response.json()).toEqual({ status: "unavailable" });
}

it("requires a private same-site review request for one exact pull number", async () => {
  const request = (query: string) => new Request(base + "visual-review?" + query, { headers: agentHeaders });
  for (const query of ["pull=0", "pull=-3", "pull=1.1", "pull=1&pull=2", "pull=1&repo=a", "pull=9007199254740992"]) {
    await denial(await review(request(query), context), 404);
  }
  await denial(await review(read("visual-review?pull=82"), context), 404);
  const foreign = request("pull=82");
  foreign.headers.set("origin", "https://elsewhere.invalid");
  await denial(await review(foreign, context), 403);
  expect(live.getVisualReview).not.toHaveBeenCalled();
  const valid = request("pull=82");
  live.getVisualReview.mockResolvedValueOnce({ proposals: [] }).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("private"));
  await result(await review(valid, context), { proposals: [] });
  expect(live.getVisualReview).toHaveBeenCalledWith(valid.headers, repositoryId, 82);
  await denial(await review(valid, context), 404);
  await denial(await review(valid, context), 503);
});

it("uses the linked session and the exact repository, entity, cursor and original note", async () => {
  const page = { entries: [{ id: changeId }], truncated: true };
  const source = { path, sourceRevision: "d".repeat(40), markdown: "# Calendar" };
  live.getVisualHistory.mockResolvedValue(page);
  live.getOriginalMemory.mockResolvedValue(source);
  const query = read("history?entity=calendar&before=calendar-layout");
  await result(await history(query, context), page);
  expect(live.getVisualHistory).toHaveBeenCalledWith(query.headers, repositoryId, "calendar-layout", "calendar");
  const request = read(noteRoute);
  await result(await note(request, context), source);
  expect(live.getOriginalMemory).toHaveBeenCalledWith(request.headers, repositoryId, changeId, path);
  for (const route of ["history/" + changeId, noteRoute + "&path=other"]) await denial(await note(read(route), context), 404);
  expect(live.getOriginalMemory).toHaveBeenCalledOnce();
});

it("requires a workspace reference for both the agent inventory and credential changes", async () => {
  const list = read("agents");
  list.headers.delete("x-nutshell-session");
  await denial(await agents(list, context), 404);
  const request = post("agents", JSON.stringify(issue), { origin, cookie, "x-nutshell-session": "invalid" });
  await denial(await manage(request, context), 403);
  expect(live.listAgents).not.toHaveBeenCalled();
  expect(live.manageAgent).not.toHaveBeenCalled();
});

it("returns only authorized image bytes with private sandboxed delivery", async () => {
  const bytes = Buffer.from([137, 80, 78, 71]);
  live.getEvidenceImage.mockResolvedValue({ mimeType: "image/png", bytes, storageKey: "unpublished" });
  const request = read("evidence/" + assetId);
  const response = await image(request, context);
  privateResponse(response, 200);
  expect(live.getEvidenceImage).toHaveBeenCalledWith(request.headers, repositoryId, assetId, "original");
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("content-length")).toBe(String(bytes.length));
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
});

it("serves only the fixed preview size through the same private image service", async () => {
  const bytes = Buffer.from("controlled-preview");
  const route = "evidence/" + assetId;
  for (const query of ["size=", "size=600", "size=thumbnail&size=thumbnail", "size=thumbnail&width=1", "url=external"]) {
    await denial(await image(read(route + "?" + query), context), 404);
  }
  const foreign = read(route + "?size=thumbnail");
  foreign.headers.set("sec-fetch-site", "cross-site");
  await denial(await image(foreign, context), 403);
  expect(live.getEvidenceImage).not.toHaveBeenCalled();
  live.getEvidenceImage.mockResolvedValueOnce({ mimeType: "image/webp", bytes });
  const request = read(route + "?size=thumbnail");
  const response = await image(request, context);
  privateResponse(response, 200);
  expect(live.getEvidenceImage).toHaveBeenCalledWith(request.headers, repositoryId, assetId, "thumbnail");
  expect(response.headers.get("content-type")).toBe("image/webp");
  expect(response.headers.get("content-length")).toBe(String(bytes.length));
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  live.getEvidenceImage.mockResolvedValueOnce(null);
  await denial(await image(request, context), 404);
  expect(live.getEvidenceImage).toHaveBeenCalledTimes(2);
});

it("forwards same-origin credential and pending-image commands with the current session", async () => {
  const listing = { agents: [{ id, name: issue.name }], pending: [evidence] };
  live.listAgents.mockResolvedValue(listing);
  const query = read("agents");
  await result(await agents(query, context), listing);
  expect(live.listAgents).toHaveBeenCalledWith(query.headers, repositoryId, undefined);
  for (const command of [issue, { action: "revoke", id }, { action: "discard", assetId }]) {
    const request = post("agents", JSON.stringify(command), { origin, cookie });
    const answer = command.action === "issue" ? { id, token } : { status: "ok" };
    live.manageAgent.mockResolvedValueOnce(answer);
    await result(await manage(request, context), answer);
    expect(live.manageAgent).toHaveBeenLastCalledWith(request.headers, repositoryId, command);
  }
});

it("forwards one bounded inventory cursor and withholds invalid or expired pages", async () => {
  const cursor = "cursor_value." + "b".repeat(43);
  const page = { agents: [], pending: [evidence], next: cursor };
  live.listAgents.mockResolvedValueOnce(page).mockResolvedValueOnce(null);
  const request = read("agents?cursor=" + encodeURIComponent(cursor));
  await result(await agents(request, context), page);
  expect(live.listAgents).toHaveBeenCalledWith(request.headers, repositoryId, cursor);
  await denial(await agents(request, context), 404);
  for (const query of ["cursor=", "cursor=a&cursor=b", "cursor=a&owner=1", "unknown=0", "cursor=" + "a".repeat(513)]) {
    await denial(await agents(read("agents?" + query), context), 404);
  }
  expect(live.listAgents).toHaveBeenCalledTimes(2);
});

it("rejects missing or foreign origins and bounds owner requests before the service", async () => {
  for (const from of ["", "null", "https://other.invalid"]) {
    const request = post("agents", JSON.stringify(issue), from ? { cookie, origin: from } : { cookie });
    await denial(await manage(request, context), 403);
  }
  await denial(await manage(post("agents", "{}", { origin, "content-type": "text/plain" }), context), 415);
  await denial(await manage(post("agents", "{", { origin }), context), 400);
  await denial(await manage(post("agents", new Uint8Array([34, 255, 34]), { origin }), context), 400);
  await denial(await manage(post("agents", "{}", { origin, "content-length": "513" }), context), 413);
  await denial(await manage(post("agents", "é".repeat(257), { origin, "content-length": "1" }), context), 413);
  expect(live.manageAgent).not.toHaveBeenCalled();
});

it("keeps bearer uploads separate from all browser sessions and accepts a bounded JSON request", async () => {
  const payload = JSON.stringify(submission);
  const rejected: Record<string, string>[] = [
    { authorization: "" }, { authorization: authorization.slice(0, -1) }, { authorization, cookie },
    { authorization, origin }, { authorization, origin: "https://other.invalid" },
  ];
  for (const headers of rejected) {
    await denial(await upload(post("evidence", payload, headers), context), 403);
  }
  await denial(await upload(post("evidence", payload, { authorization, "content-type": "image/png" }), context), 415);
  await denial(await upload(post("evidence", payload, { authorization, "content-length": "11193005" }), context), 413);
  await denial(await upload(post("evidence", new Uint8Array(11_193_005), { authorization }), context), 413);
  expect(live.uploadEvidence).not.toHaveBeenCalled();
  live.uploadEvidence.mockResolvedValue(evidence);
  await result(await upload(post("evidence", payload, { authorization }), context), { status: "ready", evidence });
  expect(live.uploadEvidence).toHaveBeenCalledWith(repositoryId, token, submission);
});

it("limits simultaneous uploads and releases slots even after a failure", async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let count = 0;
  live.uploadEvidence.mockImplementation(async () => {
    if (++count === 3) started.resolve();
    await finish.promise;
    throw new Error("Controlled failure");
  });
  const send = () => upload(post("evidence", JSON.stringify(submission), { authorization }), context);
  const active = [send(), send(), send()];
  await started.promise;
  try {
    await denial(await send(), 429);
    expect(live.uploadEvidence).toHaveBeenCalledTimes(3);
  } finally {
    finish.resolve();
  }
  for (const pending of active) await denial(await pending, 503);
  live.uploadEvidence.mockResolvedValueOnce(evidence);
  await result(await send(), { status: "ready", evidence });
});

const requests = [
  ["history", () => history(read("history"), context), 404],
  ["original note", () => note(read(noteRoute), context), 404],
  ["image", () => image(read("evidence/" + assetId), context), 404],
  ["thumbnail", () => image(read("evidence/" + assetId + "?size=thumbnail"), context), 404],
  ["agent list", () => agents(read("agents"), context), 404],
  ["agent mutation", () => manage(post("agents", JSON.stringify(issue), { origin, cookie }), context), 404],
  ["agent upload", () => upload(post("evidence", JSON.stringify(submission), { authorization }), context), 403],
] as const;

it.each(requests)("withholds %s after access loss, service failure or invalid configuration", async (_, send, denied) => {
  for (const service of Object.values(live)) service.mockResolvedValue(null);
  await denial(await send(), denied);
  for (const service of Object.values(live)) service.mockRejectedValue(new Error("Private provider data " + token));
  await denial(await send(), 503);
  vi.clearAllMocks();
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", undefined);
  await denial(await send(), 503);
  for (const service of Object.values(live)) expect(service).not.toHaveBeenCalled();
});
