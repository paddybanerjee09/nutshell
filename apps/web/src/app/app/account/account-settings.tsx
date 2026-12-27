"use client";

import type { AccountCommand, AccountControls } from "@nutshell/core/account-controls";
import { GitBranch, KeyRound, Mail, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { accountError, requestAccount as requestPasswordLink, requestGoogleSignIn } from "../../login/email-sign-in-request";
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
  profile: "profile", "send-link": "email", "verify-email": "email", unlink: "github",
  "revoke-session": "sessions", "revoke-others": "sessions",
} satisfies Record<AccountCommand["action"], Area>;

function ReviewDialog({ change, close, submit }: { change: Review; close: () => void; submit: Submit }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} aria-labelledby="account-confirm" aria-describedby="account-summary" onClose={close}>
    <h2 id="account-confirm" tabIndex={-1}>{change.title}</h2>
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

function AddEmail({ submit, externalMail, name }: { submit: Submit; externalMail: boolean; name: string }) {
  const [token, setToken] = useState("");
  const [cooldown, setCooldown] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Fragments never reach the web server. Remove the link from history
    // before asking the signed-in person to confirm this address.
    function openLink() {
      const hash = window.location.hash;
      if (!hash.startsWith("#verify-address=")) return;
      window.history.replaceState(window.history.state, "", window.location.pathname);
      setToken(hash.slice("#verify-address=".length));
    }
    openLink();
    window.addEventListener("hashchange", openLink);
    return () => window.removeEventListener("hashchange", openLink);
  }, []);
  useEffect(() => { if (token) confirm.current?.focus(); }, [token]);
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(false), 60_000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  if (token) return <>
    <p>Confirm the address that received this link for <strong><bdi>{name}</bdi></strong>.
      Only continue if you requested this change.</p>
    <div className="account-actions">
      <button type="button" ref={confirm} className="setup-button" onClick={async () => {
        await submit({ action: "verify-email", token });
        setToken("");
      }}>Confirm email address</button>
      <button type="button" className="quiet-button" onClick={() => setToken("")}>Cancel</button>
    </div>
  </>;

  return <form method="post" aria-label="Add email" onSubmit={async event => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email")).trim();
    if (await submit({ action: "send-link", email })) setCooldown(true);
  }}>
    <p id="email-help">{externalMail ? "We’ll email you a verification link."
      : "Verification links go to the local mail viewer."} Open it in this browser to add an address for notifications and recovery.</p>
    <div className="account-actions">
      <label>Email address<input name="email" type="email" autoComplete="email" autoCapitalize="none"
        spellCheck={false} maxLength={254} required aria-describedby="email-help" /></label>
      <button className="setup-button" type="submit" disabled={cooldown}>Send verification link</button>
    </div>
    {cooldown && <small>You can send another link after one minute.</small>}
  </form>;
}

function PasswordAccess({ email, passwordSet, externalMail }: { email: string; passwordSet: boolean; externalMail: boolean }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  async function send() {
    setPending(true);
    setMessage(undefined);
    const error = await requestPasswordLink({ action: "forgot", email });
    setPending(false);
    setMessage(error ? { error: true, text: accountError[error] } : { error: false,
      text: "Open the password link in " + (externalMail ? "your inbox" : "the local mail viewer") + " to continue." });
  }
  return <div className="account-method">
    <h3><KeyRound size={17} strokeWidth={1.5} aria-hidden />Password</h3>
    <p>{passwordSet ? "Request a link to change your password." : "Request a link to set up password sign-in."}
      {" "}Saving a password signs you out on every device.</p>
    <button type="button" className="setup-button" onClick={() => void send()} disabled={pending}>
      {pending ? "Sending link…" : passwordSet ? "Change password" : "Set a password"}
    </button>
    {message && <p role={message.error ? "alert" : "status"}>{message.text}</p>}
  </div>;
}

