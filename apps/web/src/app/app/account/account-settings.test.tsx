import type { AccountCommand, AccountControls } from "@nutshell/core/account-controls";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RepositorySelection from "../page";
import { accountMessage, requestAccount } from "./account-request";
import { AccountSettings } from "./account-settings";
import AccountPage from "./page";

const { loadConfig, getAccountControls, getSession, getIdentityStatus, listRepositories, listWorkspaceInvites } = vi.hoisted(() => ({
  loadConfig: vi.fn(), getAccountControls: vi.fn(), getSession: vi.fn(), getIdentityStatus: vi.fn(), listRepositories: vi.fn(), listWorkspaceInvites: vi.fn(),
}));
vi.mock("@nutshell/server/config", () => ({ loadConfig }));
vi.mock("@nutshell/server/runtime", () => ({ getAccountControls, getSession, getIdentityStatus, listRepositories, listWorkspaceInvites }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => { throw new Error("redirect " + path); }, notFound: () => { throw new Error("not-found"); },
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../../brand", () => ({
  BrandArtwork: () => null, SiteHeader: ({ children }: { children?: ReactNode }) => <nav>{children}</nav>,
}));

const current = {
  ref: "a".repeat(43), current: true, browser: "Firefox", createdAt: "2026-12-22T07:30:00Z", expiresAt: "2026-12-29T07:30:00Z",
};
const other = { ...current, current: false, ref: "b".repeat(43), browser: "Edge" };
const profile: AccountControls = {
  name: "Oak & Ash", email: "artist@example.test", timeZone: "UTC", linked: false, githubId: null, unlinkBlock: null,
  googleLinked: false, passwordSet: true, leaveCount: 0, sessions: [current], truncated: false,
};
const linked: AccountControls = { ...profile, linked: true, githubId: "7101" };
const mode = { mode: "live", reviewMail: {}, githubApp: {} };
const render = (initial: AccountControls) => renderToStaticMarkup(
  <AccountSettings initial={initial} github externalMail={false} timeZones={["UTC", "Europe/London"]} />,
);

beforeEach(() => {
  vi.resetAllMocks();
  loadConfig.mockReturnValue(mode);
  listRepositories.mockResolvedValue([]);
  listWorkspaceInvites.mockResolvedValue([]);
});

describe("account settings", () => {
  it("requires email authentication and a signed-in account even at the direct route", async () => {
    for (const config of [{ mode: "local-alpha" }, { mode: "live" }]) {
      loadConfig.mockReturnValueOnce(config);
      await expect(AccountPage({})).rejects.toThrow("not-found");
    }
    expect(getAccountControls).not.toHaveBeenCalled();
    getAccountControls.mockResolvedValueOnce(null);
    await expect(AccountPage({})).rejects.toThrow("redirect /login");
    getAccountControls.mockRejectedValueOnce(new Error("private detail"));
    const error = renderToStaticMarkup(await AccountPage({}));
    expect(error).toContain("Account settings are unavailable");
    expect(error).not.toContain("private detail");
  });

  it("explains external verification for a GitHub-first account and its verified address", async () => {
    loadConfig.mockReturnValue({ mode: "live", githubApp: {}, smtp: { password: "private-smtp" } });
    getAccountControls.mockResolvedValueOnce({ ...linked, email: null, unlinkBlock: "email" }).mockResolvedValueOnce(linked);
    const first = renderToStaticMarkup(await AccountPage({}));
    const verified = renderToStaticMarkup(await AccountPage({}));
    expect(first).toContain("We’ll email you a verification link.");
    expect(first).toContain("Send verification link");
    expect(verified).toContain("password links and task emails");
    expect(first + verified + accountMessage("send-link", "sent")).not.toMatch(/local mail viewer|private-smtp/u);
  });

  it("links account settings from email-only and connected entry while excluding fixtures", async () => {
    loadConfig.mockReturnValue({ mode: "live", reviewMail: {} });
    getSession.mockResolvedValueOnce({ user: profile });
    const entry = 'href="/app/account">Account settings';
    expect(renderToStaticMarkup(await RepositorySelection({}))).toContain(entry);
    loadConfig.mockReturnValue(mode);
    getIdentityStatus.mockResolvedValue({ ...linked, verified: true });
    expect(renderToStaticMarkup(await RepositorySelection({}))).toContain(entry);
    loadConfig.mockReturnValue({ mode: "local-alpha" });
    expect(renderToStaticMarkup(await RepositorySelection({}))).not.toContain(entry);
  });

  it("renders the saved profile, verified address and current session without requesting GitHub or another link", async () => {
    loadConfig.mockReturnValue({ mode: "live", reviewMail: {} });
    getAccountControls.mockResolvedValueOnce(profile);
    const html = renderToStaticMarkup(await AccountPage({}));
    for (const label of ["Display name", "Oak &amp; Ash", "Time zone", "Europe/London", "Save profile", "Verified", profile.email!,
      "GitHub connections are off", "This session", "Firefox", 'href="/app"']) expect(html).toContain(label);
    expect(html).not.toMatch(/Sign out session|Sign out all other|Send verification link|Link GitHub|Unlink GitHub/u);
    expect(html).not.toContain(current.ref);
  });

  it("offers a separate verification only with proof and blocks unlink until email and ownership are safe", () => {
    const before = render({ ...linked, githubId: null, unlinkBlock: "sign-in", email: null });
    expect(before).toContain("Sign in with GitHub");
    expect(before).not.toMatch(/7101|GitHub user ID|Send verification link|Unlink GitHub/u);
    const first = render({ ...linked, email: null, unlinkBlock: "email" });
    expect(first).toContain("Email address");
    expect(first).toContain("Send verification link");
    expect(first).toContain("local mail viewer");
    expect(first).not.toContain("Unlink GitHub");
    const owner = render({ ...linked, unlinkBlock: "owner" });
    expect(owner).toContain("Transfer ownership");
    expect(owner).not.toContain("Unlink GitHub");
    expect(render(linked)).toContain("Unlink GitHub");
    expect(render(profile)).toContain("Link GitHub");
  });

  it("requires a usable second sign-in method before unlinking and offers a first password", () => {
    const missing = render({ ...linked, passwordSet: false, unlinkBlock: "method" });
    expect(missing).toContain("Set a password");
    expect(missing).not.toContain("Unlink GitHub");
    expect(missing).not.toContain("Link Google");
    expect(render(profile)).toContain("Change password");
  });

  it("offers Google only when configured and verified, and never trusts a forged callback message", async () => {
    loadConfig.mockReturnValue({ ...mode, google: { clientSecret: "private-google" } });
    getAccountControls.mockResolvedValueOnce({ ...linked, email: null, unlinkBlock: "email" })
      .mockResolvedValueOnce(profile).mockResolvedValueOnce({ ...profile, googleLinked: true });
    const first = renderToStaticMarkup(await AccountPage({}));
    const unlinked = renderToStaticMarkup(await AccountPage({ searchParams: Promise.resolve({ google: "linked" }) }));
    const connected = renderToStaticMarkup(await AccountPage({}));
    expect(first).toContain("Verify your email before linking Google.");
    expect(first).not.toContain("Link Google");
    expect(unlinked).toContain("Link Google");
    expect(unlinked).not.toContain("Google is linked");
    expect(connected).toContain("Google is linked");
    expect(connected).not.toContain("Link Google");
    expect(first + unlinked + connected).not.toContain("private-google");
    for (const id of ["profile", "email", "sessions", "download"]) {
      expect(connected).toContain(`href="#account-${id}"`);
      expect(connected).toContain(`id="account-${id}"`);
    }
  });

  it("offers sign-out only on other sessions without exposing control references", () => {
    const html = render({ ...linked, sessions: [current, other], truncated: true });
    expect(html.match(/Sign out session/gu)).toHaveLength(1);
    expect(html).toContain("Sign out all other sessions");
    expect(html).toContain("Only recent sessions");
    expect(html).not.toContain(other.ref);
    expect(html).not.toContain(current.ref);
  });
});

