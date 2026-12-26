import assert from "node:assert/strict";
import { verifyConnectedWork, verifyReadOnlyWork, verifyWorkSearch } from "./verify-connected-work.ts";
import { randomUUID } from "node:crypto";
import type { Browser, Page } from "playwright";
import { checkWidth, isolatedPage, passwordLogin } from "./verify-account-review.ts";
import { verifyAccountControls } from "./verify-account-controls.ts";
import { verifyTaskNotifications } from "./verify-task-notifications.ts";
import { denyWorkspaceFile, personalFile } from "./verify-personal-download.ts";
import type { VisualOptions } from "./verify-recovery.ts";

const app = "https://127.0.0.1:3443";
const viewer = "https://127.0.0.1:3444";
const callback = app + "/api/auth/callback/github";

async function controlledAuthorization(page: Page, code: "controlled" | "controlled-reader" | "controlled-artist" = "controlled") {
  let visits = 0;
  // The underlying isolated context denies all other cross-origin requests.
  // A local HTML redirect starts a separate navigation through the same guard.
  await page.context().route(url => url.origin === "https://github.com" && url.pathname === "/login/oauth/authorize", route => {
    const request = route.request();
    const url = new URL(request.url());
    const state = url.searchParams.get("state");
    visits++;
    if (!request.isNavigationRequest() || request.method() !== "GET" || url.username || url.password ||
        url.searchParams.get("client_id") !== "Iv1.controlled" ||
        url.searchParams.get("redirect_uri") !== callback || url.searchParams.get("code_challenge_method") !== "S256" ||
        url.searchParams.getAll("state").length !== 1 || !state || !/^[A-Za-z0-9_-]{43}$/u.test(state) || visits !== 1) {
      return route.abort();
    }
    return route.fulfill({
      contentType: "text/html", headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      body: `<meta http-equiv="refresh" content="0;url=${callback}?code=${code}&amp;state=${state}">`,
    });
  });
  return () => assert.equal(visits, 1);
}

const repositoryName = "review-org/review-project";
const repositoryPath = "/app/repos/8123";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true, disabled: false });

async function connect(page: Page) {
  await button(page, "Find GitHub repositories").press("Enter");
  await page.getByRole("combobox", { name: "GitHub repository" }).selectOption({ label: repositoryName });
  await checkWidth(page);
  await button(page, "Connect repository").press("Enter");
}

async function confirm(page: Page, label: string, expected = 200) {
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await checkWidth(page);
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url() === app + "/api/workspace-access" && response.request().method() === "POST"),
    dialog.getByRole("button", { name: label, exact: true }).press("Enter"),
  ]);
  assert.equal(response.status(), expected);
  assert.equal(response.headers()["cache-control"], "private, no-store");
  assert.deepEqual(await response.json(), { status: expected === 200 ? "ok" : "denied" });
}

async function teammate(browser: Browser, identity: "reader" | "artist") {
  const page = await isolatedPage(browser, app);
  const id = identity === "reader" ? "7102" : "7103";
  const checkAuthorization = await controlledAuthorization(page, identity === "reader" ? "controlled-reader" : "controlled-artist");
  await page.goto("/login?intent=signup");
  await button(page, "Continue with GitHub").press("Enter");
  await page.waitForURL(app + "/login/confirm");
  checkAuthorization();
  await page.getByRole("heading", { name: "Confirm GitHub sign-in" }).waitFor();
  await page.getByText("@review-" + identity, { exact: true }).first().waitFor();
  await page.getByText(id, { exact: true }).waitFor();
  await button(page, "Confirm sign-in").press("Enter");
  await page.waitForURL(app + "/app");
  await page.getByText(id, { exact: true }).waitFor();
  return page;
}

