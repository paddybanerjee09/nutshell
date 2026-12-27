"use client";

import { taskLabels, taskPath, type NotificationCommand, type TaskInbox } from "@nutshell/core/task-notifications";
import {
  ArrowLeft, Bell, CalendarClock, CalendarDays, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight,
  CircleAlert, CircleCheck, CircleDot, Clock, Mail, RefreshCw, SlidersHorizontal, Trash2, UserMinus, UserPlus,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useHydrated } from "../../../../use-hydrated";
import { refreshInbox } from "./notification-request";
import { useInboxRefresh } from "./use-inbox-refresh";
import "./notifications.css";

type Entry = TaskInbox["entries"][number];
type Submit = (command: NotificationCommand) => void;
const icon = { "aria-hidden": true, size: 16, strokeWidth: 1.5 } as const;
const eventIcons = {
  assigned: UserPlus, unassigned: UserMinus, deadline: CalendarDays, "due-soon": Clock,
  overdue: CalendarClock, blocked: CircleAlert, status: CircleDot, completed: CircleCheck, deleted: Trash2,
};
const delivery = {
  queued: "Email queued", captured: "Captured in the local mail viewer", accepted: "Accepted by email provider",
  failed: "Email delivery failed",
  cancelled: "Email cancelled", off: "Email off", unverified: "Email address unverified",
} satisfies Record<Entry["mail"], string>;
const messages = {
  read: "Notification marked as read.", "read-all": "All notifications marked as read.",
  retry: "Email queued for retry.", preferences: "Preferences saved.",
} satisfies Record<NotificationCommand["action"], string>;

function Preferences({ inbox, accounts, submit }: { inbox: TaskInbox; accounts: boolean; submit: Submit }) {
  const { email, reminders } = inbox.preferences;
  return <details className="notification-preferences">
    <summary><SlidersHorizontal {...icon} />Notification preferences<ChevronDown {...icon} /></summary>
    <form key={JSON.stringify([email, reminders])} method="post" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      submit({ action: "preferences", email: accounts ? fields.has("email") : email, reminders: fields.has("reminders") });
    }}>
      <p>These settings apply to this repository. Turning off email keeps task updates in your inbox.</p>
      {accounts && <>
        <label><input type="checkbox" name="email" defaultChecked={email} />Email me about task updates</label>
        {!inbox.emailVerified && <p>Verify an address in <a href="/app/account">Account settings</a> to receive email.</p>}
      </>}
      <label><input type="checkbox" name="reminders" defaultChecked={reminders} />Due soon and overdue reminders</label>
      <p>Get a reminder at 09:00 the day before a deadline and the day after if the task is overdue.
        Reminders appear here and, if enabled, by email.</p>
      <p>Time zone · <bdi>{inbox.timeZone}</bdi>{accounts && <> · <a href="/app/account">Change time zone</a></>}</p>
      <button type="submit" className="setup-button">Save preferences</button>
    </form>
  </details>;
}

function NotificationList({ repositoryId, inbox, submit }: { repositoryId: string; inbox: TaskInbox; submit: Submit }) {
  const { entries, timeZone, preferences, emailVerified } = inbox;
  if (!entries.length) return <div className="notification-empty">
    <Bell {...icon} size={18} />
    <strong>No task notifications here.</strong>
    <p>Assignments and updates to your tasks will appear here.</p>
  </div>;
  const dates = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone });
  return <ul className="notification-list" aria-label="Task notifications">
    {entries.map(entry => {
      const reminder = entry.kind === "due-soon" || entry.kind === "overdue";
      const retry = (entry.mail === "failed" || entry.mail === "unverified") && emailVerified && preferences.email &&
        (!reminder || preferences.reminders);
      const heading = "notification-" + entry.id;
      const description = heading + "-kind " + heading + "-title";
      const Icon = eventIcons[entry.kind];
      return <li key={entry.id} data-unread={!entry.read} tabIndex={-1} id={heading}>
        <div className="notification-line">
          <h2 id={heading + "-kind"}><Icon {...icon} />{taskLabels[entry.kind]}<span>{entry.read ? "Read" : "Unread"}</span></h2>
          <time dateTime={entry.createdAt} title={timeZone}>{dates.format(new Date(entry.createdAt))}</time>
        </div>
        {entry.title === null ? <p id={heading + "-title"}>This task is no longer available.</p>
          : <a id={heading + "-title"} className="notification-task" href={taskPath(repositoryId, entry.taskId)}><bdi>{entry.title}</bdi></a>}
        <div className="notification-line">
          <small><Mail {...icon} />{entry.mail === "unverified" && emailVerified ? "Address verified. Email awaiting retry." : delivery[entry.mail]}</small>
          <div className="notification-actions">
            {retry && <button type="button" className="setup-button" aria-describedby={description}
              onClick={() => submit({ action: "retry", id: entry.id })}>Retry email</button>}
            {!entry.read && <button type="button" className="quiet-button" aria-describedby={description}
              onClick={() => submit({ action: "read", id: entry.id })}><Check {...icon} />Mark as read</button>}
          </div>
        </div>
      </li>;
    })}
  </ul>;
}

