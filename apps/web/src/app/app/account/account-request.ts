import type { AccountCommand, AccountResult, AccountStatus } from "@nutshell/core/account-controls";

const unavailable = { status: "unavailable" } as const;

export async function requestAccount(command: AccountCommand, sessionRef: string | undefined, send: typeof fetch = fetch): Promise<AccountResult> {
  if (!sessionRef || !/^[0-9a-zA-Z_-]{43}$/u.test(sessionRef)) return { status: "denied" };
  try {
    const response = await send("/api/account", {
      method: "POST", headers: { "Content-Type": "application/json", "x-nutshell-session": sessionRef }, body: JSON.stringify(command),
      cache: "no-store", credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    if (response.redirected) return unavailable;
    if (response.status === 429) return { status: "limited" };
    const result = await response.json() as AccountResult;
    if (response.ok && command.action === "send-link" && result.status === "sent") return { status: "sent" };
    if (response.ok && command.action !== "send-link" && result.status === "ok" && result.account &&
        Array.isArray(result.account.sessions) && result.account.sessions.find(session => session.current)?.ref === sessionRef) return result;
    if (["denied", "invalid", "conflict", "limited"].includes(result.status)) return { status: result.status };
  } catch { /* Never display transport errors, provider responses or verification tokens. */ }
  return unavailable;
}

const success = {
  profile: "Profile saved.",
  "send-link": "Open the latest link in this browser within five minutes.",
  "verify-email": "Email verified.",
  unlink: "GitHub unlinked.",
  "revoke-session": "Session signed out.",
  "revoke-others": "Other sessions signed out.",
};

export function accountMessage(action: AccountCommand["action"], status: AccountStatus) {
  if (status === "ok" || status === "sent") return success[action];
  if (status === "limited") return "Too many requests. Wait a minute before trying again.";
  if (status === "conflict") {
    if (action === "verify-email" || action === "send-link") {
      return "This address can’t be added. Try another address or sign in to the original account. Accounts stay separate.";
    }
    return "The account changed. Review the latest details before trying again.";
  }
  if (status === "denied") return "This session can’t make that change. Sign in again and check the account details.";
  if (status === "invalid") {
    if (action === "verify-email") return "That link is invalid or expired. Request a new link from this session.";
    if (action === "send-link") return "Enter a valid email address.";
    if (action === "profile") return "Enter a display name of up to 80 characters and select a time zone.";
    return "Review the latest account details before trying again.";
  }
  return "Nutshell couldn’t confirm the change. Refresh the page and check your settings before trying again.";
}