async function verifyMembership(browser: Browser, owner: Page, stage: (name: string) => void,
  inbox: Page, viewerKey: string, email: string, visual?: VisualOptions) {
  stage("GitHub first reader signup");
  const reader = await teammate(browser, "reader");

  async function expectDeniedConnection(guidance: string) {
    const [denial] = await Promise.all([
      reader.waitForResponse(response => response.url() === app + "/api/github/connections" && response.request().method() === "POST"),
      connect(reader),
    ]);
    assert.equal(denial.status(), 403);
    assert.deepEqual(await denial.json(), { status: "denied" });
    await reader.getByRole("alert").filter({ hasText: guidance }).waitFor();
  }
  stage("reader bootstrap denial");
  await expectDeniedConnection("Check GitHub administrator access");
  stage("mobile Owner connection");
  await connect(owner);
  await owner.waitForURL(app + repositoryPath);
  await owner.getByText("Your Nutshell role · Owner", { exact: false }).waitFor();
  await owner.getByRole("heading", { name: "Invite a teammate" }).waitFor();
  await button(owner, "Create setup pull request").waitFor();
  stage("review proposed agent instructions");
  const files = owner.locator("summary").filter({ hasText: /Preview proposed files/ });
  await files.click();
  await owner.locator("summary").filter({ hasText: /AGENTS\.md/ }).click();
  const instructions = owner.getByRole("region", { name: "Proposed text for AGENTS.md" });
  await instructions.waitFor();
  assert.match(await instructions.innerText(), /nutshell evidence capture/);
  assert.match(await instructions.innerText(), /nutshell map --json/);
  await checkWidth(owner);
  await files.click();
  await checkWidth(owner);

  stage("mobile Manager invitation");
  await owner.getByLabel("GitHub user ID", { exact: true }).fill("7102");
  await owner.getByRole("combobox", { name: "Nutshell role", exact: true }).selectOption("manager");
  await button(owner, "Review invitation").press("Enter");
  await confirm(owner, "Create invitation");
  await button(owner, "Revoke invitation for GitHub user 7102").waitFor();
  await checkWidth(owner);

  stage("pending invitation isolation");
  await reader.goto(repositoryPath);
  await reader.getByRole("heading", { name: "Page unavailable" }).waitFor();
  await reader.goto("/app");
  await reader.getByRole("heading", { name: "Workspace invitations" }).waitFor();
  assert.equal(await reader.getByRole("link", { name: repositoryName }).count(), 0);
  await checkWidth(reader);
  stage("desktop Manager acceptance");
  await button(reader, "Accept invitation for " + repositoryName).press("Enter");
  await confirm(reader, "Accept invitation");
  await reader.waitForURL(app + repositoryPath);
  await reader.getByText("Your Nutshell role · Manager", { exact: false }).waitFor();
  await reader.getByText("Opening a pull request requires the Nutshell Owner role", { exact: false }).waitFor();
  assert.equal(await button(reader, "Create setup pull request").count(), 0);
  assert.equal(await reader.getByRole("heading", { name: "Invite a teammate" }).count(), 0);
  assert.equal(await reader.getByRole("button", { name: /Index current revision|Transfer ownership|Remove member/ }).count(), 0);
  const readerRef = (await (await reader.request.get(app + "/api/repos/8123/notifications")).json()).sessionRef;
  const unauthorized = await reader.request.post(app + "/api/workspace-access", {
    headers: { origin: app, "x-nutshell-session": readerRef }, maxRedirects: 0,
    data: { repositoryId: "8123", command: { action: "remove", githubId: "7101" } },
  });
  assert.equal(unauthorized.status(), 403);
  await checkWidth(reader);

  let previousImage: string | undefined;
  let work: Awaited<ReturnType<typeof verifyConnectedWork>> | undefined;
  if (visual) {
    stage("visual history setup");
    const { verifyVisualHistory } = await import("./verify-visual-history.ts");
    previousImage = await verifyVisualHistory(owner, reader, visual, stage);
    const { verifyConnectedEditor } = await import("./verify-connected-editor.ts");
    await verifyConnectedEditor(owner, reader, stage);
    work = await verifyConnectedWork(owner, reader, stage);
    const url = await verifyTaskNotifications(owner, reader, inbox, viewerKey, email, work.link, stage);
    await verifyWorkSearch(reader, visual.directory, work.noteId, stage);
    stage("workspace ownership cannot export the Manager's work");
    assert.deepEqual((await personalFile(owner, "tasks")).records, []);
    assert.deepEqual((await personalFile(owner, "notes")).records, []);
    await checkWidth(owner);
    stage("signed out mail link returns to a task beyond the first page");
    const guest = await isolatedPage(browser, app);
    const approved = await controlledAuthorization(guest);
    await guest.goto(url);
    assert.equal(await guest.getByText(repositoryName).count(), 0);
    await guest.getByRole("link", { name: "Sign in to Nutshell" }).click();
    await button(guest, "Continue with GitHub").press("Enter");
    await guest.waitForURL(app + "/login/confirm");
    approved();
    await button(guest, "Confirm sign-in").press("Enter");
    await guest.waitForURL(url);
    await guest.getByRole("heading", { name: "Review the weekly calendar" }).waitFor();
    await guest.goto("/app");
    await button(guest, "Sign out").click();
    await guest.waitForURL(app + "/login");
    await guest.context().close();

    stage("third independent messaging account");
    const { verifyMessaging } = await import("./verify-messaging.ts");
    const artist = await teammate(browser, "artist");
    await verifyMessaging(owner, reader, artist, stage);
    const { verifyLifecycle } = await import("./verify-lifecycle.ts");
    await verifyLifecycle(owner, reader, artist, stage);
    await artist.goto("/app");
    await button(artist, "Sign out").click();
    await artist.waitForURL(app + "/login");
    await artist.context().close();
  }

  stage("transfer to non administrator");
  await owner.reload();
  const member = owner.getByRole("group", { name: "GitHub user 7102" });
  await member.getByText("GitHub ID 7102 · Manager").waitFor();
  await checkWidth(owner);
  await button(owner, "Transfer ownership").press("Enter");
  await confirm(owner, "Transfer ownership", 403);
  await owner.getByRole("alert").filter({ hasText: "GitHub administrator access" }).waitFor();
  const openTask = work && await reader.context().newPage();
  if (work && openTask) {
    stage("Manager opens an assignment in another tab");
    await openTask.goto(work.link);
    await button(openTask, "Edit task").waitFor();
  }
  stage("Owner changes Manager to Viewer");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await member.getByRole("combobox").selectOption("viewer");
  await button(owner, "Change role").press("Enter");
  await confirm(owner, "Change role");
  await member.getByText("GitHub ID 7102 · Viewer").waitFor();
  await checkWidth(owner);
  if (openTask) {
    stage("Downgraded open workspace refreshes controls");
    await openTask.bringToFront();
    await openTask.evaluate(() => window.dispatchEvent(new Event("focus")));
    await openTask.getByRole("button", { name: "Edit task", exact: true }).waitFor({ state: "hidden" });
    await openTask.getByRole("heading", { name: "Review the weekly calendar" }).waitFor();
    await openTask.close();
    await reader.bringToFront();
  }
  await reader.setViewportSize({ width: 320, height: 740 });
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.getByText("Your Nutshell role · Viewer", { exact: false }).waitFor();
  if (previousImage) assert.equal((await reader.request.get(previousImage)).status(), 200);
  if (work) {
    stage("Viewer cannot edit tasks or notes");
    await verifyReadOnlyWork(reader, work);
  }
  await checkWidth(reader);

  stage("Owner removes Viewer");
  await button(owner, "Remove member").press("Enter");
  await confirm(owner, "Remove member");
  await owner.getByText("No other members yet.").waitFor();
  stage("removed reader stale access");
  const stale = await reader.request.get(app + "/api/repos/8123/snapshot", { maxRedirects: 0 });
  assert.equal(stale.status(), 404);
  assert.deepEqual(await stale.json(), { status: "unavailable" });
  if (previousImage) assert.equal((await reader.request.get(previousImage)).status(), 404);
  if (work) {
    assert.equal((await reader.request.get(app + "/api/repos/8123/history")).status(), 404);
    assert.equal((await reader.request.get(app + "/api/repos/8123/notifications")).status(), 404);
    assert.equal((await reader.request.get(app + "/api/repos/8123/messages")).status(), 404);
    assert.equal((await reader.request.get(app + "/api/repos/8123/tasks")).status(), 404);
    assert.equal((await reader.request.get(app + "/api/repos/8123/notes")).status(), 404);
    stage("removed Viewer cannot export former contributions");
    await denyWorkspaceFile(reader, readerRef, { kind: "tasks" });
    await denyWorkspaceFile(reader, readerRef, { kind: "notes" });
    stage("removed Viewer cannot search shared work");
    for (const kind of ["tasks", "notes"]) {
      const denied = await reader.request.post(app + "/api/repos/8123/" + kind + "/search", {
        headers: { origin: app, "x-nutshell-session": readerRef }, maxRedirects: 0, data: { q: "calendar" },
      });
      assert.equal(denied.status(), 404);
      assert.equal(denied.headers()["cache-control"], "private, no-store");
      assert.equal((await denied.json()).status, "unavailable");
    }
  }
  await reader.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await reader.getByRole("heading", { name: "Page unavailable" }).waitFor();
  assert.equal(await reader.getByText(repositoryName).count(), 0);
  await reader.goto("/app");
  await reader.getByText("No repositories are available yet.", { exact: true }).waitFor();
  assert.equal(await reader.getByRole("heading", { name: "Workspace invitations" }).count(), 0);
  stage("removed reader needs a new invitation");
  await expectDeniedConnection("ask the Owner");
  await checkWidth(reader);
  await verifyAccountControls(browser, owner, reader, inbox, viewerKey, stage, async () => {
    const confirmed = await controlledAuthorization(reader, "controlled-reader");
    await reader.goto("/login");
    await button(reader, "Continue with GitHub").press("Enter");
    await reader.waitForURL(app + "/login/confirm");
    confirmed();
    await button(reader, "Confirm sign-in").press("Enter");
    await reader.waitForURL(app + "/app");
    await reader.goto("/app/account");
  });
  await button(reader, "Sign out").click();
  await reader.waitForURL(app + "/login");
  await reader.context().close();
}

