import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Browser, Page } from "playwright";
import { personalFile } from "./verify-personal-download.ts";

const app = "https://127.0.0.1:3443";
const viewer = "https://127.0.0.1:3444";
export { isolatedPage, readCode, checkWidth };

async function isolatedPage(browser: Browser, origin: typeof app | typeof viewer, narrow = false) {
  // Cookies are shared across ports on one host. Keep the viewer in its own context.
  const context = await browser.newContext({
    baseURL: origin, ignoreHTTPSErrors: true, serviceWorkers: "block",
    viewport: narrow ? { width: 320, height: 740 } : { width: 1440, height: 900 },
  });
  context.setDefaultTimeout(20_000);
  await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  return context.newPage();
}

async function checkWidth(page: Page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
}

async function verifyProductGuide(page: Page, narrow: boolean) {
  if (narrow) await page.locator(".marketing-mobile-menu summary").press("Enter");
  await page.getByRole("link", { name: "Agents & CLI" }).press("Enter");
  await page.waitForURL(app + "/#agents-and-cli");
  await page.getByRole("link", { name: "CLI commands" }).press("Enter");
  await page.waitForURL(app + "/#cli");
  await page.locator("#cli summary").press("Enter");
  await page.locator("#cli pre").filter({ hasText: "nutshell evidence capture" }).waitFor();
  await checkWidth(page);
  await page.goto("/");
}

async function sendWithHeldResponse(page: Page) {
  const endpoint = app + "/api/auth/email-otp/send-verification-otp";
  const gate = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route(endpoint, async (route) => {
    if (++attempts > 1) return route.abort();
    const response = await route.fetch({ maxRedirects: 0 });
    await gate.promise;
    await route.fulfill({ response });
  });
  try {
    const address = page.getByLabel("Email address");
    await Promise.all([page.waitForRequest(endpoint), address.press("Enter")]);
    await page.getByRole("status").filter({ hasText: "Sending code…" }).waitFor();
    const sending = page.getByRole("button", { name: "Sending…", exact: true });
    assert.ok(await sending.isDisabled());
    assert.ok(!await address.isEditable());
    await sending.press("Enter");
    await checkWidth(page);
  } finally {
    gate.resolve();
  }
  await page.getByLabel("One-time code").waitFor();
  assert.equal(attempts, 1);
  await page.unroute(endpoint);
}

async function checkViewerHelp(page: Page) {
  const field = page.getByLabel("One-time code");
  const help = page.locator("details.email-viewer-help");
  const summary = help.locator("summary");
  const address = help.getByText(viewer, { exact: true });
  await field.press("Shift+Tab");
  assert.ok(await summary.evaluate((element) => element === document.activeElement));
  await page.keyboard.press("Enter");
  await address.waitFor();
  await help.getByText(".local/account-review/viewer-key.txt", { exact: true }).waitFor();
  assert.ok((await help.innerText()).includes("separate browser profile"));
  assert.equal(await help.locator("a").count(), 0);
  await checkWidth(page);
  await page.keyboard.press("Space");
  await address.waitFor({ state: "hidden" });
  await page.keyboard.press("Tab");
  assert.ok(await field.evaluate((element) => element === document.activeElement));
}

async function readCode(inbox: Page, viewerKey: string, email: string) {
  await inbox.goto("/");
  const messages = inbox.locator("article[data-message]");
  assert.equal(await messages.count(), 0);
  await inbox.getByLabel("Viewer key").fill(viewerKey);
  await inbox.getByRole("button", { name: "Open inbox" }).click();
  const message = messages.filter({ hasText: email }).first();
  const otp = await message.locator("code[data-otp]").innerText();
  assert.ok(/^\d{6}$/u.test(otp) && (await message.locator("pre").textContent())?.includes(otp));
  await inbox.getByRole("link", { name: "Lock inbox" }).click();
  await inbox.getByLabel("Viewer key").waitFor();
  return otp;
}

async function verifyFixtureDenial(page: Page) {
  const persona = await page.request.post(app + "/api/auth/nutshell/persona", {
    headers: { origin: app }, data: { persona: "coordinator" }, maxRedirects: 0,
  });
  assert.equal(persona.status(), 404);
  for (const resource of ["setup", "tasks", "history"]) {
    const response = await page.request.get(app + "/api/repos/1001/" + resource, { maxRedirects: 0 });
    assert.equal(response.status(), 404);
  }
}

