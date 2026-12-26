"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useHydrated } from "../use-hydrated";
import { requestEmailSignIn } from "./email-sign-in-request";
import { GitHubSignIn } from "./github-sign-in";
import "./email-sign-in.css";

export function CodeHelp({ externalMail }: { externalMail: boolean }) {
  return <details className="email-viewer-help">
    <summary>How to find your code</summary>
    {externalMail ? <p>Look for “Your Nutshell sign-in code” in your inbox or spam folder. If you requested more than one code,
      use the most recent one. You can change the address below.</p> : <>
      <p>In a separate browser profile, open the local mail viewer at
        <code>https://127.0.0.1:3444</code></p>
      <p>Enter the viewer key from this file in the Nutshell project folder
        <code>.local/account-review/viewer-key.txt</code></p>
      <p>Keep the key private. Anyone with it can read every captured code.
        Copy your latest six-digit code, then choose <strong>Lock inbox</strong>.</p>
    </>}
  </details>;
}

export function EmailSignIn({ signup, github, externalMail, initialFailure }: {
  signup: boolean; github: boolean; externalMail: boolean; initialFailure: string | null;
}) {
  const hydrated = useHydrated();
  const hint = useId();
  const field = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const [step, setStep] = useState<"intro" | "address" | "code">("intro");
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState<"send" | "verify" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const checking = step === "code";
  const verifyLabel = signup ? "Verify and create account" : "Sign in";
  const sendLabel = checking ? "Send a new code" : "Send code";
  const sendAction = pending === "send" ? "Sending…" : sendLabel;
  const inbox = externalMail ? "your inbox" : "the local mail viewer";
  const resendStatus = externalMail ? "Check your email for a new code." : "A new code is ready in the local mail viewer.";

  useEffect(() => {
    field.current?.focus();
  }, [step]);

  async function submit(verify: boolean) {
    const input = field.current;
    if (running.current || !input) return;
    running.current = true;
    setPending(verify ? "verify" : "send");
    setError(null);
    setResent(false);
    const address = checking ? email : input.value.trim();
    const otp = verify ? input.value : undefined;
    if (checking) input.value = "";
    const failure = await requestEmailSignIn({ email: address, otp });
    if (!failure && verify) {
      window.location.replace("/app");
      return;
    }
    running.current = false;
    setPending(null);
    if (failure) setError(failure);
    else {
      setEmail(address);
      setResent(checking);
      setStep("code");
    }
    if (checking || failure) input.focus();
  }

  if (step === "intro") return <div className="email-entry">
    <h1>{signup ? "Create your account" : "Sign in to Nutshell"}</h1>
    <p className="lede">{github ? signup
      ? "Start with email or GitHub. You’ll choose which repositories to connect later."
      : "Use the sign-in method you set up for this account."
      : `Use a one-time code from ${inbox}. If the address is new, Nutshell creates your account.`}</p>
    <div className="sign-in-methods">
      <button className="setup-button email-continue" type="button" disabled={!hydrated} onClick={() => setStep("address")}>
        Continue with email <ArrowRight size={18} strokeWidth={1.5} aria-hidden />
      </button>
      {github && <GitHubSignIn variant="choice" initialFailure={initialFailure} />}
    </div>
    <p className="email-note">{github && !signup ? "If you signed up with email, sign in with email first. You can then link GitHub."
      : "Repository access requires a linked GitHub account with read access and a Nutshell membership."}</p>
  </div>;

  return <div className="email-entry">
    <h1>{checking ? `Check ${inbox}` : "Continue with email"}</h1>
    <p className="lede" id={hint}>{checking
      ? <>Enter the latest code for <bdi>{email}</bdi>. It expires in five minutes.</>
      : <>{externalMail ? "Enter an approved email address. We’ll send you a six-digit sign-in code."
        : "This private review saves codes in the local mail viewer. No email leaves this machine."}
        {github && " If the address is new, Nutshell creates your account."}</>}</p>
    {checking && <CodeHelp externalMail={externalMail} />}
    <form method="post" onSubmit={(event) => { event.preventDefault(); void submit(checking); }}>
      <label>{checking ? "One-time code" : "Email address"}
        {checking ? <input key="code" ref={field} type="text" autoComplete="one-time-code" inputMode="numeric"
          pattern="[0-9]{6}" title="Enter the six digits from your message." required aria-describedby={hint} readOnly={!!pending} />
          : <input key="address" ref={field} type="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
            defaultValue={email} maxLength={254} required aria-describedby={hint} readOnly={!!pending} />}
      </label>
      <div className="email-actions">
        <button className="setup-button" type="submit" aria-disabled={!!pending}>
          {checking ? pending === "verify" ? "Verifying…" : verifyLabel : sendAction}
        </button>
        {!checking && github && <button type="button" className="quiet-button" disabled={!!pending}
          onClick={() => { setError(null); setStep("intro"); }}>Choose another method</button>}
        {checking && <>
          <button className="quiet-button" type="button" aria-disabled={!!pending} onClick={() => void submit(false)}>
            {sendAction}
          </button>
          <button className="quiet-button" type="button" disabled={!!pending} onClick={() => {
            setError(null);
            setResent(false);
            setStep("address");
          }}>Change email</button>
        </>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div role="status">{pending === "verify" ? "Verifying code…" : pending === "send" ? "Sending code…" :
        resent ? resendStatus : ""}</div>
    </form>
  </div>;
}
