import type { NotificationCommand, TaskInbox } from "@nutshell/core/task-notifications";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationCentre } from "./notification-centre";
import { NotificationLink } from "./notification-link";
import { refreshInbox, unreadCount } from "./notification-request";
import NotificationsPage from "./page";

const { config, getTaskInbox } = vi.hoisted(() => ({ config: vi.fn(), getTaskInbox: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/task-notifications", () => ({ getTaskInbox }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../../../../brand", () => ({ SiteHeader: () => null }));

const repositoryId = "71";
const params = { params: Promise.resolve({ repositoryId }) };
const sessionRef = "a".repeat(43);
const cursor = "8b2dca24-7f58-4056-8800-81e10df37f5c";
const entry: TaskInbox["entries"][number] = {
  id: "8921b513-279f-40b2-ad1a-80299ae2907d", kind: "assigned", createdAt: "2026-12-26T09:01:00Z",
  taskId: "0c631201-d328-446c-938b-3b15272ef2ba", title: "Review <icons>", read: false, mail: "failed",
};
const inbox: TaskInbox = {
  repositoryName: "orchard", sessionRef, next: cursor, unread: 1, timeZone: "Europe/London",
  entries: [entry], preferences: { email: true, reminders: true }, emailVerified: true,
};
const endpoint = "/api/repos/71/notifications";
const input = { repositoryId, sessionRef, signal: new AbortController().signal };
const render = (view: Partial<TaskInbox>) => renderToStaticMarkup(
  <NotificationCentre repositoryId={repositoryId} initial={{ ...inbox, ...view }} accounts externalMail={false} />,
);

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({ mode: "live", githubApp: {}, reviewMail: {} });
});

describe("connected task notifications", () => {
  it("links the overview to a private centre and shows the repository, task, delivery and preference details", async () => {
    const overview = renderToStaticMarkup(<NotificationLink repositoryId={repositoryId} />);
    expect(overview).toContain('href="/app/repos/71/notifications"');
    getTaskInbox.mockResolvedValueOnce(inbox);
    const html = renderToStaticMarkup(await NotificationsPage(params));
    for (const value of ["orchard", "Task assigned to you", "1 unread", "Review &lt;icons&gt;", "Mark all as read",
      "Mark as read", "Notification preferences", "Europe/London", "09:00", "Older notifications", "Retry email", "local mail viewer"]) {
      expect(html).toContain(value);
    }
    expect(html).toContain('href="/app/repos/71/workspace?task=' + entry.taskId + '"');
    expect(html).not.toContain(sessionRef);
    expect(html).not.toContain(cursor);
  });

  it("distinguishes provider acceptance from inbox receipt and local capture", async () => {
    config.mockReturnValue({ mode: "live", githubApp: {}, smtp: { password: "private-smtp" } });
    getTaskInbox.mockResolvedValueOnce({ ...inbox, entries: [{ ...entry, mail: "accepted" }] });
    const html = renderToStaticMarkup(await NotificationsPage(params));
    expect(html).toContain("Accepted by email provider");
    expect(html).toContain("Nutshell can’t confirm receipt.");
    expect(html).toContain("Email me about task updates");
    expect(html).not.toMatch(/Retry email|local mail viewer|private-smtp|delivered/u);
  });

  it("withholds the inbox in fixture or disconnected modes, including on direct links", async () => {
    for (const mode of ["local-alpha", "live"]) {
      config.mockReturnValueOnce({ mode, reviewMail: {} });
      await expect(NotificationsPage(params)).rejects.toThrow("not-found");
    }
    expect(getTaskInbox).not.toHaveBeenCalled();
    getTaskInbox.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("sensitive"));
    await expect(NotificationsPage(params)).rejects.toThrow("not-found");
    const outage = renderToStaticMarkup(await NotificationsPage(params));
    expect(outage).toContain("temporarily unavailable");
    expect(outage).not.toMatch(/sensitive|orchard|workspace\?task/u);
  });

  it("omits stale links, hides actions on read items and gives an empty state", () => {
    const html = render({ entries: [{ ...entry, kind: "deleted", title: null, read: true, mail: "captured" }], next: null, unread: 0 });
    expect(html).toContain("Task deleted");
    expect(html).toContain("This task is no longer available");
    expect(html).toContain("Captured in the local mail viewer");
    expect(html).not.toMatch(/workspace\?task|Retry email|Mark as read|Older notifications/u);
    expect(render({ entries: [], next: null, unread: 0 })).toContain("No task notifications here");
  });

  it("offers retry only where allowed, including after verifying an email address", () => {
    const entries = [{ ...entry, mail: "unverified" as const }];
    const unverified = render({ entries, emailVerified: false });
    expect(unverified).toContain("Account settings");
    expect(unverified).not.toContain("Retry email");
    expect(render({ entries })).toContain("Retry email");
    expect(render({ preferences: { email: false, reminders: true } })).not.toContain("Retry email");
    expect(render({ entries: [{ ...entry, kind: "overdue" }], preferences: { email: true, reminders: false } })).not.toContain("Retry email");
  });
});

describe("notification requests", () => {
  it("sends a single scoped command then reloads the visible page without placing credentials in links", async () => {
    const command: NotificationCommand = { action: "read", id: entry.id };
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status: "ok" })).mockResolvedValueOnce(Response.json(inbox));
    await expect(refreshInbox({ ...input, command, cursor }, send)).resolves.toEqual({ status: "ready", inbox, conflict: false });
    expect(send.mock.calls.map(([path]) => path)).toEqual([endpoint, endpoint + "?before=" + cursor]);
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      method: "POST", headers: { "x-nutshell-session": sessionRef, "Content-Type": "application/json" }, body: JSON.stringify(command),
    });
    for (const [, options] of send.mock.calls) {
      expect(options).toMatchObject({ cache: "no-store", redirect: "error", credentials: "same-origin" });
    }
  });

  it("does not retain the old account’s inbox after denial or an account switch", async () => {
    for (const send of [
      async () => Response.json({ ...inbox, sessionRef: "b".repeat(43) }),
      async () => Response.json({ status: "unavailable" }, { status: 404 }),
    ]) await expect(refreshInbox(input, send)).resolves.toEqual({ status: "denied" });
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status: "unavailable" }, { status: 403 }));
    await expect(refreshInbox({ ...input, command: { action: "read-all" } }, send)).resolves.toEqual({ status: "denied" });
    expect(send).toHaveBeenCalledTimes(1);
    await expect(refreshInbox(input, async () => { throw new Error("private details"); })).resolves.toEqual({ status: "unavailable" });
  });

  it("refreshes a superseded retry without confirming delivery and distinguishes zero unread from unavailable", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({}, { status: 409 }))
      .mockResolvedValueOnce(Response.json(inbox)).mockResolvedValueOnce(Response.json({ unread: 0 }))
      .mockResolvedValueOnce(Response.json({ unread: 4 }, { status: 403 }));
    await expect(refreshInbox({ ...input, command: { action: "retry", id: entry.id } }, send))
      .resolves.toEqual({ status: "ready", inbox, conflict: true });
    await expect(unreadCount(repositoryId, input.signal, send)).resolves.toBe(0);
    await expect(unreadCount(repositoryId, input.signal, send)).resolves.toBeNull();
    expect(send.mock.calls.at(-1)?.[0]).toBe(endpoint + "?count=1");
  });
});
