import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { TaskInbox } from "../packages/core/src/task-notifications.ts";
import type { Page } from "playwright";
import { checkWidth } from "./verify-account-review.ts";

const origin = "https://127.0.0.1:3443";
const repo = origin + "/app/repos/8123";
const api = origin + "/api/repos/8123";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true, disabled: false });

async function read(page: Page): Promise<TaskInbox> {
  const response = await page.request.get(api + "/notifications");
  assert.equal(response.status(), 200);
  assert.equal(response.headers()["cache-control"], "private, no-store");
  return response.json();
}

async function delivered(page: Page, id: string, kind: string) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const item = (await read(page)).entries.find(item => item.taskId === id && item.kind === kind);
    assert.ok(item);
    if (item.mail === "captured") return;
    assert.equal(item.mail, "queued");
    await delay(500);
  }
  throw new Error("No timely local acknowledgement.");
}

export async function verifyTaskNotifications(owner: Page, manager: Page, viewer: Page,
  key: string, email: string, link: string, stage: (name: string) => void) {
  const title = "Review the weekly calendar";
  const taskId = new URL(link).searchParams.get("task")!;
  stage("verify private assignment capture");
  await delivered(owner, taskId, "assigned");
  await viewer.goto("/");
  await viewer.getByLabel("Viewer key").fill(key);
  await button(viewer, "Open inbox").click();
  const message = viewer.locator('article[data-task-mail="assigned"]').filter({ hasText: email });
  await message.waitFor();
  const href = await message.getByRole("link", { name: "Open task in Nutshell" }).getAttribute("href");
  assert.equal(href, link);
  assert.ok((await message.locator("pre").textContent())?.includes(link));
  for (const value of [title, "Review weekday columns", "Waiting for print dimensions", "review-org/"]) {
    assert.ok(!(await message.textContent())?.includes(value));
  }
  await viewer.getByRole("link", { name: "Lock inbox" }).click();
  await viewer.getByLabel("Viewer key").waitFor();

  stage("open mobile inbox and mark assignment read");
  await owner.getByRole("link", { name: "Notifications", exact: true }).press("Enter");
  await owner.getByRole("heading", { name: "Task notifications" }).waitFor();
  await owner.getByText("1 unread", { exact: true }).waitFor();
  await owner.getByText("Captured in the local mail viewer", { exact: true }).waitFor();
  const entry = owner.getByRole("link", { name: title });
  assert.equal(new URL((await entry.getAttribute("href"))!, origin).href, link);
  await checkWidth(owner);
  await button(owner, "Mark as read").press("Enter");
  await owner.getByText("0 unread", { exact: true }).waitFor();
  await owner.locator("summary").filter({ hasText: "Notification preferences" }).click();
  await owner.getByLabel("Due soon and overdue reminders").uncheck();
  await button(owner, "Save preferences").click();
  await owner.getByText("Preferences saved.", { exact: true }).waitFor();
  assert.deepEqual((await read(owner)).preferences, { email: true, reminders: false });
  await checkWidth(owner);
  await entry.click();
  await owner.getByRole("heading", { name: title }).waitFor();

  stage("validate reassignment and deadline recipients");
  const listing = await (await manager.request.get(api + "/tasks")).json();
  const original = listing.tasks.find((task: { id: string }) => task.id === taskId);
  assert.ok(original);
  const created = await manager.request.post(api + "/tasks", {
    headers: { origin, "x-nutshell-session": listing.sessionRef },
    data: { title: "Check weekly layout", assigneeId: original.assigneeId, deadline: "2032-03-02" },
  });
  assert.equal(created.status(), 201);
  const { task } = await created.json();
  const edit = async (page: Page, version: number, changes: Record<string, string>) => {
    const headers = { origin, "x-nutshell-session": (await read(page)).sessionRef };
    const result = await page.request.patch(api + "/tasks/" + task.id, { headers, data: { version, changes } });
    assert.equal(result.status(), 200);
  };
  await delivered(owner, task.id, "assigned");
  await edit(manager, 1, { deadline: "2032-03-03" });
  await delivered(owner, task.id, "deadline");
  await edit(manager, 2, { assigneeId: listing.viewerId });
  await delivered(owner, task.id, "unassigned");
  await edit(owner, 3, { status: "done" });
  const received = async (page: Page) => (await read(page)).entries.filter(entry => entry.taskId === task.id)
    .map(entry => entry.kind).sort();
  assert.deepEqual(await received(owner), ["assigned", "deadline", "unassigned"]);
  assert.deepEqual(await received(manager), ["assigned", "completed"]);
  stage("mark all notices and check exact task link");
  await owner.goto(repo + "/notifications");
  await button(owner, "Mark all as read").click();
  await owner.getByText("0 unread", { exact: true }).waitFor();
  assert.ok((await read(manager)).unread > 0);
  await owner.goto(repo);
  return href;
}