export async function verifyAccountReview(viewerKey: string): Promise<void> {
  const { firefox } = await import("playwright");
  const email = "review-" + randomUUID() + "@example.test";
  let stage = "Firefox startup";
  try {
    const browser = await firefox.launch({ headless: true, timeout: 30_000 });
    try {
      const inbox = await isolatedPage(browser, viewer);
      for (const signup of [true, false]) {
        const journey = signup ? "desktop signup" : "narrow returning sign-in";
        stage = journey + " entry";
        const page = await isolatedPage(browser, app, !signup);
        await page.goto("/");
        await checkWidth(page);
        stage = journey + " product guide";
        await verifyProductGuide(page, !signup);
        stage = journey + " account entry";
        await page.getByRole("link", { name: signup ? "Get started" : "Sign in", exact: true }).click();
        await page.waitForURL(app + (signup ? "/login?intent=signup" : "/login"));
        assert.equal(await page.getByRole("list", { name: "Local fixture identities" }).count(), 0);
        await page.getByRole("button", { name: "Continue with email" }).click();

        stage = journey + " code request";
        const address = page.getByLabel("Email address");
        await address.fill(email);
        if (signup) await address.press("Enter");
        else {
          stage = journey + " pending code request";
          await sendWithHeldResponse(page);
        }
        const field = page.getByLabel("One-time code");
        await field.waitFor();
        await checkWidth(page);
        stage = journey + " local viewer keyboard help";
        await checkViewerHelp(page);
        stage = journey + " protected mail viewer";
        const otp = await readCode(inbox, viewerKey, email);
        stage = journey + " code verification";
        await field.fill(otp);
        const submit = page.getByRole("button", { name: signup ? "Verify and create account" : "Sign in", exact: true });
        await submit.press("Enter");
        await page.waitForURL(app + "/app");
        await page.getByRole("heading", { name: "No repositories yet" }).waitFor();
        await page.getByText(email, { exact: true }).waitFor();
        await checkWidth(page);

        stage = journey + " fixture denial";
        await verifyFixtureDenial(page);
        stage = journey + " account settings";
        await page.getByRole("link", { name: "Account settings" }).press("Enter");
        await page.getByRole("heading", { name: "Account settings" }).waitFor();
        await page.getByText("GitHub connections are off for this installation.").waitFor();
        const profile = page.getByLabel("Display name");
        const zone = page.getByLabel("Time zone");
        if (signup) {
          const save = page.getByRole("button", { name: "Save profile", disabled: false });
          await save.waitFor();
          await profile.fill("Private reviewer");
          await zone.selectOption("Europe/London");
          await save.press("Enter");
          await page.getByText("Profile saved.", { exact: true }).waitFor();
        } else {
          assert.equal(await profile.inputValue(), "Private reviewer");
          assert.equal(await zone.inputValue(), "Europe/London");
        }
        stage = journey + " private account download";
        const { records: [account] } = await personalFile(page, "account");
        assert.ok(account);
        assert.equal(account.email, email);
        assert.equal(account.name, "Private reviewer");
        assert.equal(account.timeZone, "Europe/London");
        assert.equal(account.githubLinked, false);
        assert.equal(account.githubId, null);
        assert.equal(account.sessions.filter(row => row.current).length, 1);
        await checkWidth(page);
        stage = journey + " sign-out";
        await page.getByRole("button", { name: "Sign out" }).click();
        await page.waitForURL(app + "/login");
        stage = journey + " used code refusal";
        const replay = await page.request.post(app + "/api/auth/sign-in/email-otp", {
          headers: { origin: app }, data: { email, otp }, maxRedirects: 0,
        });
        assert.equal(replay.status(), 400);
        assert.equal((await replay.json()).code, "INVALID_OTP");
        await page.goto("/app");
        await page.waitForURL(app + "/login");
        await page.context().close();
      }
      stage = "Firefox shutdown";
    } finally {
      await browser.close();
    }
  } catch {
    // Playwright diagnostics can include filled values. Only disclose the failing step.
    throw new Error("Account review failed during " + stage + ".");
  }
}
