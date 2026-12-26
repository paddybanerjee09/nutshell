"use client";

import type { AccountCommand, AccountControls } from "@nutshell/core/account-controls";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { GitHubSignIn } from "../../login/github-sign-in";
import { useHydrated } from "../../use-hydrated";
import { PersonalDownload } from "../personal-download";
import { accountMessage, requestAccount } from "./account-request";

type Session = AccountControls["sessions"][number];
type Area = "profile" | "email" | "github" | "sessions";
type Review = {
  command: Extract<AccountCommand, { action: "unlink" | "revoke-session" | "revoke-others" }>;
  title: string;
  summary: string;
  confirm: string;
};
type Submit = (command: AccountCommand) => Promise<boolean>;
const area = {
  profile: "profile", "send-code": "email", "verify-email": "email", unlink: "github",
  "revoke-session": "sessions", "revoke-others": "sessions",
} satisfies Record<AccountCommand["action"], Area>;

function ReviewDialog({ change, close, submit }: { change: Review; close: () => void; submit: Submit }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} aria-labelledby="account-confirm" aria-describedby="account-summary" onClose={close}>
    <h2 id="account-confirm">{change.title}</h2>
    <p id="account-summary">{change.summary}</p>
    <div className="account-actions">
      <button type="button" className="quiet-button" onClick={() => dialog.current?.close()}>Go back</button>
      <button type="button" className="setup-button" onClick={() => {
        dialog.current?.close();
        void submit(change.command);
      }}>{change.confirm}</button>
    </div>
  </dialog>;
}

function AddEmail({ submit, reset, externalMail }: { submit: Submit; reset: () => void; externalMail: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(false), 60_000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);
  useEffect(() => {
    if (address) field.current?.focus();
  }, [address, codeSent]);

  async function sendCode() {
    const email = codeSent ? address : field.current?.value.trim();
    if (!email) return;
    if (codeSent && field.current) field.current.value = "";
    if (await submit({ action: "send-code", email })) {
      setAddress(email);
      setCodeSent(true);
      setCooldown(true);
    }
  }

  return <form method="post" aria-label="Add email" onSubmit={event => {
    event.preventDefault();
    if (!codeSent) return void sendCode();
    if (!field.current) return;
    const code = field.current.value;
    field.current.value = "";
    void submit({ action: "verify-email", email: address, code }).then(ok => {
      if (!ok) requestAnimationFrame(() => field.current?.focus());
    });
  }}>
    <p id="email-help">{codeSent
      ? <>Enter the latest code for <bdi>{address}</bdi> from {externalMail ? "your inbox" : "the local mail viewer"}. It expires in five minutes.</>
      : externalMail ? "Add an approved address for sign-in and notifications. We’ll email you a verification code."
        : "Add an address for email sign-in and notifications. During private review, codes go only to the local mail viewer."}</p>
    <div className="account-actions">
      <label>{codeSent ? "One-time code" : "Email address"}
        {codeSent ? <input key="code" ref={field} autoComplete="one-time-code" required aria-describedby="email-help"
          inputMode="numeric" pattern="[0-9]{6}" title="Enter the six digits from the latest message." />
          : <input key="address" ref={field} type="email" autoComplete="email" defaultValue={address}
            autoCapitalize="none" spellCheck={false} maxLength={254} required aria-describedby="email-help" />}
      </label>
      <button className="setup-button" type="submit">{codeSent ? "Verify email" : "Send code"}</button>
    </div>
    {codeSent && <div className="account-actions">
      <button className="quiet-button" type="button" disabled={cooldown} onClick={() => void sendCode()}>Send a new code</button>
      <button className="quiet-button" type="button" onClick={() => { reset(); setCodeSent(false); }}>Change email</button>
      {cooldown && <small>You can request another code after one minute.</small>}
    </div>}
  </form>;
}

function GitHubAccount({ account, enabled, review }: {
  account: AccountControls; enabled: boolean; review: (change: Review) => void;
}) {
  const { linked, githubId, unlinkBlock, leaveCount, email } = account;
  if (!enabled) return <p>GitHub connections are off for this installation.</p>;
  if (!linked) return <>
    <p>Link a GitHub identity to access repositories. You’ll review both accounts before linking.</p>
    <GitHubSignIn variant="setup" label="Link GitHub" />
  </>;
  if (!githubId || unlinkBlock === "sign-in") return <>
    <p>Sign in with your linked GitHub account in this session to review or remove the connection.</p>
    <GitHubSignIn variant="setup" label="Sign in with GitHub" />
  </>;
  return <>
    <p>GitHub user ID · <strong>{githubId}</strong></p>
    {!email || unlinkBlock === "email" ? <p>Verify an email address before unlinking GitHub so you can still sign in.</p>
      : unlinkBlock === "owner" ? <p>Transfer ownership of each workspace you own before unlinking GitHub.{" "}
        <a href="/app">Review repositories</a></p>
        : unlinkBlock === null && <button type="button" className="setup-button" onClick={() => review({
          command: { action: "unlink", githubId, leaveCount }, title: "Unlink GitHub user " + githubId + "?",
          summary: (leaveCount
            ? `You’ll leave ${leaveCount} ${leaveCount === 1 ? "workspace" : "workspaces"} and need a new invitation to rejoin. `
            : "You won’t have repository access until you link GitHub again. ") +
            "Nutshell will clear pending invitations and saved GitHub credentials, invalidate your agent credentials and sign out your other sessions. The GitHub App stays installed. You can still sign in with email.",
          confirm: "Confirm unlink",
        })}>Unlink GitHub</button>}
  </>;
}

