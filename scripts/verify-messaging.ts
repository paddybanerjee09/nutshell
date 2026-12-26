import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Locator, Page, Route } from "playwright";
import type { BoardCommand, BoardView } from "../packages/core/src/messaging.ts";
import type { WorkspaceCommand } from "../packages/core/src/workspace-access.ts";
import { checkWidth } from "./verify-account-review.ts";
import { denyWorkspaceFile, personalFile } from "./verify-personal-download.ts";

const origin = "https://127.0.0.1:3443";
const project = "8123";
const studio = "8321";
const repo = origin + "/app/repos/" + project;
const api = (id: string) => origin + "/api/repos/" + id + "/messages";
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true, disabled: false });
const displayed = (page: Page, body: string) => page.getByText(body, { exact: true });

async function membership(page: Page, repositoryId: string, command: WorkspaceCommand) {
  const response = await page.request.post(origin + "/api/workspace-access", {
    headers: { origin, "x-nutshell-session": (await board(page, repositoryId)).sessionRef },
    data: { repositoryId, command }, maxRedirects: 0,
  });
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.json(), { status: "ok" });
}

async function join(owner: Page, member: Page, githubId: string, id: string, name: string) {
  await membership(owner, id, { action: "invite", githubId, role: "member" });
  await member.goto("/app");
  await button(member, "Accept invitation for review-org/" + name).press("Enter");
  await button(member.getByRole("dialog"), "Accept invitation").press("Enter");
  await member.waitForURL(origin + "/app/repos/" + id);
  await member.getByText("Your Nutshell role · Member", { exact: false }).waitFor();
}

async function get(page: Page, id: string, room?: string) {
  const response = await page.request.get(api(id) + (room ? "?room=" + encodeURIComponent(room) : ""), { maxRedirects: 0 });
  assert.equal(response.headers()["cache-control"], "private, no-store");
  return response;
}

async function board(page: Page, id = project, room?: string): Promise<BoardView> {
  const response = await get(page, id, room);
  assert.equal(response.status(), 200);
  const view: BoardView = await response.json();
  assert.equal(view.room.kind === "board", !room);
  if (room) assert.equal(view.room.id, room);
  return view;
}

async function unavailable(page: Page, id: string, room?: string) {
  const response = await get(page, id, room);
  assert.equal(response.status(), 404);
  assert.deepEqual(await response.json(), { status: "unavailable" });
}

async function command(page: Page, id: string, sessionRef: string, data: BoardCommand, denied = false) {
  const response = await page.request.post(api(id), {
    headers: { origin, "x-nutshell-session": sessionRef }, data, maxRedirects: 0,
  });
  assert.equal(response.headers()["cache-control"], "private, no-store");
  if (denied) {
    assert.equal(response.status(), 403);
    assert.deepEqual(await response.json(), { status: "unavailable" });
  } else {
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).status, "ok");
  }
}

export const messagingChecks = { board, command, membership, unavailable };

async function submit(page: Page, control: Locator) {
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url() === api(project) && res.request().method() === "POST"),
    control.click(),
  ]);
  assert.equal(response.status(), 200);
  assert.equal(response.headers()["cache-control"], "private, no-store");
  assert.equal((await response.json()).status, "ok");
  return response.request().postDataJSON() as BoardCommand;
}

async function send(page: Page, body: string) {
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(body);
  const command = await submit(page, button(page, "Send"));
  assert.equal(command.action, "send");
  await displayed(page, body).waitFor();
  return command;
}

async function retry(page: Page, body: string) {
  // Commit the first POST, then lose its response. Retrying must not insert a second row.
  let attempt: BoardCommand | undefined;
  let committed = false;
  async function interrupt(route: Route) {
    if (route.request().method() !== "POST") return route.fallback();
    attempt = route.request().postDataJSON();
    const original = await route.fetch({ maxRedirects: 0 });
    committed = original.status() === 200 && (await original.json()).status === "ok";
    await route.abort("failed");
  }
  await page.route(api(project), interrupt);
  try {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(body);
    await button(page, "Send").click();
    await button(page, "Retry send").waitFor();
    assert.ok(committed);
  } finally {
    await page.unroute(api(project), interrupt);
  }
  const retried = await submit(page, button(page, "Retry send"));
  assert.equal(retried.action, "send");
  assert.deepEqual(retried, attempt);
  await displayed(page, body).waitFor();
  return retried;
}

async function accessLost(page: Page, privateBody: string) {
  await page.bringToFront();
  await page.getByRole("alert").filter({ hasText: "This conversation is unavailable" }).waitFor();
  assert.equal(await displayed(page, privateBody).count(), 0);
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).count(), 0);
}

