export type ConfirmationAction = "confirm" | "cancel";
type Outcome = "ready" | "cancelled" | "conflict" | "unavailable";

export async function resolveConfirmation(confirmation: string, action: ConfirmationAction, send: typeof fetch = fetch): Promise<Outcome> {
  try {
    const response = await send("/api/auth/github-confirm", {
      method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(20_000), headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmation, action }),
    });
    const payload: unknown = await response.json();
    if (response.redirected || !payload || typeof payload !== "object" || !("status" in payload)) return "unavailable";
    if (payload.status === "conflict") return "conflict";
    const expected = action === "confirm" ? "ready" : "cancelled";
    if (response.ok && payload.status === expected) return expected;
  } catch {
    // Never show provider text or the confirmation value to the user.
  }
  return "unavailable";
}
