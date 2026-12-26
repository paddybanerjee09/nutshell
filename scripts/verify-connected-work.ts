import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";
import { populateWorkLists } from "./verify-account-backup.ts";
import { checkWidth } from "./verify-account-review.ts";
import { personalFile } from "./verify-personal-download.ts";

const origin = "https://127.0.0.1:3443";
const repo = origin + "/app/repos/8123";
const api = origin + "/api/repos/8123";
const button = (view: Page | Locator, name: string) => view.getByRole("button", { name, exact: true, disabled: false });
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function submit(page: Page, endpoint: string, method: string, control: Locator, expected: number) {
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
  const { task } = await submit(manager, "/tasks", "POST", button(tasks, "Save task"), 201);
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
  await submit(owner, endpoint, "PATCH", button(other, "Save task"), 200);
  stage("Manager reconciles concurrent task edits");
  const response = await submit(manager, endpoint, "PATCH", button(tasks, "Save task"), 409);
  assert.equal(response.attempted.changes.title, revised);
  await button(tasks, "Keep edits with version 2").click();
  assert.equal(await tasks.getByLabel("Blocker reason", { exact: true }).inputValue(), blocker);
  const { task: result } = await submit(manager, endpoint, "PATCH", button(tasks, "Save task"), 200);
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
  const { note } = await submit(manager, "/notes", "POST", button(notes, "Save note"), 201);
  const saved = await open(owner, "Team notes");
  await button(saved, "Calendar handoff").click();
  await saved.getByText("Confirm the print layout.", { exact: true }).waitFor();
  await checkWidth(owner);
  await manager.goto(repo);
  await owner.goto(repo);
  console.log("Verified Manager assignment, scoped task link, conflict recovery, calendar brief and structured note.");
  return { endpoint, noteId: note.id, link };
}

async function verifyStalePage(page: Page, panel: Locator) {
  // A second request edits the last displayed row while this tab still has its old cursor.
  const listing = await page.request.get(api + "/tasks");
  assert.equal(listing.status(), 200);
  const { tasks, sessionRef } = await listing.json();
  const anchor = tasks.at(-1);
  assert.match(anchor.title, /^Review layout [0-9]+$/u);
  assert.equal(anchor.assigneeId, null);
  const title = "Revised layout review";
  const updated = await page.request.patch(api + "/tasks/" + anchor.id, {
    headers: { origin, "x-nutshell-session": sessionRef }, maxRedirects: 0, data: { version: 1, changes: { title } },
  });
  assert.equal(updated.status(), 200);
  await submit(page, "/tasks/search", "POST", button(panel, "Next tasks"), 400);
  await panel.getByRole("alert").filter({ hasText: "Refresh tasks" }).waitFor();
  await button(panel, "Refresh tasks").press("Enter");
  await button(panel, title).waitFor();
}

async function verifyFilteredConflict(page: Page, panel: Locator) {
  const query = panel.getByRole("searchbox", { name: "Search tasks" });
  await query.fill("Revised layout review");
  const { tasks, sessionRef } = await submit(page, "/tasks/search", "POST", query, 200);
  assert.equal(tasks.length, 1);
  const [task] = tasks;
  await button(panel, "Edit task").click();
  const title = panel.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("Unpublished layout change");
  const endpoint = "/tasks/" + task.id;
  const updated = await page.request.patch(api + endpoint, {
    headers: { origin, "x-nutshell-session": sessionRef }, maxRedirects: 0,
    data: { version: task.version, changes: { title: "Second layout revision" } },
  });
  assert.equal(updated.status(), 200);
  await submit(page, endpoint, "PATCH", button(panel, "Save task"), 409);
  await panel.getByText("No tasks match these filters.", { exact: true }).waitFor();
  assert.equal(await title.inputValue(), "Unpublished layout change");
  await panel.getByRole("heading", { name: "Second layout revision" }).waitFor();
  await button(panel, "Cancel task edits").press("Enter");
  assert.equal(await button(panel, "Second layout revision").count(), 0);
  await button(panel, "Clear task filters").press("Enter");
  await button(panel, "Second layout revision").waitFor();
}

async function verifyPaging(page: Page, kind: "tasks" | "notes", title: string, size: number, remaining: number) {
  const panel = await open(page, "Team " + kind);
  const next = button(panel, "Next " + kind);
  const rows = panel.getByRole("list", { name: "Repository " + kind }).getByRole("button");
  await next.waitFor();
  assert.equal(await rows.count(), size);
  assert.equal(await button(panel, title).count(), 0);
  if (kind === "tasks") await verifyStalePage(page, panel);
  const last = await submit(page, "/" + kind + "/search", "POST", next, 200);
  assert.equal(last.truncated, false);
  await button(panel, title).waitFor();
  assert.equal(await rows.count(), remaining);
  await button(panel, "Previous " + kind).press("Enter");
  await rows.nth(size - 1).waitFor();
  await next.waitFor();
  assert.equal(await rows.count(), size);
  assert.equal(await button(panel, title).count(), 0);
  return panel;
}

