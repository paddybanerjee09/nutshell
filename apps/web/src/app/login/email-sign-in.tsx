"use client";

import { ArrowRight, ArrowUpRight, Check, CircleAlert, Eye, EyeOff, MailCheck } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useHydrated } from "../use-hydrated";
import { accountError, requestAccount, requestGoogleSignIn, type AccountRequest } from "./email-sign-in-request";
import { requestGitHubSignIn } from "./github-sign-in-request";
import { clearTaskReturn } from "./task-return";
import { ClearTaskReturn } from "./task-return-link";

type Intent = AccountRequest["action"];
type Provider = "github" | "google";
type Step = Intent | "verifySent" | "resetSent";
type Props = {
  intent: Intent;
  github: boolean;
  google: boolean;
  email: boolean;
  externalMail: boolean;
  enrollment?: "closed" | "invited" | "public";
  invalidLink: boolean;
  failure: string | null;
  notice: string | null;
};

const heading = {
  signup: "Create your account", signin: "Sign in to Nutshell", forgot: "Forgot your password?",
  reset: "Choose a new password", resend: "Verify your email",
  verifySent: "Check your email", resetSent: "Check your email",
};
const actionLabel = {
  signup: "Create account", signin: "Sign in", forgot: "Send reset link",
  reset: "Reset password", resend: "Resend verification link",
};
const pendingLabel = {
  signup: "Creating account…", signin: "Signing in…", forgot: "Sending reset link…",
  reset: "Resetting password…", resend: "Sending verification link…",
  github: "Connecting to GitHub…", google: "Connecting to Google…",
};
const providerName = { google: "Google", github: "GitHub" };

export function LinkHelp({ externalMail }: { externalMail: boolean }) {
  return <details className="access-help">
    <summary>Where is my email?</summary>
    {externalMail ? <p>Check your inbox or spam folder for a message from Nutshell.
      If you requested more than one link, use the latest one.</p> : <>
      <p>This installation keeps email on this computer. Open the local mail viewer in a separate browser profile.</p>
      <code>https://127.0.0.1:3444</code>
      <p>Use the private viewer key in your Nutshell project folder.</p>
      <code>.local/account-review/viewer-key.txt</code>
      <p>Copy the latest link into this browser, then lock the inbox. Anyone with the key can read captured mail.</p>
    </>}
  </details>;
}

function Password({ step, busy }: { step: "signin" | "signup" | "reset"; busy: boolean }) {
  const [visible, setVisible] = useState(false);
  const Toggle = visible ? EyeOff : Eye;
  const creating = step !== "signin";
  return <div className="access-field">
    <div className="access-label">
      <label htmlFor="access-password">{step === "reset" ? "New password" : "Password"}</label>
      {!creating && <a href="/login?intent=forgot">Forgot password?</a>}
    </div>
    <div className="access-secret">
      <input id="access-password" name="password" type={visible ? "text" : "password"} readOnly={busy}
        required minLength={creating ? 12 : undefined} maxLength={128} spellCheck={false}
        autoComplete={creating ? "new-password" : "current-password"}
        aria-describedby={creating ? "password-hint" : undefined} />
      <button type="button" aria-label={visible ? "Hide password" : "Show password"}
        onClick={() => setVisible(value => !value)}>
        <Toggle size={18} strokeWidth={1.5} aria-hidden />
      </button>
    </div>
    {creating && <span id="password-hint">Use 12 to 128 characters.</span>}
  </div>;
}

function inputFor(action: Intent, fields: FormData, token: string): AccountRequest {
  const email = String(fields.get("email") ?? "").trim();
  const password = String(fields.get("password") ?? "");
  if (action === "signup") return { action, email, password, name: String(fields.get("name") ?? "").trim() };
  if (action === "signin") return { action, email, password };
  if (action === "reset") return { action, token, newPassword: password };
  return { action, email };
}

