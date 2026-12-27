import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RepositorySelection from "./app/page";
import RepositoryPage from "./app/repos/[repositoryId]/page";
import WorkspacePage from "./app/repos/[repositoryId]/workspace/page";
import { accountEntry } from "./entry-mode";
import ConfirmPage from "./login/confirm/page";
import { LinkHelp } from "./login/email-sign-in";
import LoginPage from "./login/page";
import HomePage from "./page";

type Repository = { id: string; name: string; description: string; role?: string };
const { loadConfig, listRepositories, readRepository, readGitHubWorkspace, fixtureOnboarding, fixtureSnapshot, session,
  getIdentityPreview, getIdentityStatus, listWorkspaceInvites, getWorkspaceAccess } = vi.hoisted(() => ({
  loadConfig: vi.fn<() => { mode: "local-alpha" | "live"; reviewMail?: object; smtp?: object; githubApp?: object; google?: object;
    enrollment?: { mode: "closed" | "invited" | "public"; ownerGitHubId?: string } }>(),
  listRepositories: vi.fn<() => Promise<Repository[] | null>>(),
  readRepository: vi.fn<() => Promise<Repository | null>>(),
  readGitHubWorkspace: vi.fn(),
  fixtureOnboarding: vi.fn(),
  fixtureSnapshot: vi.fn(),
  session: vi.fn(),
  getIdentityPreview: vi.fn(),
  getIdentityStatus: vi.fn(),
  listWorkspaceInvites: vi.fn(),
  getWorkspaceAccess: vi.fn(),
}));
vi.mock("@nutshell/server/config", () => ({ loadConfig }));
vi.mock("@nutshell/server/runtime", () => ({
  listRepositories, readRepository, readGitHubWorkspace, getSession: session, getIdentityStatus, getIdentityPreview,
  listWorkspaceInvites, getWorkspaceAccess,
}));
vi.mock("@nutshell/server/fixture-onboarding", () => ({ readFixtureOnboarding: fixtureOnboarding }));
vi.mock("@nutshell/server/fixture-sync", () => ({ readFixtureSnapshot: fixtureSnapshot }));
vi.mock("@nutshell/server/fixture-drafts", () => ({ canEditFixtureMarkdown: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("not-found"); },
  redirect: (url: string) => { throw new Error("redirect " + url); },
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("./brand", () => ({ BrandArtwork: () => null, SiteHeader: ({ children }: { children?: ReactNode }) => children }));
vi.mock("./marketing-preview", () => ({ MarketingPreview: () => <span>Fixture preview</span> }));
vi.mock("./app/repos/[repositoryId]/workspace/workspace-shell", () => ({ WorkspaceShell: ({ data }: {
  data: { provider: string; canEdit: boolean; status: string; revision: string };
}) => <div data-provider={data.provider} data-edit={data.canEdit} data-status={data.status}>{data.revision}</div> }));

const repo = { id: "31", name: "Authorized GitHub example", description: "", role: "maintain" };
const params = Promise.resolve({ repositoryId: repo.id });
const searchParams = Promise.resolve({});
const combined = { mode: "live", reviewMail: {}, githubApp: {} } as const;
const external = { mode: "live", smtp: { password: "private-smtp", recipients: ["allow@example.test"] } } as const;
const linkedExternal = { ...external, githubApp: {} };
const verified = { email: null, name: "Owner", linked: true, verified: true, githubId: "513" };
const access = { githubId: "513", githubAdmin: false, role: "owner", members: [], invites: [], transfer: null };
const offer = { id: "7a729868-ee2e-48c3-a7b2-15849eeaeb79", githubId: "602", expiresAt: "2026-12-30T15:00:00Z" };

beforeEach(() => {
  vi.resetAllMocks();
  loadConfig.mockReturnValue({ mode: "live" });
  getIdentityStatus.mockResolvedValue(verified);
  listWorkspaceInvites.mockResolvedValue([]);
  getWorkspaceAccess.mockResolvedValue(access);
});

describe("mode-specific entry surfaces", () => {
  it("limits the interactive demo and its navigation to local review", async () => {
    const account = renderToStaticMarkup(await HomePage());
    expect(account).toContain("Your codebase.");
    expect(account).toContain("In a Nutshell.");
    expect(account).toContain('href="/login">Get started');
    expect(account).not.toMatch(/Fixture preview|Open local alpha|#product|#how-it-works/u);

    loadConfig.mockReturnValue({ mode: "local-alpha" });
    const local = renderToStaticMarkup(await HomePage());
    expect(local).toContain("Open local alpha");
    expect(local).toContain("Fixture preview");
    expect(local).toContain('href="#product"');
    expect(local).not.toContain("Sign up with email");

    loadConfig.mockImplementation(() => { throw new Error("private configuration error"); });
    const unavailable = renderToStaticMarkup(await HomePage());
    expect(unavailable).toContain("Sign-in is unavailable.");
    expect(unavailable).not.toMatch(/private configuration error|Fixture preview|#product|href="\/login"|Open local alpha/u);
    expect(unavailable).not.toMatch(/#guide|#about|Sign up with email/u);
  });

  it("links the public feature guide and About section without reading any private data", async () => {
    for (const config of [{ mode: "live" }, { mode: "live", reviewMail: {} }, combined] as const) {
      loadConfig.mockReturnValue(config);
      const page = renderToStaticMarkup(await HomePage());
      for (const id of ["guide", "about", "guide-vault", "guide-memory-graph", "guide-product-map", "guide-changes",
        "agents-and-cli", "workspace", "agent-workflow", "cli", "access"]) {
        expect(page).toContain(`href="#${id}"`);
        expect(page.split(`id="${id}"`)).toHaveLength(2);
      }
      expect(page).toContain("About Nutshell");
      expect(page).toContain("Memory Graph");
      expect(page).toContain("Product Map");
      expect(page).toContain("Copy mapping request");
      expect(page).toContain("nutshell map --json");
      expect(page).toContain("nutshell validate --base origin/main --head HEAD");
      expect(page).toMatch(/nutshell evidence capture [^<]* --preview<\/code>/u);
      expect(page.includes("download your profile and session summaries")).toBe("reviewMail" in config);
      expect(page).toContain('href="/login">Sign in');
      expect(page.includes('href="/login?intent=signup">Sign up with email')).toBe("reviewMail" in config);
      expect(page.includes("GitHub connections are currently off")).toBe("reviewMail" in config && !("githubApp" in config));
      expect(page).not.toMatch(/Fixture preview|Orbit Garden|Open local alpha|#how-it-works|\/app\/repos\//u);
    }
    for (const read of [session, listRepositories, readRepository, readGitHubWorkspace, fixtureSnapshot, listWorkspaceInvites, getWorkspaceAccess]) {
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("renders live sign-in or local personas only for the configured mode", async () => {
    const live = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ github: "unavailable" }) }));
    expect(live).toContain("Continue with GitHub");
    expect(live).toContain("Couldn’t sign in with GitHub");
    expect(live).not.toMatch(/name="password"|Continue with Google/u);
    expect(live).not.toMatch(/Local fixture identities|Coordinator|Other repository user/u);

    loadConfig.mockReturnValue({ mode: "local-alpha" });
    const local = renderToStaticMarkup(await LoginPage({ searchParams }));
    expect(local).toContain("Local fixture identities");
    expect(local).not.toContain("Continue with GitHub");

    loadConfig.mockImplementation(() => { throw new Error("private configuration error"); });
    const unavailable = renderToStaticMarkup(await LoginPage({ searchParams }));
    expect(unavailable).toContain("Sign-in is unavailable.");
    expect(unavailable).not.toMatch(/private configuration error|Local fixture identities|Continue with GitHub/u);
  });

  it("keeps closed sign-in and recovery available, and only exposes the enrollment mode", async () => {
    const enrollment = { mode: "closed", ownerGitHubId: "76355431" } as const;
    loadConfig.mockReturnValue({ ...linkedExternal, enrollment });
    const signup = { searchParams: Promise.resolve({ intent: "signup" }) };
    const closed = renderToStaticMarkup(await LoginPage(signup));
    expect(closed).toContain("New registrations are closed");
    expect(closed).toContain("Continue with GitHub");
    expect(closed).toContain("Forgot password?");
    expect(closed).not.toMatch(/Create account|76355431|private-smtp|allow@example.test/u);
    expect(JSON.stringify(accountEntry())).not.toMatch(/76355431|private-smtp|allow@example.test/u);
    expect(renderToStaticMarkup(await HomePage())).not.toContain("intent=signup");
    loadConfig.mockReturnValue({ ...linkedExternal, enrollment: { mode: "invited" } });
    const invited = renderToStaticMarkup(await LoginPage(signup));
    expect(invited).toContain("Use the email address you were invited with");
    expect(invited).not.toContain("Continue with GitHub");
    loadConfig.mockReturnValue({ ...linkedExternal, enrollment: { mode: "public" } });
    const open = renderToStaticMarkup(await LoginPage(signup));
    expect(open).toContain("Create account");
    expect(open).toContain("Continue with GitHub");
    loadConfig.mockReturnValue({ mode: "live", githubApp: {}, enrollment });
    getIdentityPreview.mockResolvedValueOnce({ email: null, login: "river", githubId: "101", confirmation: "test-proof", linked: false });
    expect(renderToStaticMarkup(await ConfirmPage())).toContain("Only existing accounts and the designated operator");
  });

  it("separates new and returning email entry without exposing personas or disconnected providers", async () => {
    loadConfig.mockReturnValue({ mode: "live", reviewMail: {} });
    const home = renderToStaticMarkup(await HomePage());
    expect(home).toContain('href="/login?intent=signup">Get started');
    expect(home).toContain('href="/login">Sign in');
    const signup = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ intent: "signup" }) }));
    const login = renderToStaticMarkup(await LoginPage({ searchParams }));
    expect(signup).toContain("Create your account");
    expect(signup).toContain('href="/login">Sign in');
    expect(signup).toContain('autoComplete="new-password"');
    expect(signup).toContain('name="name"');
    expect(signup).toContain('minLength="12"');
    expect(signup).toContain("link GitHub");
    expect(login).toContain("Sign in to Nutshell");
    expect(login).toContain('href="/login?intent=signup">Create account');
    expect(login).toContain('autoComplete="current-password"');
    expect(login).toContain('href="/login?intent=forgot"');
    expect(login).not.toContain('name="name"');
    for (const view of [signup, login]) {
      expect(view).toContain('name="email"');
      expect(view).toContain('type="password"');
      expect(view).toContain('aria-label="Show password"');
      expect(view).not.toMatch(/Continue with GitHub|Continue with Google|Local fixture identities|Coordinator/u);
    }
    expect(home).not.toMatch(/Fixture preview|Open local alpha/u);
  });

  it("requires a session for the empty email account and never discovers or lists repositories", async () => {
    loadConfig.mockReturnValue({ mode: "live", reviewMail: {} });
    session.mockResolvedValueOnce(null);
    await expect(RepositorySelection({})).rejects.toThrow("redirect /login");
    session.mockResolvedValueOnce({ user: { email: "owner@example.test" } });
    const account = renderToStaticMarkup(await RepositorySelection({}));
    expect(account).toContain("owner@example.test");
    expect(account).toContain("Sign out");
    expect(account).toContain("Connect GitHub to continue");
    expect(account).toContain("GitHub is not configured");
    expect(account).not.toMatch(/Find GitHub repositories|Connect GitHub repository|Reconnect GitHub|Available repositories/u);
    expect(listRepositories).not.toHaveBeenCalled();
    expect(listWorkspaceInvites).not.toHaveBeenCalled();
  });

  it("guides email users to their own inbox without exposing the viewer or provider configuration", async () => {
    loadConfig.mockReturnValue(external);
    expect(accountEntry()).toEqual({ email: true, externalMail: true, github: false, google: false });
    session.mockResolvedValueOnce({ user: { email: "owner@example.test" } });
    const home = renderToStaticMarkup(await HomePage());
    expect(home).toContain('href="/login?intent=signup">Get started');
    const account = renderToStaticMarkup(await RepositorySelection({}));
    expect(account).toContain("GitHub is not configured");
    const signup = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ intent: "signup" }) }));
    const login = renderToStaticMarkup(await LoginPage({ searchParams }));
    const help = renderToStaticMarkup(<LinkHelp externalMail />);
    expect(help).toContain("inbox or spam folder");
    for (const html of [signup, login]) expect(html).toContain('type="password"');
    expect(home + account + signup + login + help).not.toMatch(/private-smtp|allow@example|viewer-key|local mail viewer|3444|Continue with GitHub/u);
    expect(renderToStaticMarkup(<LinkHelp externalMail={false} />)).toContain("viewer-key.txt");
  });

  it.each([combined, linkedExternal])("offers both methods on signup and return and distinguishes declined consent", async config => {
    loadConfig.mockReturnValue(config);
    for (const intent of ["signup", "signin"]) {
      const signup = intent === "signup";
      const github = signup ? "denied" : "unavailable";
      const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ github, intent }) }));
      expect(html).toContain(signup ? "Create your account" : "Sign in to Nutshell");
      expect(html).toContain('type="password"');
      expect(html).toContain("Continue with GitHub");
      expect(html).toContain(signup ? "GitHub authorization cancelled" : "Couldn’t sign in with GitHub");
      expect(html).not.toMatch(/Local fixture identities|Connect GitHub repository/u);
    }
    const unknown = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ github: "untrusted" }) }));
    expect(unknown).not.toMatch(/untrusted|role="alert"/u);
  });

  it("offers Google only when configured and never reflects provider credentials or callback errors", async () => {
    loadConfig.mockReturnValue({ ...combined, google: { clientSecret: "private-google" } });
    for (const intent of ["signup", "signin"]) {
      const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ intent, error: "google" }) }));
      expect(html).toContain("Continue with GitHub");
      expect(html).toContain("Continue with Google");
      expect(html).toContain("original method");
      expect(html).not.toContain("private-google");
    }
  });

  it("renders reset, verification and recovery pages without exposing a reset token", async () => {
    loadConfig.mockReturnValue(combined);
    const page = async (params: Record<string, string>) =>
      renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params) }));
    const reset = await page({ intent: "reset", token: "private-reset-link-credential" });
    expect(reset).toContain("Reset password");
    expect(reset).toContain('autoComplete="new-password"');
    expect(reset).not.toMatch(/private-reset-link-credential|name="email"|Continue with GitHub/u);
    const request = await page({ intent: "forgot" });
    expect(request).toContain("Send reset link");
    expect(request).not.toContain('name="password"');
    expect(await page({ intent: "resend" })).toContain("Resend verification link");
    expect(await page({ verified: "1" })).toContain("Email verified");
    expect(await page({ password: "changed" })).toContain("Password updated");
    expect(await page({ error: "invalid-link" })).toContain("no longer valid");
    expect(await page({ error: "secret-provider-message" })).not.toContain("secret-provider-message");
  });

  it.each([combined, linkedExternal])("requires provider proof for this session before discovery or repository reads", async config => {
    loadConfig.mockReturnValue(config);
    getIdentityStatus.mockResolvedValueOnce(null);
    await expect(RepositorySelection({})).rejects.toThrow("redirect /login");
    for (const linked of [false, true]) {
      getIdentityStatus.mockResolvedValueOnce({ email: "owner@example.test", name: "Owner", linked, verified: false });
      const github = linked ? "denied" : "unavailable";
      const html = renderToStaticMarkup(await RepositorySelection({ searchParams: Promise.resolve({ github }) }));
      expect(html).toContain("owner@example.test");
      expect(html).toContain(linked ? "Sign in with GitHub" : "Link GitHub");
      expect(html).toContain(linked ? "GitHub authorization cancelled" : "Couldn’t sign in with GitHub");
      expect(html).not.toMatch(/Find GitHub repositories|Connect GitHub repository|Available repositories/u);
    }
    expect(listRepositories).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
    expect(listWorkspaceInvites).not.toHaveBeenCalled();
    getIdentityStatus.mockResolvedValueOnce(verified);
    listRepositories.mockResolvedValueOnce([repo]);
    const html = renderToStaticMarkup(await RepositorySelection({}));
    expect(html).toContain("Find GitHub repositories");
    expect(html).toContain(repo.name);
  });

  it("shows pending invitations only to a verified live identity, even before its first membership", async () => {
    loadConfig.mockReturnValue(combined);
    listRepositories.mockResolvedValue([]);
    listWorkspaceInvites.mockResolvedValue([{ ...offer, githubId: verified.githubId, role: "viewer", repositoryId: "32", repositoryName: "Pending repository" }]);
    const html = renderToStaticMarkup(await RepositorySelection({}));
    for (const value of ["Your GitHub user ID", "513", "Workspace invitations", "Pending repository", "Viewer", "30 Dec 2026", "Accept invitation", "Decline invitation"]) {
      expect(html).toContain(value);
    }
    expect(html).not.toContain("/app/repos/32");
    loadConfig.mockReturnValue({ mode: "local-alpha" });
    const local = renderToStaticMarkup(await RepositorySelection({}));
    expect(local).not.toMatch(/Your GitHub user ID|Pending repository|Workspace invitations|Connect GitHub repository/u);
    expect(listWorkspaceInvites).toHaveBeenCalledOnce();
  });

  it("distinguishes an invitation lookup outage from an empty list without exposing the cause", async () => {
    loadConfig.mockReturnValue(combined);
    listRepositories.mockResolvedValue([]);
    listWorkspaceInvites.mockRejectedValueOnce(new Error("private provider response"));
    const unavailable = renderToStaticMarkup(await RepositorySelection({}));
    expect(unavailable).toContain("Invitations are unavailable");
    expect(unavailable).not.toMatch(/private provider response|Accept invitation/u);
    const recovered = renderToStaticMarkup(await RepositorySelection({}));
    expect(recovered).not.toMatch(/Invitations are unavailable|Workspace invitations/u);
  });

  it("restricts disconnect to a current Owner with a server-confirmed connection", async () => {
    readGitHubWorkspace.mockResolvedValue(null);
    readRepository.mockResolvedValue(repo);
    const disconnect = { connectionEpoch: 6, sessionRef: "a".repeat(43) };
    const render = async () => renderToStaticMarkup(await RepositoryPage({ params }));
    expect(await render()).not.toContain("Disconnect repository");
    getWorkspaceAccess.mockResolvedValueOnce({ ...access, disconnect });
    const owner = await render();
    expect(owner).toContain("Disconnect repository");
    expect(owner).not.toContain(disconnect.sessionRef);
    expect(owner).not.toContain("Confirm disconnection");
    for (const role of ["viewer", "member", "manager"]) {
      getWorkspaceAccess.mockResolvedValueOnce({ ...access, role, githubAdmin: true, disconnect });
      expect(await render()).not.toContain("Disconnect repository");
    }
  });

  it("restricts people and invitation controls to the Nutshell Owner, independent of GitHub administration", async () => {
    readGitHubWorkspace.mockResolvedValue(null);
    readRepository.mockResolvedValue(repo);
    getWorkspaceAccess.mockResolvedValueOnce({
      ...access, members: [{ githubId: "812", role: "member" }, { githubId: "513", role: "owner" }],
      invites: [{ ...offer, role: "manager" }],
    });
    const owner = renderToStaticMarkup(await RepositoryPage({ params }));
    for (const value of ["GitHub role · maintain", "Your Nutshell role", "Owner", "Invite a teammate", "Review invitation",
      "seven days", "Revoke invitation", "Change role", "Transfer ownership", "Remove member"]) expect(owner).toContain(value);
    expect(owner).not.toContain("Index current revision");
    expect(owner).not.toContain('value="owner"');
    expect(owner.match(/Remove member/g)).toHaveLength(1);

    readRepository.mockResolvedValue({ ...repo, role: "admin" });
    for (const role of ["viewer", "member", "manager"]) {
      getWorkspaceAccess.mockResolvedValueOnce({ ...access, githubAdmin: true, role });
      const html = renderToStaticMarkup(await RepositoryPage({ params }));
      expect(html).toContain("Your Nutshell role");
      expect(html).not.toMatch(/Invite a teammate|Change role|Revoke invitation|Remove member|Transfer ownership|Index current revision/u);
    }
    getWorkspaceAccess.mockResolvedValueOnce(null);
    await expect(RepositoryPage({ params })).rejects.toThrow("not-found");
  });

  it("separates pending ownership cancellation from acceptance by the named GitHub administrator", async () => {
    readGitHubWorkspace.mockResolvedValue(null);
    readRepository.mockResolvedValue(repo);
    getWorkspaceAccess.mockResolvedValueOnce({ ...access, transfer: offer });
    const owner = renderToStaticMarkup(await RepositoryPage({ params }));
    expect(owner).toContain("Cancel transfer");
    expect(owner).not.toContain("Accept ownership");
    getWorkspaceAccess.mockResolvedValue({ ...access, githubId: offer.githubId, role: "member", transfer: offer });
    const blocked = renderToStaticMarkup(await RepositoryPage({ params }));
    expect(blocked).toContain("needs repository administrator access");
    expect(blocked).not.toMatch(/Cancel transfer|Accept ownership/u);
    readRepository.mockResolvedValue({ ...repo, role: "admin" });
    expect(renderToStaticMarkup(await RepositoryPage({ params }))).not.toContain("Accept ownership");
    getWorkspaceAccess.mockResolvedValue({ ...access, githubId: offer.githubId, githubAdmin: true, role: "member", transfer: offer });
    const target = renderToStaticMarkup(await RepositoryPage({ params }));
    expect(target).toContain("Accept ownership");
    expect(target).not.toMatch(/Cancel transfer|Review invitation/u);
  });

  it("shows only the pending account pair for explicit approval and distinguishes GitHub-first sign-in", async () => {
    loadConfig.mockReturnValue(combined);
    const preview = { email: "owner@example.test", login: "river-example", githubId: "513", confirmation: "test-proof", linked: false };
    getIdentityPreview.mockResolvedValueOnce(preview);
    const linking = renderToStaticMarkup(await ConfirmPage());
    for (const label of [preview.email, "@" + preview.login, preview.githubId, "Confirm link", "Cancel"]) expect(linking).toContain(label);
    expect(linking).not.toMatch(/test-proof|Find GitHub repositories|Install Nutshell/u);
    for (const candidate of [{ ...preview, email: null }, { ...preview, linked: true }]) {
      getIdentityPreview.mockResolvedValueOnce(candidate);
      const signin = renderToStaticMarkup(await ConfirmPage());
      expect(signin).toContain("Confirm sign-in");
      expect(signin).not.toMatch(/Confirm link|test-proof/u);
      if (!candidate.email) expect(signin).not.toContain(preview.email);
    }
    expect(listRepositories).not.toHaveBeenCalled();
  });

  it("withholds identity information and confirmation actions for expired or unsupported requests", async () => {
    await expect(ConfirmPage()).rejects.toThrow("redirect /login");
    loadConfig.mockReturnValue({ mode: "live", reviewMail: {} });
    await expect(ConfirmPage()).rejects.toThrow("redirect /login");
    expect(getIdentityPreview).not.toHaveBeenCalled();
    loadConfig.mockReturnValue(combined);
    getIdentityPreview.mockResolvedValueOnce(null);
    const html = renderToStaticMarkup(await ConfirmPage());
    expect(html).toContain("Confirmation unavailable");
    expect(html).not.toMatch(/GitHub user ID|Confirm link|Confirm sign-in/u);
  });

  it("provides a safe live reconnect action and shows only an authorized repository role", async () => {
    listRepositories.mockResolvedValueOnce([]);
    const empty = renderToStaticMarkup(await RepositorySelection({}));
    expect(empty).toContain("Reconnect GitHub");
    expect(empty).toContain("check the repository association");
    expect(empty).toContain("Find GitHub repositories");
    expect(empty).not.toContain(repo.name);

    listRepositories.mockResolvedValueOnce([repo]);
    const available = renderToStaticMarkup(await RepositorySelection({}));
    expect(available).toContain(repo.name);
    expect(available).toContain("GitHub role · maintain");
    listRepositories.mockResolvedValueOnce(null);
    await expect(RepositorySelection({})).rejects.toThrow("redirect /login");

    loadConfig.mockReturnValue({ mode: "local-alpha" });
    listRepositories.mockResolvedValueOnce([]);
    const local = renderToStaticMarkup(await RepositorySelection({}));
    expect(local).toContain("No repositories are available to this identity.");
    expect(local).not.toContain("Find GitHub repositories");
  });

  it("shows the pending live overview and denies unverified workspace access", async () => {
    readGitHubWorkspace.mockResolvedValueOnce(null);
    readRepository.mockResolvedValueOnce(null);
    await expect(RepositoryPage({ params })).rejects.toThrow("not-found");
    const pending = { repository: repo, userId: "reader", snapshot: {
      status: "pending", headRevision: "a".repeat(40), revision: null, snapshot: null, indexedAt: null,
    } };
    readGitHubWorkspace.mockResolvedValueOnce(pending);
    const overview = renderToStaticMarkup(await RepositoryPage({ params }));
    expect(overview).toContain(repo.name);
    expect(overview).toContain('href="/app/repos/31/notifications"');
    expect(overview).toContain("Repository setup");
    expect(overview).toContain("Checking GitHub setup…");
    expect(overview).toContain("Waiting for the first indexed snapshot.");
    expect(overview).not.toContain("Open workspace");
    expect(overview).not.toContain("Index current revision");
    expect(overview).not.toContain("Setup pull request");
    readGitHubWorkspace.mockResolvedValueOnce(pending);
    const workspace = renderToStaticMarkup(await WorkspacePage({ params, searchParams }));
    expect(workspace).toContain("This repository is waiting for its first indexed snapshot.");
    readGitHubWorkspace.mockResolvedValueOnce(null);
    await expect(WorkspacePage({ params, searchParams })).rejects.toThrow("not-found");
    expect(readRepository).toHaveBeenCalledOnce();
    expect(fixtureOnboarding).not.toHaveBeenCalled();
    expect(fixtureSnapshot).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
  });

  it("shows explicit current-revision indexing only for a current live administrator when needed", async () => {
    const repository = { ...repo, role: "admin" };
    const revision = "a".repeat(40);
    const pending = { status: "pending", headRevision: revision, revision: null, snapshot: null, indexedAt: null };
    readGitHubWorkspace.mockResolvedValueOnce({ repository, userId: "archived-admin", snapshot: pending });
    expect(renderToStaticMarkup(await RepositoryPage({ params }))).not.toContain("Index current revision");
    getWorkspaceAccess.mockResolvedValue({ ...access, githubAdmin: true });
    readGitHubWorkspace.mockResolvedValueOnce({ repository, userId: "admin", snapshot: pending });
    expect(renderToStaticMarkup(await RepositoryPage({ params }))).toContain("Index current revision");
    const current = { status: "current", headRevision: revision, revision, snapshot: {}, indexedAt: "2026-11-27T16:40:00Z" };
    readGitHubWorkspace.mockResolvedValueOnce({ repository, userId: "admin", snapshot: current });
    const indexed = renderToStaticMarkup(await RepositoryPage({ params }));
    expect(indexed).toContain("Open workspace");
    expect(indexed).not.toContain("Index current revision");
  });

  it("preserves authorized setup access when live index status is unavailable", async () => {
    readGitHubWorkspace.mockResolvedValueOnce(null);
    readRepository.mockResolvedValueOnce(repo);
    const overview = renderToStaticMarkup(await RepositoryPage({ params }));
    expect(overview).toContain("Repository setup");
    expect(overview).toContain("Workspace indexing is unavailable.");
    expect(overview).not.toContain("Open workspace");
    expect(fixtureSnapshot).not.toHaveBeenCalled();
  });

  it("opens an authorized retained live workspace and shows which revision survived a failed head", async () => {
    const revision = "a".repeat(40);
    readGitHubWorkspace.mockResolvedValue({ repository: repo, userId: "reader", snapshot: {
      status: "invalid", revision, headRevision: "b".repeat(40), indexedAt: "2026-11-27T16:40:00Z",
      snapshot: { documents: [], entities: [], changes: [], config: { entity_kinds: [] } },
    } });
    const overview = renderToStaticMarkup(await RepositoryPage({ params }));
    expect(overview).toContain("The current GitHub revision could not be indexed.");
    expect(overview).toContain(revision);
    expect(overview).toContain('href="/app/repos/31/workspace">Open workspace');
    const workspace = renderToStaticMarkup(await WorkspacePage({ params, searchParams: Promise.resolve({ history: "ignored" }) }));
    expect(workspace).toContain('data-provider="github" data-edit="false" data-status="invalid"');
    expect(workspace).toContain(revision);
    expect(fixtureSnapshot).not.toHaveBeenCalled();
  });
});
