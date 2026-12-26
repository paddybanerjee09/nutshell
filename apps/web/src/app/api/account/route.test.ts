import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { config, update } = vi.hoisted(() => ({ config: vi.fn(), update: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/runtime", () => ({ updateAccountControls: update }));

const origin = "https://127.0.0.1:3443";
const enabled = { mode: "live", deployment: "local", origin, reviewMail: {} };
const ref = "a".repeat(43);
const profile = { action: "profile", name: "River", timeZone: "UTC" };
const session = { ref, current: true, createdAt: "2026-12-01T09:00:00Z", expiresAt: "2026-12-08T09:00:00Z", browser: "Firefox" };
const account = { name: "River", email: "river@example.test", timeZone: "UTC", linked: true, githubId: "8123",
  googleLinked: false, passwordSet: true, unlinkBlock: null, leaveCount: 1, sessions: [session], truncated: false };

function request(body: unknown = profile, query = "") {
  return new Request(origin + "/api/account" + query, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3443", "sec-fetch-site": "same-origin", "x-nutshell-session": ref,
      cookie: "test-session=private", "content-type": "application/json; charset=utf-8" },
    body: body instanceof Uint8Array ? new Uint8Array(body) : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function expectStatus(response: Response, code: number, status: string) {
  expect(response.status).toBe(code);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(await response.json()).toEqual({ status });
}

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue(enabled);
});

it("disables account controls without email authentication before parsing input", async () => {
  for (const modes of [
    { mode: "local-alpha", deployment: "local", reviewMail: {} },
    { mode: "local-alpha", deployment: "local", smtp: {} },
    { mode: "live", githubApp: {} },
    { mode: "live" },
  ]) {
    config.mockReturnValueOnce({ origin, ...modes });
    const input = request();
    await expectStatus(await POST(input), 404, "unavailable");
    expect(input.bodyUsed).toBe(false);
  }
  config.mockImplementationOnce(() => { throw new Error("private configuration error"); });
  await expectStatus(await POST(request()), 503, "unavailable");
  expect(update).not.toHaveBeenCalled();
});

it("accepts a session-bound verification request in external mail mode", async () => {
  config.mockReturnValue({ mode: "live", origin, smtp: { password: "private" }, githubApp: {} });
  const command = { action: "send-link", email: "river@example.test" };
  const input = request(command);
  update.mockResolvedValue({ status: "sent", provider: "private" });
  await expectStatus(await POST(input), 200, "sent");
  expect(update).toHaveBeenCalledWith(input.headers, command);
  const foreign = request(command);
  foreign.headers.set("origin", "https://unrelated.invalid");
  await expectStatus(await POST(foreign), 403, "denied");
  expect(update).toHaveBeenCalledOnce();
});

it("denies missing or foreign origins, different hosts and cross-site requests", async () => {
  for (const [header, value] of [
    ["origin", ""], ["origin", "null"], ["origin", "https://other.invalid"],
    ["origin", "https://127.0.0.1:3444"], ["host", "other.invalid"], ["sec-fetch-site", "cross-site"],
    ["sec-fetch-site", "same-site"], ["sec-fetch-site", "none"], ["x-nutshell-session", ""], ["x-nutshell-session", "invalid"],
  ] as const) {
    const input = request();
    if (value) input.headers.set(header, value);
    else input.headers.delete(header);
    await expectStatus(await POST(input), 403, "denied");
    expect(input.bodyUsed).toBe(false);
  }
  expect(update).not.toHaveBeenCalled();
});

it("limits declared and streamed bytes and rejects query parameters, malformed UTF-8, JSON and media types", async () => {
  const declared = request();
  declared.headers.set("content-length", "4097");
  await expectStatus(await POST(declared), 413, "invalid");
  expect(declared.bodyUsed).toBe(false);
  await expectStatus(await POST(request("雪".repeat(1366))), 413, "invalid");
  await expectStatus(await POST(request(profile, "?token=secret")), 400, "invalid");
  await expectStatus(await POST(request(Uint8Array.of(0xc3, 0x28))), 400, "invalid");
  await expectStatus(await POST(request("{")), 400, "invalid");
  const form = request();
  form.headers.set("content-type", "application/x-www-form-urlencoded");
  await expectStatus(await POST(form), 415, "invalid");
  expect(update).not.toHaveBeenCalled();
});

it("refuses forged account fields, private aliases, invalid tokens and unsafe session handles", async () => {
  for (const input of [
    null, [], { ...profile, userId: "someone" }, { ...profile, emailVerified: true }, { ...profile, name: "x\u202Ey" },
    { ...profile, name: " " }, { ...profile, timeZone: "not-a-zone" }, { action: "delete-account" },
    { action: "send-link", email: "someone@GITHUB.NUTSHELL.INVALID" },
    { action: "verify-email", token: "short" },
    { action: "revoke-session", ref: "../session" }, { action: "revoke-others", includeCurrent: true },
    { action: "unlink", githubId: "012", leaveCount: 1 }, { action: "unlink", githubId: "12", leaveCount: -1 },
  ]) await expectStatus(await POST(request(input)), 400, "invalid");
  expect(update).not.toHaveBeenCalled();
});

it("uses the original session and only the validated command in email and linked configurations", async () => {
  update.mockResolvedValue({ status: "ok" });
  const email = "river@example.test";
  for (const command of [
    profile, { action: "send-link", email }, { action: "verify-email", token: "t".repeat(43) },
    { action: "revoke-session", ref }, { action: "revoke-others" }, { action: "unlink", githubId: "8123", leaveCount: 1 },
  ]) {
    if (command.action === "unlink") config.mockReturnValueOnce({ ...enabled, githubApp: {} });
    const input = request(command.action === "send-link" ? { ...command, email: email.toUpperCase() } : command);
    input.headers.delete("sec-fetch-site");
    await expectStatus(await POST(input), 200, "ok");
    expect(update).toHaveBeenLastCalledWith(input.headers, command);
  }
});

it("projects account and session fields without leaking identity, token or verification internals", async () => {
  update.mockResolvedValueOnce({ status: "ok", token: "private", account: { ...account, id: "private", secret: "private",
    sessions: [{ ...session, id: "private", token: "private", ipAddress: "private" }] } });
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ status: "ok", account });
});

it.each([["sent", 200], ["invalid", 400], ["conflict", 409], ["denied", 403], ["limited", 429], ["unavailable", 503]] as const)(
  "returns only the %s result, even when a backend error includes private data", async (status, code) => {
    update.mockResolvedValueOnce({ status, account, token: "private", diagnostic: "private" });
    await expectStatus(await POST(request()), code, status);
  },
);

it("fails closed on missing authentication, runtime failure and unknown outcomes", async () => {
  const anonymous = request();
  anonymous.headers.delete("cookie");
  update.mockResolvedValueOnce({ status: "denied" }).mockRejectedValueOnce(new Error("session details"))
    .mockResolvedValueOnce({ status: "internal-secret" });
  await expectStatus(await POST(anonymous), 403, "denied");
  expect(update).toHaveBeenCalledWith(anonymous.headers, profile);
  await expectStatus(await POST(request()), 503, "unavailable");
  await expectStatus(await POST(request()), 503, "unavailable");
});
