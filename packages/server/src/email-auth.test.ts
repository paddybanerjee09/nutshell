import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmailAuthOptions } from "./email-auth.ts";

const origin = "https://127.0.0.1:3443";
const authSecret = randomBytes(32).toString("base64url");
const email = "owner@example.test";
const send = "/email-otp/send-verification-otp";
const verify = "/sign-in/email-otp";
const start = { email, type: "sign-in" };

function harness() {
  const database = {
    user: [] as { email: string; emailVerified: boolean; name: string }[],
    session: [] as { token: string }[], verification: [] as { identifier: string; value: string }[], account: [],
  };
  const sendCode = vi.fn<(address: string, otp: string) => Promise<void>>().mockResolvedValue(undefined);
  const auth = betterAuth(createEmailAuthOptions({ origin, authSecret }, { database: memoryAdapter(database), sendCode }));
  function request(path: string, body?: object, headers: Record<string, string> = { origin }) {
    return auth.handler(new Request(origin + "/api/auth" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
    }));
  }
  async function issue() {
    const response = await request(send, start);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    return sendCode.mock.calls.at(-1)![1];
  }
  return { auth, database, sendCode, request, issue };
}

// Better Auth shares its in-memory limiter across all instances in this process.
let now = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  now += 10 * 60_000;
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

