import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request, type Locator, type Page } from "playwright";
import { checkWidth } from "./verify-account-review.ts";
import { messagingChecks } from "./verify-messaging.ts";

const { board, command, membership, unavailable } = messagingChecks;
const origin = "https://127.0.0.1:3443";
const id = "8321";
const name = "review-org/review-studio";
const repository = origin + "/app/repos/" + id;
const api = origin + "/api/repos/" + id;
const endpoint = api + "/connection";
const access = origin + "/api/workspace-access";
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true, disabled: false });

// Capture a valid pending invitation from the recipient's own UI. Simulate
// losing connectivity before it reaches the server, then replay it later.
async function pendingAcceptance(owner: Page, recipient: Page) {
  await membership(owner, id, { action: "invite", githubId: "7102", role: "member" });
  const page = await recipient.context().newPage();
  try {
    await page.goto(origin + "/app");
    await button(page, "Accept invitation for " + name).click();
    await page.route(access, route => route.abort("failed"));
    const [attempt] = await Promise.all([
      page.waitForRequest(req => req.url() === access && req.method() === "POST"),
      button(page.getByRole("dialog"), "Accept invitation").click(),
    ]);
    const data = attempt.postDataJSON();
    assert.equal(data.repositoryId, id);
    assert.equal(data.command.action, "accept");
    assert.ok(data.command.id);
    const ref = await attempt.headerValue("x-nutshell-session");
    assert.ok(ref);
    return { data, headers: { origin, "x-nutshell-session": ref } };
  } finally {
    await page.close();
  }
}

async function issueCredential(owner: Page) {
  await owner.getByText("No agent credentials yet.", { exact: true }).waitFor();
  await owner.getByLabel("Agent name", { exact: true }).fill("Studio capture");
  await button(owner, "Create credential").click();
  const dialog = owner.getByRole("dialog", { name: "Save your agent token" });
  const token = await dialog.getByLabel("Agent token", { exact: true }).inputValue();
  assert.ok(/^nsa_[a-zA-Z0-9_-]{43}$/u.test(token));
  await button(dialog, "Done").click();
  // Use only synthetic pixels. Keep the bearer separate from browser cookies
  // and omit all credential values from the verification output.
  const content = await owner.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 6;
    canvas.height = 4;
    canvas.getContext("2d")!.fillRect(0, 0, 6, 4);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const data = { repository: name, mimeType: "image/png", content, capture: {
    entity_id: "studio", route: "/studio", state: "first connection", environment: "controlled", method: "import",
    viewport: { width: 6, height: 4 }, source_revision: "c".repeat(40), source_digest: "d".repeat(64),
    captured_at: new Date().toISOString(),
  } };
  return async (expected: 200 | 403) => {
    const agent = await request.newContext({ ignoreHTTPSErrors: true });
    try {
      const response = await agent.post(api + "/evidence", {
        headers: { authorization: "Bearer " + token }, maxRedirects: 0, data,
      });
      assert.equal(response.status(), expected);
      assert.equal(response.headers()["cache-control"], "private, no-store");
      const result = await response.json();
      if (expected === 403) {
        assert.deepEqual(result, { status: "unavailable" });
        return;
      }
      assert.equal(result.status, "ready");
      assert.ok(/^asset_[0-9a-f-]{36}$/u.test(result.evidence.asset_id));
      const asset = api + "/evidence/" + result.evidence.asset_id;
      assert.equal((await owner.request.get(asset)).status(), 200);
      return asset;
    } finally {
      await agent.dispose();
    }
  };
}

async function confirm(owner: Page, action: "disconnect" | "reconnect") {
  const disconnect = action === "disconnect";
  const label = (disconnect ? "Disconnect" : "Reconnect") + " repository";
  const dialog = owner.getByRole("dialog", { name: label, exact: true });
  await button(owner, label).press("Enter");
  await dialog.getByText(name, { exact: true }).waitFor();
  await checkWidth(owner);
  await button(dialog, "Cancel").press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await button(owner, label).press("Enter");
  // Capture before location.replace releases the previous page's responses.
  const [captured] = await Promise.all([
    owner.waitForResponse(res => res.url() === endpoint && res.request().method() === "POST").then(async response => {
      assert.equal(response.status(), 200);
      assert.equal(response.headers()["cache-control"], "private, no-store");
      assert.deepEqual(await response.json(), { status: disconnect ? "disconnected" : "connected", repositoryId: id });
      return response.request();
    }),
    button(dialog, disconnect ? "Confirm disconnection" : "Confirm reconnection").press("Enter"),
  ]);
  const ref = captured.headers()["x-nutshell-session"];
  assert.ok(ref && /^[\w-]{43}$/u.test(ref));
  const data = captured.postDataJSON();
  assert.ok(Number.isInteger(data.connectionEpoch) && data.connectionEpoch > 0);
  assert.deepEqual(data, { action, connectionEpoch: data.connectionEpoch, ...(!disconnect && { installationId: 8484 }) });
  await owner.waitForURL(disconnect ? origin + "/app" : repository);
  return { epoch: data.connectionEpoch as number, async replay(as: Page) {
    const response = await as.request.post(endpoint, { headers: { origin, "x-nutshell-session": ref }, data, maxRedirects: 0 });
    assert.equal(response.status(), as === owner ? 409 : 403);
    assert.equal(response.headers()["cache-control"], "private, no-store");
    assert.deepEqual(await response.json(), { status: "unavailable" });
  } };
}