export function EmailSignIn({ intent, github, google, email, externalMail, enrollment, failure, notice, invalidLink }: Props) {
  const hydrated = useHydrated();
  const running = useRef(false);
  const resetToken = useRef("");
  const title = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<Step>(intent);
  const [address, setAddress] = useState("");
  const [pending, setPending] = useState<Intent | Provider | null>(null);
  const [error, setError] = useState(failure);
  const [status, setStatus] = useState(notice);
  const [recovery, setRecovery] = useState<"resend" | "forgot" | null>(invalidLink ? "resend" : null);
  const busy = pending !== null;
  const entry = step === "signin" || step === "signup";
  const sent = step === "verifySent" || step === "resetSent";
  const providers = (["google", "github"] as const).filter(name => name === "google" ? google :
    github && !(step === "signup" && enrollment === "invited"));

  useLayoutEffect(() => {
    // Keep reset secrets out of rendered markup, browser history and persistent storage.
    if (intent !== "reset" || resetToken.current) return;
    const tokens = new URLSearchParams(window.location.search).getAll("token");
    window.history.replaceState(window.history.state, "", "/login?intent=reset");
    if (tokens.length === 1 && /^[a-zA-Z0-9_-]{16,512}$/u.test(tokens[0]!)) resetToken.current = tokens[0]!;
    else {
      setStep("forgot");
      setError(accountError.expired);
    }
  }, [intent]);

  useLayoutEffect(() => {
    if (step !== intent) title.current?.focus();
  }, [step, intent]);

  async function run(action: AccountRequest | Provider) {
    if (running.current) return;
    running.current = true;
    setPending(typeof action === "string" ? action : action.action);
    setError(null);
    setStatus(null);
    setRecovery(null);
    try {
      if (typeof action === "string") {
        const start = action === "google" ? requestGoogleSignIn : requestGitHubSignIn;
        const target = await start(window.location.origin);
        if (title.current?.isConnected) window.location.assign(target);
        return;
      }
      const problem = await requestAccount(action);
      if (problem) {
        setError(accountError[problem]);
        if (problem === "unverified") setRecovery("resend");
        if (problem === "expired") setRecovery("forgot");
      } else if (action.action === "signin") {
        window.location.replace("/app");
        return;
      } else if (action.action === "reset") {
        resetToken.current = "";
        window.location.replace("/login?password=changed");
        return;
      } else {
        setAddress(action.email);
        if (sent) setStatus("Check your email for a new link.");
        setStep(action.action === "forgot" ? "resetSent" : "verifySent");
      }
    } catch {
      if (typeof action === "string") {
        clearTaskReturn();
        setError("Couldn’t connect to " + providerName[action] + ". Try again.");
      } else setError(accountError.unavailable);
    }
    running.current = false;
    setPending(null);
  }

  return <div className="access-form">
    {failure && <ClearTaskReturn />}
    {sent && <MailCheck className="access-mail" size={28} strokeWidth={1.5} aria-hidden />}
    <h1 ref={title} tabIndex={-1}>{heading[step]}</h1>
    {step === "signin" && enrollment === "closed" && <p>New registrations are closed. Sign in with your existing account.</p>}
    {step === "signup" && enrollment === "invited" && <p>Use the email address you were invited with.</p>}
    {step === "signup" && <p>If you sign up with email{google && " or Google"}, link GitHub next to access your repositories.
      {!github && " GitHub connections are off on this installation."}</p>}
    {step === "forgot" && <p>Enter your account email to request a password reset link.</p>}
    {step === "reset" && <p>Updating your password signs you out on every device.</p>}
    {step === "resend" && <p>Enter your account email to request a fresh verification link.</p>}
    {sent && <>
      <p>If <bdi>{address}</bdi> {step === "resetSent" ? "has an account, use the link within 30 minutes to choose a new password."
        : "needs verification, open the link within one hour to confirm your address. Then sign in with your password."}</p>
      {!externalMail && <p>Open the local mail viewer to find your link.</p>}
      <LinkHelp externalMail={externalMail} />
    </>}
    {entry && providers.length > 0 && <div className="access-social">
      {providers.map(provider => <button type="button" key={provider} disabled={!hydrated || busy}
        onClick={() => void run(provider)}>
        {pending === provider ? pendingLabel[provider] : "Continue with " + providerName[provider]}
        <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden />
      </button>)}
      {email && <span>or use email</span>}
    </div>}
    {email && !sent && <form method="post" key={step} onSubmit={event => {
      event.preventDefault();
      void run(inputFor(step, new FormData(event.currentTarget), resetToken.current));
    }}>
      {step === "signup" && <label className="access-field">Name
        <input name="name" autoComplete="name" maxLength={80} required pattern=".*\S.*" title="Enter a name." readOnly={busy} />
      </label>}
      {step !== "reset" && <label className="access-field">Email address
        <input name="email" autoComplete="username" type="email" autoCapitalize="none" spellCheck={false}
          maxLength={254} required readOnly={busy} />
      </label>}
      {(step === "signin" || step === "signup" || step === "reset") && <Password step={step} busy={busy} />}
      <button type="submit" className="access-primary" disabled={!hydrated || busy}>
        {pending === step ? pendingLabel[step] : actionLabel[step]}
        <ArrowRight size={17} strokeWidth={1.5} aria-hidden />
      </button>
    </form>}
    {sent && <button type="button" className="access-primary" disabled={busy}
      onClick={() => void run({ action: step === "resetSent" ? "forgot" : "resend", email: address })}>
      {pending ? pendingLabel[pending] : step === "resetSent" ? "Resend reset link" : actionLabel.resend}
    </button>}
    {error && <div role="alert">
      <CircleAlert size={17} strokeWidth={1.5} aria-hidden />
      <span>{error} {recovery && <a href={"/login?intent=" + recovery}>{recovery === "forgot" ? "Request reset link" : actionLabel.resend}</a>}
      </span>
    </div>}
    {status && <div role="status"><Check size={17} strokeWidth={1.5} aria-hidden /> {status}</div>}
    {pending && <span role="status" className="sr-only">{pendingLabel[pending]}</span>}
    {email && !(step === "signin" && enrollment === "closed") && <div className="access-switch">
      {step === "signin" ? <>New to Nutshell? <a href="/login?intent=signup">Create account</a></>
        : step === "signup" ? <>Already have an account? <a href="/login">Sign in</a></>
        : <a href="/login">Back to sign in</a>}
    </div>}
  </div>;
}
