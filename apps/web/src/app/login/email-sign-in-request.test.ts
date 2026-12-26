import { describe, expect, it, vi } from "vitest";
import { requestAccount, requestGoogleSignIn, type AccountRequest } from "./email-sign-in-request";

const email = "reader@example.test";
const password = "paper . radio";
const origin = "https://nutshell.example.test";

describe("password and verification requests", () => {
  it.each([
    ["sign-up/email", { action: "signup", name: "Reader", email, password }],
    ["sign-in/email", { action: "signin", email, password }],
    ["send-verification-email", { action: "resend", email }],
    ["request-password-reset", { action: "forgot", email }],
    ["reset-password", { action: "reset", newPassword: password, token: "test-link" }],
  ] satisfies [string, AccountRequest][])("sends only the required fields to %s without secrets in URLs", async (endpoint, input) => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ success: true }));
    await expect(requestAccount(input, send)).resolves.toBeNull();
    const [path, request] = send.mock.calls[0]!;
    expect(path).toBe("/api/auth/" + endpoint);
    expect(request).toMatchObject({
      method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "strict-origin",
      headers: { "Content-Type": "application/json" },
    });
    expect(JSON.parse(String(request?.body))).toEqual({ ...input, action: undefined });
  });

  it.each([
    ["INVALID_EMAIL_OR_PASSWORD", 401, "credentials"],
    ["EMAIL_NOT_VERIFIED", 403, "unverified"],
    ["LIMIT", 429, "limited"],
    ["PRIVATE_DETAILS", 500, "unavailable"],
  ] as const)("maps %s without reflecting the server message", async (code, status, expected) => {
    expect(await requestAccount({ action: "signin", email, password },
      async () => Response.json({ code, message: "private details" }, { status }))).toBe(expected);
  });

  it("offers another reset link for expired tokens", async () => {
    expect(await requestAccount({ action: "reset", token: "expired", newPassword: password },
      async () => Response.json({ code: "INVALID_TOKEN" }, { status: 400 }))).toBe("expired");
  });

  it("rejects redirects, malformed responses and network failures", async () => {
    for (const send of [
      async () => Response.redirect("https://example.test"),
      async () => new Response("private details", { status: 503 }),
      async () => Response.json({ message: "private details" }),
      async () => Response.json({ success: false }),
      async () => { throw new Error("private details"); },
    ]) {
      await expect(requestAccount({ action: "forgot", email }, send)).resolves.toBe("unavailable");
    }
  });
});

describe("Google identity requests", () => {
  const destination = () => {
    const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    target.search = new URLSearchParams({
      client_id: "fixture-client", state: "fixture-state", redirect_uri: origin + "/api/auth/callback/google",
      code_challenge: "a".repeat(43), code_challenge_method: "S256", response_type: "code",
    }).toString();
    return target;
  };

  it("separates sign in from session-bound linking", async () => {
    const remote = destination().href;
    const send = vi.fn<typeof fetch>(async () => Response.json({ url: remote }));
    const session = "s".repeat(43);
    await expect(requestGoogleSignIn(origin, undefined, send)).resolves.toBe(remote);
    await expect(requestGoogleSignIn(origin, session, send)).resolves.toBe(remote);
    expect(send.mock.calls.map(([path]) => path)).toEqual(["/api/auth/sign-in/social", "/api/auth/link-social"]);
    for (const [index, [, init]] of send.mock.calls.entries()) {
      expect(JSON.parse(String(init?.body))).toEqual({ provider: "google" });
      expect(new Headers(init?.headers).get("x-nutshell-session")).toBe(index === 0 ? null : session);
    }
    await expect(requestGoogleSignIn(origin, "", send)).rejects.toThrow("Couldn’t connect");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed or untrusted provider replies", async () => {
    const good = destination();
    const duplicate = destination();
    duplicate.searchParams.append("state", "another");
    for (const url of [
      good.href.replace("accounts.google.com", "accounts.google.com.example.com"),
      good.href.replace("S256", "plain"), good.href.replace("callback%2Fgoogle", "callback%2Fgithub"),
      good.href.replace("response_type=code", "response_type=token"), duplicate.href,
    ]) {
      await expect(requestGoogleSignIn(origin, undefined, async () => Response.json({ url }))).rejects.toThrow("Couldn’t connect");
    }
  });
});