export async function verifyLifecycle(projectOwner: Page, reader: Page, owner: Page, stage: (name: string) => void) {
  stage("studio Owner creates a board post, pending invitation and upload credential");
  const project = await board(projectOwner);
  const unchanged = async () => {
    const current = await board(projectOwner);
    assert.deepEqual(current.room, project.room);
    assert.deepEqual(current.messages, project.messages);
    assert.ok(current.sessionRef === project.sessionRef);
    assert.equal((await board(reader)).role, "manager");
  };
  const prior = await board(owner, id);
  assert.equal(prior.role, "owner");
  const body = "Studio handoff before disconnection";
  const message = { action: "send", roomId: prior.room.id, nonce: randomUUID(), body } as const;
  await command(owner, id, prior.sessionRef, message);
  assert.deepEqual((await board(owner, id)).messages.map(row => row.body), [body]);
  const invitation = await pendingAcceptance(owner, reader);
  await owner.goto(repository);
  await button(owner, "Revoke invitation for GitHub user 7102").waitFor();
  const upload = await issueCredential(owner);
  const asset = await upload(200);
  assert.ok(asset);

  stage("confirm studio disconnection and verify neighboring repository access");
  await owner.setViewportSize({ width: 320, height: 740 });
  const disconnected = await confirm(owner, "disconnect");
  await owner.getByText("No repositories are available yet.", { exact: true }).waitFor();
  await unavailable(owner, id);
  await unavailable(reader, id);
  await upload(403);
  assert.equal((await owner.request.get(asset)).status(), 404);
  assert.equal((await owner.request.get(api + "/agents")).status(), 404);
  const implicit = await owner.request.post(origin + "/api/github/connections", {
    data: { repositoryId: Number(id), installationId: 8484 }, headers: { origin }, maxRedirects: 0,
  });
  assert.equal(implicit.status(), 409);
  await unavailable(owner, id);
  await unchanged();

  stage("studio reconnection requires explicit Owner confirmation");
  await button(owner, "Find GitHub repositories").press("Enter");
  await owner.getByRole("combobox", { name: "GitHub repository" }).selectOption({ label: name });
  const reconnected = await confirm(owner, "reconnect");
  assert.ok(reconnected.epoch > disconnected.epoch);
  await owner.getByText("Your Nutshell role · Owner", { exact: false }).waitFor();
  await owner.getByText("No agent credentials yet.", { exact: true }).waitFor();
  await owner.getByText("No other members yet.", { exact: true }).waitFor();
  await checkWidth(owner);

  stage("old confirmation, grant, invitation, image and room cannot reach the new connection");
  await disconnected.replay(owner);
  await reconnected.replay(owner);
  await disconnected.replay(reader);
  await upload(403);
  assert.equal((await owner.request.get(asset)).status(), 404);
  const fresh = await board(owner, id);
  const headers = { origin, "x-nutshell-session": prior.sessionRef };
  assert.equal((await owner.request.get(api + "/agents", { headers })).status(), 404);
  assert.equal((await owner.request.post(api + "/agents", { headers, data: { action: "issue", name: "Old tab", days: 1 } })).status(), 404);
  assert.equal((await owner.request.post(access, { headers, data: {
    repositoryId: id, command: { action: "invite", githubId: "7102", role: "member" },
  } })).status(), 403);
  assert.equal((await owner.request.post(api + "/github-index", { headers })).status(), 403);
  const inventory = await owner.request.get(api + "/agents", { headers: { "x-nutshell-session": fresh.sessionRef } });
  assert.equal(inventory.status(), 200);
  assert.deepEqual(await inventory.json(), { agents: [], pending: [] });
  const response = await reader.request.post(access, { ...invitation, maxRedirects: 0 });
  assert.equal(response.status(), 403);
  assert.deepEqual(await response.json(), { status: "denied" });
  await unavailable(reader, id);
  await unavailable(owner, id, prior.room.id);
  assert.equal(fresh.role, "owner");
  assert.notEqual(fresh.room.id, prior.room.id);
  assert.ok(fresh.sessionRef !== prior.sessionRef);
  await command(owner, id, prior.sessionRef, { action: "create", name: "Stale tab", nonce: randomUUID() }, true);
  await command(owner, id, fresh.sessionRef, message, true);
  const final = await board(owner, id);
  assert.deepEqual(final.rooms, [fresh.room]);
  assert.deepEqual(final.messages, []);
  assert.deepEqual(final.people, []);
  assert.deepEqual(final.invitations, []);
  await owner.goto(repository + "/messages");
  await owner.getByText("No messages yet", { exact: true }).waitFor();
  assert.equal(await owner.getByText(body, { exact: true }).count(), 0);
  await unchanged();
  console.log("Verified explicit reconnection, stale action rejection and isolation of former messages and evidence.");
}