export async function verifyMessaging(owner: Page, manager: Page, artist: Page, stage: (name: string) => void) {
  stage("messaging invitation and second repository");
  await unavailable(artist, project);
  await join(owner, artist, "7103", project, "review-project");
  // The artist owns only the second repository. Neither the first Owner's
  // transfer guard nor the Manager's existing membership is changed.
  const connection = await artist.request.post(origin + "/api/github/connections", {
    headers: { origin }, maxRedirects: 0, data: { repositoryId: Number(studio), installationId: 8484 },
  });
  assert.equal(connection.status(), 201);
  await join(artist, manager, "7102", studio, "review-studio");
  assert.equal(await manager.getByRole("button", { name: "Disconnect repository", exact: true }).count(), 0);
  await unavailable(owner, studio);
  await manager.goto(repo);
  await manager.getByRole("link", { name: "Messages", exact: true }).press("Enter");
  await manager.waitForURL(repo + "/messages");
  await artist.goto(repo + "/messages");
  await button(artist, "Repository board").waitFor();

  stage("shared board and live mobile refresh");
  const [first, second, third] = await Promise.all([board(owner), board(manager), board(artist)]);
  for (const view of [first, second, third]) {
    assert.equal(view.rooms.length, 1);
    assert.equal(view.room.id, first.room.id);
    assert.equal(view.room.name, "Repository board");
  }
  const announcement = "Calendar review <print> & screen";
  await send(manager, announcement);
  await artist.bringToFront();
  await displayed(artist, announcement).waitFor();
  await artist.setViewportSize({ width: 320, height: 740 });
  await checkWidth(artist);
  await artist.setViewportSize({ width: 1440, height: 900 });
  const publicOnly = await board(owner);
  assert.deepEqual(publicOnly.messages.map(row => row.body), [announcement]);

  stage("direct message retry and unread state");
  const dialog = manager.getByRole("dialog");
  await button(manager, "New direct message").click();
  await dialog.getByRole("combobox", { name: "Teammate" }).selectOption({ label: "GitHub user 7103" });
  await submit(manager, button(dialog, "Start conversation"));
  await button(manager, "GitHub user 7103").waitFor();
  const privateBody = "Check the print margins";
  const retried = await retry(manager, privateBody);
  assert.equal(retried.targetUserId, third.viewer.userId);
  const dm = retried.roomId;
  await command(manager, project, second.sessionRef, retried);
  await artist.bringToFront();
  const thread = button(artist, "GitHub user 7102");
  await thread.getByText("1 unread", { exact: true }).waitFor();
  await thread.click();
  await displayed(artist, privateBody).waitFor();
  assert.equal((await board(artist, project, dm)).messages.length, 1);
  await submit(artist, button(artist, "Mark as read"));
  await artist.getByRole("status").filter({ hasText: /^0 unread$/ }).waitFor();
  const read = await board(artist, project, dm);
  assert.equal(read.room.unread, 0);
  assert.equal(read.readThrough, read.messages[0]!.sequence);

  stage("recover missed messages in order without duplicates");
  const missed = ["Use the wide layout", "Send the final proof"];
  await artist.context().setOffline(true);
  try {
    for (const body of missed) await send(manager, body);
    for (const body of missed) assert.equal(await displayed(artist, body).count(), 0);
  } finally {
    await artist.context().setOffline(false);
  }
  await artist.bringToFront();
  for (const body of missed) await displayed(artist, body).waitFor();
  await artist.getByRole("status").filter({ hasText: /^2 unread$/ }).waitFor();
  const recovered = await board(artist, project, dm);
  assert.deepEqual(recovered.messages.map(message => message.body), [privateBody, ...missed]);
  assert.equal(recovered.room.unread, 2);
  assert.equal(recovered.readThrough, read.readThrough);
  assert.equal(artist.url(), repo + "/messages");

  stage("same direct participants isolated by repository");
  const elsewhere = await board(manager, studio);
  assert.notEqual(elsewhere.room.id, first.room.id);
  assert.ok(elsewhere.sessionRef !== second.sessionRef);
  await command(manager, studio, second.sessionRef, { action: "create", name: "Wrong repository", nonce: randomUUID() }, true);
  assert.equal(elsewhere.people.some(person => person.githubId === first.viewer.githubId), false);
  await command(manager, studio, elsewhere.sessionRef, { action: "direct", userId: third.viewer.userId });
  const other = (await board(artist, studio)).rooms.find(room => room.kind === "direct");
  assert.ok(other && other.id !== dm);
  const otherBody = "Separate studio discussion";
  await command(manager, studio, elsewhere.sessionRef, {
    action: "send", roomId: other.id, nonce: randomUUID(), body: otherBody, targetUserId: third.viewer.userId,
  });
  assert.deepEqual((await board(artist, studio, other.id)).messages.map(msg => msg.body), [otherBody]);
  await unavailable(manager, studio, dm);
  await unavailable(artist, project, other.id);
  await command(manager, studio, elsewhere.sessionRef, { action: "read", roomId: dm, sequence: 1 }, true);

  stage("download only own posts from the selected direct conversation");
  const sent = await personalFile(manager, "messages");
  assert.equal(sent.conversation, "direct");
  assert.deepEqual(sent.records.map(row => row.body).sort(), [privateBody, ...missed].sort());
  const received = await personalFile(artist, "messages");
  assert.equal(received.conversation, "direct");
  assert.deepEqual(received.records, []);
  await denyWorkspaceFile(owner, first.sessionRef, { kind: "messages", roomId: dm });

  stage("private group requires acceptance and starts with fresh history");
  const groupName = "Print handoff";
  const beforeJoin = "Before the invitation";
  const afterJoin = "First shared proof";
  await button(manager, "New group").click();
  await dialog.getByRole("textbox", { name: "Group name" }).fill(groupName);
  await submit(manager, button(dialog, "Create group"));
  await button(manager, groupName).waitFor();
  const group = (await send(manager, beforeJoin)).roomId;
  await button(manager, "Group members").click();
  await dialog.getByRole("combobox", { name: "Teammate" }).selectOption({ label: "GitHub user 7103" });
  await submit(manager, button(dialog, "Invite to group"));
  await button(dialog, "Close").click();
  await artist.bringToFront();
  const accept = button(artist, "Accept invitation to " + groupName);
  await accept.waitFor();
  await unavailable(artist, project, group);
  await submit(artist, accept);
  await button(artist, groupName).waitFor();
  const joined = await board(artist, project, group);
  assert.equal(joined.messages.length, 0);
  assert.ok(joined.participationId);
  const groupPost = await send(manager, afterJoin);
  assert.ok(groupPost.participationId);
  assert.notEqual(groupPost.participationId, joined.participationId);
  await artist.bringToFront();
  await displayed(artist, afterJoin).waitFor();
  assert.equal(await displayed(artist, beforeJoin).count(), 0);
  assert.equal(artist.url(), repo + "/messages");

  stage("download only own posts from the current group");
  const shared = await personalFile(manager, "messages");
  assert.equal(shared.conversation, "group");
  assert.deepEqual(shared.records.map(row => row.body).sort(), [beforeJoin, afterJoin].sort());

  stage("Owner cannot list, preview, read or moderate other private rooms");
  const excluded = await board(owner);
  assert.deepEqual(excluded.rooms, publicOnly.rooms);
  assert.deepEqual(excluded.invitations, []);
  const listing = JSON.stringify(excluded);
  for (const value of [dm, group, groupName, beforeJoin, afterJoin, privateBody, joined.participationId,
    groupPost.participationId, ...missed]) assert.ok(!listing.includes(value));
  for (const roomId of [dm, group]) {
    await unavailable(owner, project, roomId);
    await command(owner, project, first.sessionRef, { action: "delete", roomId, sequence: 1, version: 1 }, true);
  }

  stage("remove active group member and withhold the open conversation");
  await button(manager, "Group members").click();
  await button(dialog, "Remove GitHub user 7103").click();
  const removal = await submit(manager, button(dialog, "Confirm removal"));
  assert.equal(removal.action, "remove");
  assert.equal(removal.expectedState, "joined");
  await accessLost(artist, afterJoin);
  await unavailable(artist, project, group);
  await denyWorkspaceFile(artist, third.sessionRef, { kind: "messages", roomId: group, participationId: joined.participationId });
  await command(artist, project, third.sessionRef, { action: "send", roomId: group,
    participationId: joined.participationId, nonce: randomUUID(), body: "Old draft" }, true);

  stage("remove workspace membership with an active direct conversation");
  await artist.goto(repo + "/messages");
  await thread.click();
  await displayed(artist, privateBody).waitFor();
  await membership(owner, project, { action: "remove", githubId: "7103" });
  await accessLost(artist, privateBody);
  await unavailable(artist, project);
  await unavailable(manager, project, dm);
  await denyWorkspaceFile(manager, second.sessionRef, { kind: "messages", roomId: dm });
  assert.deepEqual((await board(artist, studio, other.id)).messages.map(msg => msg.body), [otherBody]);
  await membership(artist, studio, { action: "remove", githubId: "7102" });
  await unavailable(manager, studio);
  await manager.goto(repo);
  await manager.getByText("Your Nutshell role · Manager", { exact: false }).waitFor();
  console.log("Verified board refresh, retries, unread state, private access, reconnect and two-repository isolation.");
}