// Run only after the isolated backup assertions. No browser credentials survive
// the earlier linked journey, so the Owner must establish a fresh session here.
export async function verifyRevokedInstallation(webhookKey: string) {
  const { firefox } = await import("playwright");
  const { verifyRevocation } = await import("./verify-recovery.ts");
  let stage = "fresh controlled Owner sign-in";
  const browser = await firefox.launch({ headless: true, timeout: 30_000 });
  try {
    const owner = await isolatedPage(browser, app);
    const approved = await controlledAuthorization(owner);
    await owner.goto("/login");
    await button(owner, "Continue with GitHub").press("Enter");
    await owner.waitForURL(app + "/login/confirm");
    approved();
    await owner.getByText("7101", { exact: true }).waitFor();
    await button(owner, "Confirm sign-in").press("Enter");
    await owner.waitForURL(app + "/app");
    await verifyRevocation(owner, webhookKey, name => { stage = name; });
    await owner.context().close();
    console.log("Verified signed installation suspension, private image denial and revoked Owner authorization.");
  } catch {
    throw new Error("Controlled revocation review failed during " + stage + ".");
  } finally {
    await browser.close();
  }
}

export async function verifyLinkedBrowser(viewerKey: string, visual?: VisualOptions): Promise<void> {
  const { firefox } = await import("playwright");
  const email = "linked-" + randomUUID() + "@example.test";
  let stage = "Firefox startup";
  try {
    const browser = await firefox.launch({ headless: true, timeout: 30_000 });
    try {
      const inbox = await isolatedPage(browser, viewer);
      const password = randomUUID();
      for (const signup of [true, false]) {
        const journey = signup ? "desktop linking" : "narrow returning sign-in";
        stage = journey + " email entry";
        const page = await isolatedPage(browser, app, !signup);
        const checkAuthorization = await controlledAuthorization(page);
        const button = (name: string) => page.getByRole("button", { name, exact: true, disabled: false });
        await page.goto("/");
        await page.getByRole("link", { name: signup ? "Get started" : "Sign in", exact: true }).click();
        await button("Continue with GitHub").waitFor();
        await passwordLogin(page, inbox, viewerKey, email, password, signup);
        stage = journey + " unverified session";
        await page.waitForURL(app + "/app");
        await page.getByRole("heading", { name: signup ? "Connect GitHub to continue" : "Confirm your GitHub identity" }).waitFor();
        await page.getByText(email, { exact: true }).waitFor();
        assert.equal(await button("Find GitHub repositories").count(), 0);
        const discovery = await page.request.get(app + "/api/github/connections", { maxRedirects: 0 });
        assert.equal(discovery.status(), 503);
        assert.deepEqual(await discovery.json(), { status: "unavailable" });
        await checkWidth(page);
        if (!signup) {
          stage = journey + " profile download before fresh GitHub proof";
          await page.goto("/app/account");
          const { records: [profile] } = await personalFile(page, "account");
          assert.ok(profile);
          assert.equal(profile.email, email);
          assert.equal(profile.githubLinked, true);
          assert.equal(profile.githubId, null);
          await checkWidth(page);
          await page.goto("/app");
        }

        stage = journey + " controlled authorization";
        await button(signup ? "Link GitHub" : "Sign in with GitHub").press("Enter");
        await page.waitForURL(app + "/login/confirm");
        checkAuthorization();
        stage = journey + " identity preview";
        await page.getByRole("heading", { name: signup ? "Link this GitHub account?" : "Confirm GitHub sign-in" }).waitFor();
        for (const value of [email, "@review-owner", "7101"]) await page.getByText(value, { exact: true }).waitFor();
        await checkWidth(page);
        stage = journey + " confirmation";
        await button(signup ? "Confirm link" : "Confirm sign-in").press("Enter");
        await page.waitForURL(app + "/app");
        await page.getByText("No repositories are available yet.", { exact: true }).waitFor();
        await button("Find GitHub repositories").waitFor();
        await checkWidth(page);
        if (!signup) {
          stage = journey + " profile download after fresh GitHub proof";
          await page.goto("/app/account");
          const { records: [profile] } = await personalFile(page, "account");
          assert.ok(profile);
          assert.equal(profile.email, email);
          assert.equal(profile.githubId, "7101");
          await page.goto("/app");
          await verifyMembership(browser, page, name => { stage = name; }, inbox, viewerKey, email, visual);
        }
        stage = journey + " sign-out";
        await button("Sign out").click();
        await page.waitForURL(app + "/login");
        await page.goto("/app");
        await page.waitForURL(app + "/login");
        await page.context().close();
      }
      stage = "Firefox shutdown";
    } finally {
      await browser.close();
    }
  } catch {
    throw new Error("Account review failed during " + stage + ".");
  }
}
