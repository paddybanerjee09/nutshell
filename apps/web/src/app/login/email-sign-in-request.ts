type EmailRequest = { email: string; otp?: string };

export async function requestEmailSignIn({ email, otp }: EmailRequest, send: typeof fetch = fetch): Promise<string | null> {
  const verifying = otp !== undefined;
  const unavailable = verifying ? "Couldn’t verify the code. Try again or request a new code." : "Couldn’t send a code. Try again later.";
  try {
    const response = await send(verifying ? "/api/auth/sign-in/email-otp" : "/api/auth/email-otp/send-verification-otp", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(verifying ? { email, otp } : { email, type: "sign-in" }),
    });
    if (response.redirected) return unavailable;
    if (response.status === 429) return "Too many requests. Wait a minute and try again.";
    if (response.status === 400 && !verifying) return "Enter a valid email address.";
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") return unavailable;
    if (response.ok) return "success" in payload && payload.success === true ? null : unavailable;
    if ("code" in payload) {
      switch (payload.code) {
        case "INVALID_OTP": return "That code didn’t work. Check the latest message or request a new code.";
        case "OTP_EXPIRED": return "That code has expired. Request a new code.";
        case "TOO_MANY_ATTEMPTS": return "Too many attempts. Request a new code.";
      }
    }
    return unavailable;
  } catch {
    return unavailable;
  }
}
