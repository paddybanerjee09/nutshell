import { requestProvider } from "./provider-request";

export type AccountRequest =
  | { action: "signup"; name: string; email: string; password: string }
  | { action: "signin"; email: string; password: string }
  | { action: "resend" | "forgot"; email: string }
  | { action: "reset"; token: string; newPassword: string };

const paths = {
  signup: "/sign-up/email", signin: "/sign-in/email", resend: "/send-verification-email",
  forgot: "/request-password-reset", reset: "/reset-password",
};

export const accountError = {
  unavailable: "Couldn’t complete your request. Try again in a moment.",
  limited: "Too many requests. Wait a minute and try again.",
  credentials: "The email address or password didn’t match. Try again or reset your password.",
  unverified: "Verify your email before signing in. Check your inbox or request a new link.",
  expired: "This link has expired or has already been used. Request a new link.",
  details: "Check your details and try again.",
  signup: "Couldn’t create your account. Check your details or sign in if you already have an account.",
};

export async function requestAccount({ action, ...fields }: AccountRequest,
  send: typeof fetch = fetch): Promise<keyof typeof accountError | null> {
  try {
    const response = await send("/api/auth" + paths[action], {
      method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store",
      referrerPolicy: "strict-origin", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
    });
    if (response.redirected) return "unavailable";
    if (response.status === 429) return "limited";
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") return "unavailable";
    if (response.ok) return "success" in payload && payload.success === true ? null : "unavailable";
    if ("code" in payload) {
      if (payload.code === "EMAIL_NOT_VERIFIED" && action === "signin") return "unverified";
      if (payload.code === "INVALID_EMAIL_OR_PASSWORD" && action === "signin") return "credentials";
      if (payload.code === "INVALID_TOKEN" && action === "reset") return "expired";
    }
    if (response.status === 400 || response.status === 422) return action === "signup" ? "signup" : "details";
  } catch {
    // Untrusted server and provider messages never reach the page.
  }
  return "unavailable";
}

export function requestGoogleSignIn(origin: string, sessionRef?: string, send: typeof fetch = fetch) {
  return requestProvider(origin, "google", send, sessionRef);
}