function SessionRow({ session, review }: { session: Session; review: (change: Review) => void }) {
  const started = new Date(session.createdAt).toUTCString();
  return <li>
    <div>
      <strong><bdi>{session.browser}</bdi>{session.current && " · This session"}</strong>
      <small>Started <time dateTime={session.createdAt}>{started}</time></small>
      <small>Expires <time dateTime={session.expiresAt}>{new Date(session.expiresAt).toUTCString()}</time></small>
    </div>
    {!session.current && <button type="button" className="setup-button" onClick={() => review({
      command: { action: "revoke-session", ref: session.ref }, title: "Sign out this session?",
      summary: `The ${session.browser} session started ${started} will end. You’ll stay signed in here.`,
      confirm: "Confirm sign out",
    })}>Sign out session</button>}
  </li>;
}

export function AccountSettings({ initial, github, externalMail, timeZones }: {
  initial: AccountControls; github: boolean; externalMail: boolean; timeZones: string[];
}) {
  const hydrated = useHydrated();
  const router = useRouter();
  const [sessionRef] = useState(() => initial.sessions.find(session => session.current)?.ref);
  const running = useRef(false);
  const [pending, setPending] = useState<Area>();
  const [message, setMessage] = useState<{ area: Area; text: string; error: boolean }>();
  const [change, review] = useState<Review | null>(null);
  const [update, setUpdate] = useState<{ base: AccountControls; value: AccountControls }>();
  const account = update?.base === initial ? update.value : initial;
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!pending && message && (message.area !== "email" || account.email)) result.current?.focus();
  }, [pending, message, account.email]);

  async function submit(command: AccountCommand) {
    if (running.current) return false;
    running.current = true;
    const section = area[command.action];
    setPending(section);
    setMessage(undefined);
    const response = await requestAccount(command, sessionRef);
    const ok = response.status === "sent" || response.status === "ok";
    if (response.account) setUpdate({ base: initial, value: response.account });
    if (response.status === "denied" || response.status === "conflict") router.refresh();
    setMessage({ area: section, text: accountMessage(command.action, response.status), error: !ok });
    setPending(undefined);
    running.current = false;
    return ok;
  }

  function feedback(section: Area) {
    if (pending === section) return <p role="status">Updating account…</p>;
    if (message?.area !== section) return null;
    return <p ref={result} role={message.error ? "alert" : "status"} tabIndex={-1}>{message.text}</p>;
  }

  if (!sessionRef) return <p role="alert">Your session couldn’t be confirmed. <a href="/app/account">Reload account settings</a></p>;
  return <>
    <fieldset disabled={!hydrated || Boolean(pending)}>
      <legend className="sr-only">Account controls</legend>
      <section aria-labelledby="account-profile">
        <h2 id="account-profile">Profile</h2>
        <form method="post" key={JSON.stringify([account.name, account.timeZone])} className="account-actions" onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          void submit({ action: "profile", name: String(fields.get("name")).trim(), timeZone: String(fields.get("timeZone")) });
        }}>
          <label>Display name<input name="name" defaultValue={account.name} maxLength={80} required autoComplete="name" /></label>
          <label>Time zone<select name="timeZone" defaultValue={account.timeZone}>
            {timeZones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
          </select></label>
          <button type="submit" className="setup-button">Save profile</button>
        </form>
        {feedback("profile")}
      </section>
      <section aria-labelledby="account-email">
        <h2 id="account-email">Sign-in and notification email</h2>
        {account.email ? <>
          <p><strong><bdi>{account.email}</bdi></strong> · Verified</p>
          <p className="account-hint">{externalMail ? "Nutshell sends sign-in codes and task emails to this address."
            : "Verification codes go only to the local mail viewer during private review."}</p>
        </> : account.linked && account.githubId && account.unlinkBlock !== "sign-in"
          ? <AddEmail submit={submit} externalMail={externalMail} reset={() => setMessage(undefined)} />
          : <p>Sign in with GitHub before adding your email address.</p>}
        {feedback("email")}
      </section>
      <section aria-labelledby="account-github">
        <h2 id="account-github">GitHub connection</h2>
        <GitHubAccount account={account} enabled={github} review={review} />
        {feedback("github")}
      </section>
      <section aria-labelledby="account-sessions">
        <h2 id="account-sessions">Active sessions</h2>
        {account.truncated && <p>Only recent sessions are shown. Signing out all other sessions includes those omitted here.</p>}
        <ul>{account.sessions.map(session => <SessionRow key={session.ref} session={session} review={review} />)}</ul>
        {(account.truncated || account.sessions.some(session => !session.current)) &&
          <button type="button" className="setup-button" onClick={() => review({
            command: { action: "revoke-others" }, title: "Sign out all other sessions?",
            summary: "You’ll stay signed in here. Every other session for this account will end.",
            confirm: "Confirm sign out all others",
          })}>Sign out all other sessions</button>}
        {feedback("sessions")}
      </section>
      <section aria-labelledby="account-download">
        <h2 id="account-download">Your account data</h2>
        <p>Save a private JSON copy of your profile, sign-in methods and up to 50 active session summaries.</p>
        <p className="account-hint">For tasks and team notes, open the repository. Download your own messages from each conversation.</p>
        <PersonalDownload source={{ kind: "account" }} sessionRef={sessionRef} />
      </section>
    </fieldset>
    {change && <ReviewDialog change={change} close={() => review(null)} submit={submit} />}
  </>;
}