export async function verifyWorkSearch(manager: Page, directory: string, noteId: string, stage: (name: string) => void) {
  stage("populate isolated work lists beyond their page limits");
  await populateWorkLists(directory);
  await manager.goto(repo + "/workspace");
  stage("recover from a changed page boundary and navigate 202 tasks");
  const task = "Review the weekly calendar";
  const tasks = await verifyPaging(manager, "tasks", task, 200, 2);
  stage("preserve edits when a concurrent update moves a task outside the search");
  await verifyFilteredConflict(manager, tasks);
  stage("filter older tasks and search blocker reasons");
  const status = tasks.getByLabel("Task status", { exact: true });
  const clear = button(tasks, "Clear task filters");
  const empty = tasks.getByText("No tasks match these filters.", { exact: true });
  await status.selectOption("blocked");
  await button(tasks, task).waitFor();
  await tasks.getByLabel("Task assignee", { exact: true }).selectOption("unassigned");
  await empty.waitFor();
  await clear.press("Enter");
  await button(tasks, "Next tasks").waitFor();
  assert.equal(await status.inputValue(), "");
  const query = tasks.getByRole("searchbox", { name: "Search tasks" });
  await query.fill("PRINT DIMENSIONS");
  const match = await submit(manager, "/tasks/search", "POST", query, 200);
  assert.deepEqual(match.tasks.map((row: { title: string }) => row.title), [task]);
  await tasks.getByRole("heading", { name: task }).waitFor();
  await tasks.getByLabel("Task deadline", { exact: true }).selectOption("none");
  await empty.waitFor();
  assert.equal(await tasks.getByRole("heading", { name: task }).count(), 0);
  await clear.press("Enter");
  await button(tasks, "Next tasks").waitFor();
  assert.equal(await query.inputValue(), "");

  stage("navigate 51 notes and search structured text");
  const notes = await verifyPaging(manager, "notes", "Calendar handoff", 50, 1);
  const search = notes.getByRole("searchbox", { name: "Search notes" });
  await search.fill("missing text");
  await search.press("Enter");
  await notes.getByText("No notes match this search.", { exact: true }).waitFor();
  await search.fill("PRINT LAYOUT");
  const found = await submit(manager, "/notes/search", "POST", search, 200);
  assert.deepEqual(found.notes.map((row: { id: string }) => row.id), [noteId]);
  await notes.getByText("Confirm the print layout.", { exact: true }).waitFor();
  stage("edit an older search result and reopen the first page");
  await button(notes, "Edit note").click();
  const title = "Approved calendar handoff";
  await notes.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  assert.ok(await search.isDisabled());
  const { note } = await submit(manager, "/notes/" + noteId, "PATCH", button(notes, "Save note"), 200);
  assert.deepEqual([note.id, note.version, note.title], [noteId, 2, title]);
  await button(notes, title).waitFor();
  await button(notes, "Clear note search").press("Enter");
  await notes.getByRole("list", { name: "Repository notes" }).getByRole("button").nth(49).waitFor();
  await button(notes, "Next notes").waitFor();
  assert.equal(await search.inputValue(), "");
  await button(notes, title).waitFor();
  await checkWidth(manager);
  await manager.goto(repo);
  stage("download all 202 created tasks across three private pages");
  const taskFile = await personalFile(manager, "tasks", 3);
  assert.equal(taskFile.records.length, 202);
  assert.equal(new Set(taskFile.records.map(row => row.title)).size, 202);
  assert.equal(taskFile.records.find(row => row.title === task)?.blocker, "Waiting for print dimensions");
  assert.equal(taskFile.records.find(row => row.title === "Check weekly layout")?.status, "done");
  stage("download all 51 created notes including the revised document");
  const noteFile = await personalFile(manager, "notes", 2);
  assert.equal(noteFile.records.length, 51);
  assert.equal(new Set(noteFile.records.map(row => row.title)).size, 51);
  const revised = noteFile.records.find(row => row.title === title);
  assert.ok(revised);
  assert.equal(revised.version, 2);
  assert.ok(JSON.stringify(revised.content).includes("Confirm the print layout."));
  console.log("Verified private paging, task filters, blocker and note body search, empty states and an older note edit.");
}

export async function verifyReadOnlyWork(page: Page, work: Awaited<ReturnType<typeof verifyConnectedWork>>) {
  const listing = await page.request.get(api + "/tasks");
  assert.equal(listing.status(), 200);
  const headers = { origin, "x-nutshell-session": (await listing.json()).sessionRef };
  assert.equal((await page.request.patch(api + work.endpoint, {
    headers, data: { version: 3, changes: { status: "done" } },
  })).status(), 403);
  assert.equal((await page.request.delete(api + "/notes/" + work.noteId, { headers, data: { version: 2 } })).status(), 403);
  await page.goto(work.link);
  const tasks = region(page, "Team tasks");
  await tasks.getByRole("heading", { name: "Review the weekly calendar" }).waitFor();
  assert.equal(await tasks.getByRole("button", { name: /^(New task|Edit task|Delete task)$/ }).count(), 0);
  await checkWidth(page);
  const last = await submit(page, "/tasks/search", "POST", button(tasks, "Next tasks"), 200);
  assert.equal(last.workspaceRole, "viewer");
  assert.equal(last.tasks.length, 2);
  await button(tasks, "Check weekly layout").waitFor();
  assert.equal(await button(tasks, "Review the weekly calendar").count(), 0);
  await checkWidth(page);
  await page.goto(repo);
  await page.getByText("Your Nutshell role · Viewer", { exact: false }).waitFor();
}
