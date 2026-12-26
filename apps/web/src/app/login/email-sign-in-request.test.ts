import { describe, expect, it, vi } from "vitest";
import { requestEmailSignIn } from "./email-sign-in-request";

const email = "reader@example.test";
const otp = "031248";

describe("email account requests", () => {
  it("sends only the expected fields to fixed same-origin endpoints and preserves leading zeros", async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ success: true }));
    await expect(requestEmailSignIn({ email }, send)).resolves.toBeNull();
    await expect(requestEmailSignIn({ email, otp }, send)).resolves.toBeNull();
    expect(send.mock.calls.map(([path]) => path)).toEqual(["/api/auth/email-otp/send-verification-otp", "/api/auth/sign-in/email-otp"]);
    expect(send.mock.calls.map(([, request]) => JSON.parse(String(request?.body)))).toEqual([{ email, type: "sign-in" }, { email, otp }]);
    for (const [, request] of send.mock.calls) {
      expect(request).toMatchObject({
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store", headers: { "Content-Type": "application/json" },
      });
    }
  });

  it.each([
    ["UNAVAILABLE", 400, "valid email"],
    ["INVALID_OTP", 400, "didn’t work"],
    ["OTP_EXPIRED", 400, "expired"],
    ["TOO_MANY_ATTEMPTS", 403, "Too many attempts"],
    ["LIMIT", 429, "Too many requests"],
  ] as const)("provides safe recovery guidance for %s", async (code, status, expected) => {
    const input = code === "UNAVAILABLE" ? { email: "invalid" } : { email, otp };
    const result = await requestEmailSignIn(input, async () => Response.json({ code, message: "private details" }, { status }));
    expect(result).toContain(expected);
    expect(result).not.toContain("private details");
  });

  it("rejects redirects, provider errors, malformed success and network failures without reflecting private text", async () => {
    for (const send of [
      async () => Response.redirect("https://example.test"),
      async () => new Response("private details", { status: 503 }),
      async () => Response.json({ message: "private details" }),
      async () => Response.json({ success: false }),
      async () => { throw new Error("private details"); },
    ]) {
      await expect(requestEmailSignIn({ email }, send)).resolves.toBe("Couldn’t send a code. Try again later.");
    }
  });
});
