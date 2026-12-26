import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";
import { checkWidth } from "./verify-account-review.ts";

const origin = "https://127.0.0.1:3443";
const repo = origin + "/app/repos/8123";
const api = origin + "/api/repos/8123";
const button = (view: Page | Locator, name: string) => view.getByRole("button", { name, exact: true, disabled: false });
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function save(page: Page, endpoint: string, method: string, control: Locator, expected: number) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === api + endpoint && r.request().method() === method),
    control.press("Enter"),
  ]);
  assert.equal(response.status(), expected);
  assert.equal(response.headers()["cache-control"], "private, no-store");
  return response.json();
}

async function open(page: Page, name: string) {
  await page.locator('.workspace-shell[aria-busy="false"]').waitFor();
  await button(page.getByRole("navigation", { name: "Workspace controls" }), name).click();
  return region(page, name);
}

export async function verifyConnectedWork(owner: Page, manager: Page, stage: (name: string) => void) {
  stage("Manager loads eligible assignees");
  await manager.goto(repo + "/workspace");
  const tasks = await open(manager, "Team tasks");
  const initial = await manager.request.get(api + "/tasks");
  assert.equal(initial.status(), 200);
  const { members, sourceRevision, workspaceRole } = await initial.json();
  assert.equal(workspaceRole, "manager");
  const target = members.find((member: { role: string }) => member.role === "owner");
  assert.ok(target);
  const title = "Review weekday columns";
  const deadline = "2032-02-29";
  const blocker = "Waiting for print dimensions";
  stage("Manager assigns owner without GitHub write");
  await button(tasks, "New task").click();
  await tasks.getByLabel("Title", { exact: true }).fill(title);
  await tasks.getByLabel("Assignee", { exact: true }).selectOption(target.id);
  await tasks.getByLabel("Deadline", { exact: true }).fill(deadline);
  await tasks.getByRole("checkbox", { name: "Calendar", exact: true }).check();
  const { task } = await save(manager, "/tasks", "POST", button(tasks, "Save task"), 201);
  assert.deepEqual([task.version, task.assigneeId, task.entityIds, task.deadline], [1, target.id, ["calendar"], deadline]);
  const endpoint = "/tasks/" + task.id;
  const link = repo + "/workspace?task=" + task.id;
  const anchor = tasks.getByRole("link", { name: "Task link" });
  await anchor.waitFor();
  assert.equal(new URL((await anchor.getAttribute("href"))!, origin).href, link);
  await button(tasks, "Edit task").click();
  const revised = "Review the weekly calendar";
  await tasks.getByLabel("Title", { exact: true }).fill(revised);

  stage("Owner opens exact task and reports a blocker");
  await owner.goto(link);
  const other = region(owner, "Team tasks");
  await other.getByRole("heading", { name: title }).waitFor();
  await button(other, "Edit task").click();
  await other.getByLabel("Status", { exact: true }).selectOption("blocked");
  await other.getByLabel("Blocker reason", { exact: true }).fill(blocker);
  await save(owner, endpoint, "PATCH", button(other, "Save task"), 200);
  stage("Manager reconciles concurrent task edits");
  const response = await save(manager, endpoint, "PATCH", button(tasks, "Save task"), 409);
  assert.equal(response.attempted.changes.title, revised);
  await button(tasks, "Keep edits with version 2").click();
  assert.equal(await tasks.getByLabel("Blocker reason", { exact: true }).inputValue(), blocker);
  const { task: result } = await save(manager, endpoint, "PATCH", button(tasks, "Save task"), 200);
  assert.deepEqual([result.version, result.title, result.blocker, result.deadline], [3, revised, blocker, deadline]);
  stage("Source linked task brief");
  // Keep the user's operating system clipboard untouched.
  await manager.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); });
  await button(tasks, "Copy task brief").click();
  const brief = await tasks.getByRole("textbox", { name: "Task brief", exact: true }).inputValue();
  for (const value of [link, sourceRevision, revised, blocker, deadline]) assert.ok(brief.includes(value));
  await manager.setViewportSize({ width: 320, height: 740 });
  await checkWidth(manager);
  await manager.setViewportSize({ width: 1440, height: 900 });

  stage("Structured team note");
  const notes = await open(manager, "Team notes");
  await button(notes, "New note").click();
  await notes.getByRole("textbox", { name: "Title", exact: true }).fill("Calendar handoff");
  await notes.getByRole("textbox", { name: "Note body", exact: true }).fill("Confirm the print layout.");
  const { note } = await save(manager, "/notes", "POST", button(notes, "Save note"), 201);
  const saved = await open(owner, "Team notes");
  await button(saved, "Calendar handoff").click();
  await saved.getByText("Confirm the print layout.", { exact: true }).waitFor();
  await checkWidth(owner);
  await manager.goto(repo);
  await owner.goto(repo);
  console.log("Verified Manager assignment, scoped task link, conflict recovery, calendar brief and structured note.");
  return { endpoint, noteId: note.id, link };
}

export async function verifyReadOnlyWork(page: Page, work: Awaited<ReturnType<typeof verifyConnectedWork>>) {
  const listing = await page.request.get(api + "/tasks");
  assert.equal(listing.status(), 200);
  const headers = { origin, "x-nutshell-session": (await listing.json()).sessionRef };
  assert.equal((await page.request.patch(api + work.endpoint, {
    headers, data: { version: 3, changes: { status: "done" } },
  })).status(), 403);
  assert.equal((await page.request.delete(api + "/notes/" + work.noteId, { headers, data: { version: 1 } })).status(), 403);
  await page.goto(work.link);
  const tasks = region(page, "Team tasks");
  await tasks.getByRole("heading", { name: "Review the weekly calendar" }).waitFor();
  assert.equal(await tasks.getByRole("button", { name: /^(New task|Edit task|Delete task)$/ }).count(), 0);
  await checkWidth(page);
  await page.goto(repo);
  await page.getByText("Your Nutshell role · Viewer", { exact: false }).waitFor();
}