export function NotificationCentre({ repositoryId, initial, accounts, externalMail }: {
  repositoryId: string; initial: TaskInbox; accounts: boolean; externalMail: boolean;
}) {
  const hydrated = useHydrated();
  const [inbox, setInbox] = useState<TaskInbox | null>(initial);
  const [previous, setPrevious] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const request = useRef<{ controller: AbortController; passive: boolean } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => {
    request.current?.controller.abort();
    request.current = null;
  }, []);

  async function update({ command, page = previous, passive = false }: {
    command?: NotificationCommand; page?: string[]; passive?: boolean;
  } = {}) {
    if (request.current && (passive || !request.current.passive)) return;
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { controller, passive };
    if (!passive) {
      setMessage(undefined);
      setPending(true);
    }
    const response = await refreshInbox({
      repositoryId, sessionRef: initial.sessionRef, command, cursor: page.at(-1),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
    });
    if (controller.signal.aborted) return;
    request.current = null;
    setPending(false);
    if (response.status !== "ready") {
      setInbox(null);
      setMessage({ error: true, text: response.status === "denied"
        ? "Notifications are unavailable. Check your sign-in and workspace access."
        : "Couldn’t refresh notifications. Reload to check the latest updates." });
      return;
    }
    setInbox(response.inbox);
    setPrevious(page);
    if (passive) return;
    setMessage(response.conflict
      ? { text: "This notification changed. Review its current delivery status.", error: true }
      : { text: command ? messages[command.action] : "Notifications refreshed." });
    if (page !== previous) title.current?.focus();
    if (command && "id" in command) document.getElementById("notification-" + command.id)?.focus({ preventScroll: true });
  }
  useInboxRefresh(() => {
    if (inbox) void update({ passive: true });
  });
  const submit: Submit = command => void update({ command });

  if (!inbox) return <>
    <a className="back-link" href="/app">Repositories</a>
    <h1>Task notifications</h1>
    <p role="alert">{message?.text}</p>
    <a className="back-link" href={`/app/repos/${repositoryId}/notifications`}>Reload notifications</a>
  </>;

  return <>
    <a className="back-link" href={`/app/repos/${repositoryId}`}><ArrowLeft {...icon} /><bdi>{inbox.repositoryName}</bdi></a>
    <h1 ref={title} tabIndex={-1}>Task notifications</h1>
    <fieldset disabled={!hydrated || pending}>
      <legend className="sr-only">Repository notifications</legend>
      <div className="notification-layout">
        <aside aria-label="Delivery settings">
          <Preferences inbox={inbox} accounts={accounts} submit={submit} />
          <p className="notification-hint"><Mail {...icon} />{externalMail
            ? "The email provider can accept a message before it reaches your inbox. Nutshell can’t confirm receipt."
            : accounts ? "During private review, email goes only to the local mail viewer. No email leaves this machine."
              : "Email delivery is unavailable on this installation."}</p>
        </aside>
        <div className="notification-feed">
          <div className="notification-line notification-heading">
            <strong role="status">{inbox.unread} unread</strong>
            <div className="notification-actions">
              <button type="button" className="quiet-button" onClick={() => void update()}><RefreshCw {...icon} />Refresh</button>
              <button type="button" className="setup-button" disabled={inbox.unread === 0}
                onClick={() => submit({ action: "read-all" })}><CheckCheck {...icon} />Mark all as read</button>
            </div>
          </div>
          {(pending || message) && <p role={message?.error ? "alert" : "status"}>{pending ? "Updating notifications…" : message?.text}</p>}
          <NotificationList repositoryId={repositoryId} inbox={inbox} submit={submit} />
          {(previous.length > 0 || inbox.next) && <nav aria-label="Notification pages" className="notification-line notification-paging">
            <button type="button" className="setup-button" disabled={!previous.length}
              onClick={() => void update({ page: previous.slice(0, -1) })}><ChevronLeft {...icon} />Newer notifications</button>
            <span>Page {previous.length + 1}</span>
            <button type="button" className="setup-button" disabled={!inbox.next}
              onClick={() => inbox.next && void update({ page: [...previous, inbox.next] })}>Older notifications<ChevronRight {...icon} /></button>
          </nav>}
        </div>
      </div>
    </fieldset>
  </>;
}
