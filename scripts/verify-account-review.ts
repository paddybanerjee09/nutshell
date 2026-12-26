import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Browser, Page } from "playwright";
import { personalFile } from "./verify-personal-download.ts";

const app = "https://127.0.0.1:3443";
const viewer = "https://127.0.0.1:3444";
export { isolatedPage, readLink, checkWidth, passwordLogin, resetPassword };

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

async function readLink(inbox: Page, viewerKey: string, email: string, purpose: "verify" | "reset" | "address") {
  await inbox.goto("/");
  const messages = inbox.locator('article[data-message="' + purpose + '"]');
  assert.equal(await messages.count(), 0);
  await inbox.getByLabel("Viewer key").fill(viewerKey);
  await inbox.getByRole("button", { name: "Open inbox" }).click();
  const message = messages.filter({ hasText: email }).first();
  const link = await message.getByRole("link").getAttribute("href");
  assert.ok(link && new URL(link).origin === app && (await message.locator("pre").textContent())?.includes(link));
  await inbox.getByRole("link", { name: "Lock inbox" }).click();
  await inbox.getByLabel("Viewer key").waitFor();
  return link;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true, disabled: false });

async function passwordLogin(page: Page, inbox: Page, viewerKey: string, email: string, password: string, signup: boolean) {
  const trace = (name: string) => { if (process.env.NUTSHELL_CHECK_STEPS) console.log(name); };
  if (process.env.NUTSHELL_CHECK_STEPS) page.on("response", response => {
    if (new URL(response.url()).pathname.startsWith("/api/auth/")) console.log("Account response", response.status());
  });
  if (signup) {
    trace("signup fields");
    await page.getByLabel("Name", { exact: true }).fill("Reviewer");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    trace("signup submission");
    await button(page, "Create account").press("Enter");
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    await checkWidth(page);
    trace("read verification link");
    const href = await readLink(inbox, viewerKey, email, "verify");
    trace("open verification link");
    await page.goto(href);
    await page.waitForURL(app + "/login?verified=1");
  }
  trace("password login fields");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  trace("password submission");
  await button(page, "Sign in").press("Enter");
  await page.waitForURL(app + "/app");
}

async function resetPassword(page: Page, inbox: Page, viewerKey: string, email: string) {
  const password = randomUUID();
  const link = await readLink(inbox, viewerKey, email, "reset");
  await page.goto(link);
  await page.waitForURL(app + "/login?intent=reset");
  await page.getByLabel("New password", { exact: true }).fill(password);
  await button(page, "Reset password").press("Enter");
  await page.waitForURL(app + "/login?password=changed");
  const replay = await page.request.get(link, { maxRedirects: 0 });
  assert.ok(!replay.headers().location?.includes("token="));
  return password;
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
      let password = randomUUID();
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
        stage = journey + " verification and password";
        await passwordLogin(page, inbox, viewerKey, email, password, signup);
        await page.getByRole("heading", { name: "Connect GitHub to continue" }).waitFor();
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
        if (signup) {
          stage = journey + " password recovery";
          await page.getByRole("link", { name: "Forgot password?" }).click();
          await page.getByLabel("Email address").fill(email);
          await button(page, "Send reset link").press("Enter");
          await page.getByRole("heading", { name: "Check your email" }).waitFor();
          password = await resetPassword(page, inbox, viewerKey, email);
        }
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