describe("private email sign-in", () => {
  it("requires a loopback HTTPS origin and a configured secret", () => {
    const options = { database: memoryAdapter({}), sendCode: vi.fn() };
    for (const invalid of ["http://localhost", "https://example.test", origin + "/path", "missing"]) {
      expect(() => createEmailAuthOptions({ origin: invalid, authSecret }, options)).toThrow(/loopback HTTPS/u);
    }
    expect(() => createEmailAuthOptions({ origin, authSecret: "" }, options)).toThrow(/BETTER_AUTH_SECRET/u);
  });

  it("creates only a verified user, keeps the token in the cookie and reuses that user after logout", async () => {
    const { database, sendCode, request, issue, auth } = harness();
    const otp = await issue();
    expect(otp).toMatch(/^\d{6}$/u);
    expect(sendCode).toHaveBeenCalledWith(email, otp);
    expect(database.user).toHaveLength(0);
    expect(database.session).toHaveLength(0);
    expect(database.verification).toHaveLength(1);
    expect(database.verification[0]!.identifier).not.toContain(email);
    expect(database.verification[0]!.value).toMatch(/^[a-zA-Z0-9_-]{43}:0$/u);
    const result = await request(verify, { email: email.toUpperCase(), otp, name: "Owner" });
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toEqual({ success: true });
    const sessionCookie = result.headers.getSetCookie().find((value) => value.includes("session_token="))!;
    expect(sessionCookie).toMatch(/^__Secure-nutshell-email\.session_token=/u);
    expect(sessionCookie).toMatch(/;\s*HttpOnly/iu);
    expect(sessionCookie).toMatch(/;\s*Secure/iu);
    expect(sessionCookie).toMatch(/;\s*SameSite=Lax/iu);
    expect(sessionCookie).not.toMatch(/;\s*Domain=/iu);
    const cookie = sessionCookie.split(";", 1)[0]!;
    const headers = new Headers({ cookie });
    const session = await auth.api.getSession({ headers });
    expect(session?.user).toMatchObject({ name: "Owner", email, emailVerified: true });
    expect(await (await request("/get-session", undefined, { cookie })).json()).toEqual({ signedIn: true });
    expect((await request("/sign-out", {}, { origin, cookie })).status).toBe(200);
    expect(await auth.api.getSession({ headers })).toBeNull();
    expect((await request(verify, { email, otp: await issue(), name: "Duplicate" })).status).toBe(200);
    expect(database.user).toHaveLength(1);
    expect(database.user[0]?.name).toBe("Owner");
    expect(database.account).toHaveLength(0);
    expect(database.session).toHaveLength(1);
  });

  it("never authenticates a GitHub-only internal identifier as email", async () => {
    const { request, sendCode } = harness();
    const reserved = "github-123@GITHUB.NUTSHELL.INVALID";
    expect((await request(send, { ...start, email: reserved })).status).toBe(400);
    expect((await request(verify, { email: reserved, otp: "012345" })).status).toBe(400);
    expect(sendCode).not.toHaveBeenCalled();
  });

  it("consumes each code once even when two requests arrive together", async () => {
    const { request, issue, database } = harness();
    const input = { email, otp: await issue() };
    const responses = await Promise.all([request(verify, input), request(verify, input)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    expect((await request(verify, input)).status).toBe(400);
    expect(database.session).toHaveLength(1);
    expect(database.user).toHaveLength(1);
  });

  it("expires old codes and enforces a persistent attempt limit", async () => {
    const { request, issue, database } = harness();
    const otp = await issue();
    const wrong = otp === "000000" ? "111111" : "000000";
    for (let index = 0; index < 3; index++) {
      expect(await (await request(verify, { email, otp: wrong })).json()).toEqual({ code: "INVALID_OTP" });
    }
    expect(await (await request(verify, { email, otp })).json()).toEqual({ code: "TOO_MANY_ATTEMPTS" });
    const next = await issue();
    vi.setSystemTime(now + 301_000);
    expect(await (await request(verify, { email, otp: next })).json()).toEqual({ code: "OTP_EXPIRED" });
    expect(database.user).toHaveLength(0);
  });

  it("refuses other origins, unsafe payloads, and unrelated Better Auth endpoints", async () => {
    const { request, sendCode, database } = harness();
    const invalidHeaders: Record<string, string>[] = [{}, { origin: "https://untrusted.invalid" }];
    for (const headers of invalidHeaders) {
      expect((await request(send, start, headers)).status).toBe(403);
      expect((await request(verify, { email, otp: "123456" }, headers)).status).toBe(403);
    }
    expect((await request(send, { email, type: "forget-password" })).status).toBe(400);
    expect((await request(send, { email: "missing-domain", type: "sign-in" })).status).toBe(400);
    expect((await request(verify, { email, otp: "123456", image: "https://untrusted.invalid/avatar" })).status).toBe(400);
    for (const path of [
      "/nutshell/persona", "/sign-in/social", "/sign-up/email", "/sign-in/email", "/change-email", "/update-user",
      "/email-otp/verify-email", "/email-otp/request-password-reset", "/email-otp/check-verification-otp",
      "/email-otp/change-email", "/email-otp/request-email-change", "/link-social", "/unlink-account", "/set-password",
    ]) {
      expect((await request(path, start)).status).toBe(404);
    }
    expect((await request("/email-otp/get-verification-otp")).status).toBe(404);
    expect(sendCode).not.toHaveBeenCalled();
    expect(database.verification).toHaveLength(0);
    expect(database.user).toHaveLength(0);
  });

  it("limits resends even when the caller supplies different proxy headers", async () => {
    const { request, sendCode } = harness();
    for (let index = 1; index <= 5; index++) {
      const response = await request(send, start, { origin, "x-forwarded-for": "192.0.2." + index });
      expect(response.status).toBe(index === 5 ? 429 : 200);
    }
    expect(sendCode).toHaveBeenCalledTimes(4);
  });

  it("returns a safe retryable failure and invalidates a code when capture fails", async () => {
    const { request, sendCode, database, issue } = harness();
    sendCode.mockImplementationOnce(async (address, otp) => { throw new Error(address + otp); });
    const failure = await request(send, start);
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({ code: "UNAVAILABLE" });
    expect(database.verification).toHaveLength(0);
    expect((await request(verify, { email, otp: sendCode.mock.calls[0]![1] })).status).toBe(400);
    expect((await request(verify, { email, otp: await issue() })).status).toBe(200);
  });
});
