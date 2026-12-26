import { describe, expect, it, vi } from "vitest";
import { resolveConfirmation } from "./request";

describe("GitHub identity confirmation", () => {
  it.each([["confirm", "ready"], ["cancel", "cancelled"]] as const)("submits only the proof and %s action", async (action, status) => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ status }));
    await expect(resolveConfirmation("test-proof", action, send)).resolves.toBe(status);
    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe("/api/auth/github-confirm");
    expect(init).toMatchObject({
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json" },
    });
    expect(JSON.parse(String(init?.body))).toEqual({ confirmation: "test-proof", action });
  });

  it("stops on conflicts and rejects mismatched, malformed or unsuccessful responses", async () => {
    await expect(resolveConfirmation("test-proof", "confirm", async () =>
      Response.json({ status: "conflict" }, { status: 409 }))).resolves.toBe("conflict");
    for (const send of [
      async () => Response.json({ status: "cancelled" }),
      async () => Response.json({ status: "ready" }, { status: 403 }),
      async () => Response.json({ status: "untrusted" }),
      async () => new Response("private response"),
      async () => { throw new Error("private details"); },
    ]) {
      await expect(resolveConfirmation("test-proof", "confirm", send)).resolves.toBe("unavailable");
    }
    await expect(resolveConfirmation("test-proof", "cancel", async () => Response.json({ status: "ready" }))).resolves.toBe("unavailable");
  });
});