function GoogleAccess({ account, sessionRef, result }: {
  account: AccountControls; sessionRef: string; result?: "linked" | "error";
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(Boolean(result));
  const button = useRef<HTMLButtonElement>(null);
  async function connect() {
    setFailed(false);
    setPending(true);
    try {
      const url = await requestGoogleSignIn(window.location.origin, sessionRef);
      if (button.current?.isConnected) window.location.assign(url);
    } catch {
      setPending(false);
      setFailed(true);
    }
  }
  return <div className="account-method">
    <h3><UserRound size={17} strokeWidth={1.5} aria-hidden />Google</h3>
    {account.googleLinked ? <p role="status">Google is linked. You can sign in with Google.</p>
      : account.email ? <>
        <p>Continue with the Google account for <strong><bdi>{account.email}</bdi></strong> to add it as a sign-in method.</p>
        <button type="button" className="setup-button" disabled={pending} ref={button} onClick={() => void connect()}>
          {pending ? "Opening Google…" : "Link Google"}
        </button>
        {failed && <p role="alert">Google couldn’t be linked. Check that the verified addresses match and try again.</p>}
      </> : <p>Verify your email before linking Google.</p>}
  </div>;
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
      : unlinkBlock === "method" ? <p>Set a password or link an available sign-in method before unlinking GitHub.</p>
      : unlinkBlock === "owner" ? <p>Transfer ownership of each workspace you own before unlinking GitHub.{" "}
        <a href="/app">Review repositories</a></p>
        : unlinkBlock === null && <button type="button" className="setup-button" onClick={() => review({
          command: { action: "unlink", githubId, leaveCount }, title: "Unlink GitHub user " + githubId + "?",
          summary: (leaveCount
            ? `You’ll leave ${leaveCount} ${leaveCount === 1 ? "workspace" : "workspaces"} and need a new invitation to rejoin. `
            : "You won’t have repository access until you link GitHub again. ") +
            "Nutshell will clear pending invitations and saved GitHub credentials, invalidate your agent credentials and sign out your other sessions. The GitHub App stays installed. You can still sign in with " +
            (account.passwordSet ? "your password." : "Google."),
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

export function AccountSettings({ initial, github, google, googleResult, externalMail, timeZones }: {
  google?: boolean; googleResult?: "linked" | "error";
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
    if (!pending && message) result.current?.focus();
  }, [pending, message]);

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
        <h2 id="account-profile" tabIndex={-1}>Profile</h2>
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
        <h2 id="account-email" tabIndex={-1}>Sign-in methods</h2>
        <div className="account-method">
          <h3><Mail size={17} strokeWidth={1.5} aria-hidden />Email</h3>
          {account.email ? <>
            <p><strong><bdi>{account.email}</bdi></strong> · Verified</p>
            <p className="account-hint">{externalMail ? "Nutshell sends password links and task emails to this address."
              : "Password links and notifications go to the local mail viewer."}</p>
          </> : account.linked && account.githubId && account.unlinkBlock !== "sign-in"
            ? <AddEmail submit={submit} externalMail={externalMail} name={account.name} />
            : <p>Sign in with GitHub before adding your email address.</p>}
          {feedback("email")}
        </div>
        {account.email && <PasswordAccess email={account.email} passwordSet={account.passwordSet} externalMail={externalMail} />}
        {google && <GoogleAccess account={account} sessionRef={sessionRef} result={googleResult} />}
        <div className="account-method">
          <h3><GitBranch size={17} strokeWidth={1.5} aria-hidden />GitHub connection</h3>
          <GitHubAccount account={account} enabled={github} review={review} />
          {feedback("github")}
        </div>
      </section>
      <section aria-labelledby="account-sessions">
        <h2 id="account-sessions" tabIndex={-1}>Active sessions</h2>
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
        <h2 id="account-download" tabIndex={-1}>Your account data</h2>
        <p>Save a private JSON copy of your profile, GitHub connection status and up to 50 active session summaries.</p>
        <p className="account-hint">For tasks and team notes, open the repository. Download your own messages from each conversation.</p>
        <PersonalDownload source={{ kind: "account" }} sessionRef={sessionRef} />
      </section>
    </fieldset>
    {change && <ReviewDialog change={change} close={() => review(null)} submit={submit} />}
  </>;
}
