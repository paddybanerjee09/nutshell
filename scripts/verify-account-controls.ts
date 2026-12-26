import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Browser, Page } from "playwright";
import { checkWidth, isolatedPage, readCode } from "./verify-account-review.ts";

const app = "https://127.0.0.1:3443";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true, disabled: false });

async function saveProfile(page: Page) {
  const [request] = await Promise.all([
    page.waitForRequest(req => req.url() === app + "/api/account" && req.method() === "POST"),
    button(page, "Save profile").press("Enter"),
  ]);
  await page.getByText("Profile saved.", { exact: true }).waitFor();
  const ref = await request.headerValue("x-nutshell-session");
  assert.ok(ref && ref.length === 43);
  return ref;
}

async function denied(page: Page, ref: string, data: Record<string, unknown>) {
  const response = await page.request.post(app + "/api/account", {
    headers: { origin: app, "x-nutshell-session": ref }, data, maxRedirects: 0,
  });
  assert.equal(response.status(), 403);
  assert.equal(response.headers()["cache-control"], "private, no-store");
  assert.deepEqual(await response.json(), { status: "denied" });
}

export async function verifyAccountControls(browser: Browser, owner: Page, reader: Page, inbox: Page,
  viewerKey: string, stage: (name: string) => void) {
  stage("load Owner account settings");
  const settings = await owner.context().newPage();
  await settings.goto("/app/account");
  await settings.getByRole("heading", { name: "Account settings" }).waitFor();
  stage("Owner transfer required before unlink");
  await settings.getByText(/Transfer ownership of each workspace/).waitFor();
  stage("save Owner profile");
  await button(settings, "Save profile").waitFor();
  await settings.getByLabel("Display name").fill("Review owner");
  const ownerRef = await saveProfile(settings);
  stage("refuse Owner unlink request");
  await denied(settings, ownerRef, { action: "unlink", githubId: "7101", leaveCount: 1 });
  await settings.close();
  stage("protect GitHub as last login");
  await reader.getByRole("link", { name: "Account settings" }).press("Enter");
  await reader.getByRole("heading", { name: "Account settings" }).waitFor();
  await reader.getByText(/Verify an email address before unlinking/).waitFor();
  assert.equal(await button(reader, "Unlink GitHub").count(), 0);
  stage("save account preferences on mobile");
  await button(reader, "Save profile").waitFor();
  await reader.getByLabel("Display name").fill("Review teammate");
  await reader.getByLabel("Time zone").selectOption("America/Toronto");
  const ref = await saveProfile(reader);
  await denied(reader, ref, { action: "unlink", githubId: "7102", leaveCount: 0 });
  await checkWidth(reader);

  stage("verify a first email address from GitHub");
  const email = "profile-" + randomUUID() + "@example.test";
  await reader.getByLabel("Email address").fill(email);
  await button(reader, "Send code").press("Enter");
  const codeField = reader.getByLabel("One-time code");
  await codeField.waitFor();
  await checkWidth(reader);
  const code = await readCode(inbox, viewerKey, email);
  await codeField.fill(code);
  await button(reader, "Verify email").press("Enter");
  await reader.getByText("Email verified.", { exact: true }).waitFor();
  await denied(reader, ref, { action: "verify-email", email, code });
  await checkWidth(reader);

  stage("new email session needs GitHub proof");
  const other = await isolatedPage(browser, app);
  await other.goto("/login");
  await button(other, "Continue with email").click();
  await other.getByLabel("Email address").fill(email);
  await other.getByLabel("Email address").press("Enter");
  await other.getByLabel("One-time code").waitFor();
  await other.getByLabel("One-time code").fill(await readCode(inbox, viewerKey, email));
  await button(other, "Sign in").press("Enter");
  await other.getByRole("heading", { name: "Confirm your GitHub identity" }).waitFor();
  await denied(other, ref, { action: "revoke-others" });
  await other.getByRole("link", { name: "Account settings" }).click();
  await other.getByText(/Sign in with your linked GitHub account/).waitFor();
  await denied(other, await saveProfile(other), { action: "unlink", githubId: "7102", leaveCount: 0 });
  assert.equal(await other.getByLabel("Display name").inputValue(), "Review teammate");
  assert.equal(await other.getByLabel("Time zone").inputValue(), "America/Toronto");
  await checkWidth(other);

  stage("revoke the second session");
  await reader.reload();
  await button(reader, "Sign out session").click();
  await reader.getByRole("dialog").waitFor();
  await checkWidth(reader);
  await button(reader, "Confirm sign out").press("Enter");
  await reader.getByText("Session signed out.", { exact: true }).waitFor();
  await other.goto("/app");
  await other.waitForURL(app + "/login");
  await other.context().close();
  stage("unlink after verifying independent login");
  await button(reader, "Unlink GitHub").click();
  await reader.getByRole("dialog").waitFor();
  await checkWidth(reader);
  await button(reader, "Confirm unlink").press("Enter");
  await reader.getByText("GitHub unlinked.", { exact: true }).waitFor();
  await reader.reload();
  await button(reader, "Link GitHub").waitFor();
  await reader.getByText(email, { exact: true }).waitFor();
  await checkWidth(reader);
}
