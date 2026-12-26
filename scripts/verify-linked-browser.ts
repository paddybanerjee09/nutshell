import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { checkWidth, isolatedPage, readCode } from "./verify-account-review.ts";

const app = "https://127.0.0.1:3443";
const viewer = "https://127.0.0.1:3444";
const callback = app + "/api/auth/callback/github";

async function controlledAuthorization(page: Page) {
  let visits = 0;
  // The underlying isolated context denies all other cross-origin requests.
  // A local HTML redirect starts a separate navigation through the same guard.
  await page.context().route(url => url.origin === "https://github.com" && url.pathname === "/login/oauth/authorize", route => {
    const request = route.request();
    const url = new URL(request.url());
    const state = url.searchParams.get("state");
    visits++;
    if (!request.isNavigationRequest() || request.method() !== "GET" || url.username || url.password ||
        url.searchParams.get("redirect_uri") !== callback || url.searchParams.get("code_challenge_method") !== "S256" ||
        url.searchParams.getAll("state").length !== 1 || !state || !/^[A-Za-z0-9_-]{43}$/u.test(state) || visits !== 1) {
      return route.abort();
    }
    return route.fulfill({
      contentType: "text/html", headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      body: `<meta http-equiv="refresh" content="0;url=${callback}?code=controlled&amp;state=${state}">`,
    });
  });
  return () => assert.equal(visits, 1);
}

export async function verifyLinkedBrowser(viewerKey: string): Promise<void> {
  const { firefox } = await import("playwright");
  const email = "linked-" + randomUUID() + "@example.test";
  let stage = "Firefox startup";
  try {
    const browser = await firefox.launch({ headless: true, timeout: 30_000 });
    try {
      const inbox = await isolatedPage(browser, viewer);
      for (const signup of [true, false]) {
        const journey = signup ? "desktop linking" : "narrow returning sign-in";
        stage = journey + " email entry";
        const page = await isolatedPage(browser, app, !signup);
        const checkAuthorization = await controlledAuthorization(page);
        const button = (name: string) => page.getByRole("button", { name, exact: true, disabled: false });
        await page.goto("/");
        await page.getByRole("link", { name: signup ? "Get started" : "Sign in", exact: true }).click();
        await button("Continue with GitHub").waitFor();
        await button("Continue with email").click();
        const address = page.getByLabel("Email address");
        await address.fill(email);
        await address.press("Enter");
        stage = journey + " protected mail";
        const code = page.getByLabel("One-time code");
        await code.waitFor();
        await code.fill(await readCode(inbox, viewerKey, email));
        await button(signup ? "Verify and create account" : "Sign in").press("Enter");

        stage = journey + " unverified session";
        await page.waitForURL(app + "/app");
        await page.getByRole("heading", { name: signup ? "No repositories yet" : "Confirm your GitHub identity" }).waitFor();
        await page.getByText(email, { exact: true }).waitFor();
        assert.equal(await button("Find GitHub repositories").count(), 0);
        const discovery = await page.request.get(app + "/api/github/connections", { maxRedirects: 0 });
        assert.equal(discovery.status(), 503);
        assert.deepEqual(await discovery.json(), { status: "unavailable" });
        await checkWidth(page);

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