describe("account commands", () => {
  it("binds every command to the session shown on page load and keeps action details in the POST body", async () => {
    const email = profile.email!;
    const commands: AccountCommand[] = [
      { action: "send-link", email }, { action: "verify-email", token: "t".repeat(43) },
      { action: "revoke-session", ref: other.ref }, { action: "unlink", githubId: "7101", leaveCount: 2 },
      { action: "profile", name: "Oak", timeZone: "UTC" }, { action: "revoke-others" },
    ];
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status: "sent" }))
      .mockImplementation(async () => Response.json({ status: "ok", account: profile }));
    for (const command of commands) {
      const result = await requestAccount(command, current.ref, send);
      expect(result.status).toBe(command.action === "send-link" ? "sent" : "ok");
    }
    expect(send.mock.calls.map(([, options]) => JSON.parse(String(options?.body)))).toEqual(commands);
    for (const [path, options] of send.mock.calls) {
      expect(path).toBe("/api/account");
      expect(options).toMatchObject({ method: "POST", redirect: "error", credentials: "same-origin", cache: "no-store" });
      expect(new Headers(options?.headers).get("x-nutshell-session")).toBe(current.ref);
    }
  });

  it("requires a current session before displaying or submitting changes and ignores a mismatched response", async () => {
    const html = render({ ...profile, sessions: [other] });
    expect(html).toContain("Reload account settings");
    expect(html).not.toMatch(/<form|Sign out session/u);
    const send = vi.fn<typeof fetch>();
    const command = { action: "revoke-others" } as const;
    for (const missing of [undefined, "", "invalid"]) {
      await expect(requestAccount(command, missing, send)).resolves.toEqual({ status: "denied" });
    }
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(Response.json({ status: "ok", account: profile }));
    await expect(requestAccount(command, other.ref, send)).resolves.toEqual({ status: "unavailable" });
  });

  it("rejects unconfirmed updates and hides transport details", async () => {
    const command = { action: "revoke-others" } as const;
    for (const send of [
      async () => Response.json({ status: "ok" }), async () => Response.json({ status: "sent" }),
      async () => Response.json({ status: "ok", account: profile }, { status: 500 }),
      async () => { throw new Error("sensitive details"); },
    ]) await expect(requestAccount(command, current.ref, send)).resolves.toEqual({ status: "unavailable" });
    const conflict = await requestAccount(command, current.ref, async () => Response.json({ status: "conflict", debug: "secret" }, { status: 409 }));
    expect(conflict).toEqual({ status: "conflict" });
    expect(accountMessage("verify-email", conflict.status)).toContain("Accounts stay separate");
    expect(accountMessage("verify-email", "invalid")).toContain("invalid or expired");
    expect(accountMessage("verify-email", "limited")).toContain("Wait a minute");
  });
});
