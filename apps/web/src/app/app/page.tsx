import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getIdentityStatus, getSession, listRepositories, listWorkspaceInvites } from "@nutshell/server/runtime";
import { SiteHeader } from "../brand";
import { accountEntry, entryMode } from "../entry-mode";
import { GitHubSignIn } from "../login/github-sign-in";
import { githubFailure } from "../login/github-sign-in-request";
import { GitHubConnections } from "./github-connections";
import { SignOut } from "./sign-out";
import { WorkspaceInvitations } from "./workspace-access";
import { RefreshWorkspaceAccess } from "./refresh-workspace-access";
import { AccountHeader } from "./account/account-header";

export const metadata: Metadata = { title: "Repositories" };
export const dynamic = "force-dynamic";

async function accountIdentity(request: Headers, github: boolean) {
  if (github) return getIdentityStatus(request);
  const session = await getSession(request);
  return session && { email: session.user.email, name: session.user.name, linked: false, verified: false, githubId: null };
}

export default async function RepositorySelection({ searchParams }: { searchParams?: Promise<{ github?: string | string[] }> }) {
  const mode = entryMode();
  if (mode === "unavailable") redirect("/login");
  const account = accountEntry();
  const navigation = account.email ? <AccountHeader /> : <SiteHeader><SignOut /></SiteHeader>;
  const request = await headers();
  const failure = account.github ? githubFailure((await searchParams)?.github) : null;
  let githubId: string | null = null;
  if (mode === "live") {
    const identity = await accountIdentity(request, account.github);
    if (!identity) redirect("/login");
    const { linked, verified } = identity;
    if (!linked || !verified) {
      return (
        <>
          {navigation}
          <main className="content-shell" id="content" tabIndex={-1}>
            <h1>{linked ? "Confirm your GitHub identity" : "Connect GitHub to continue"}</h1>
            <p className="lede" style={{ overflowWrap: "anywhere" }}>Signed in as <bdi>{identity.email ?? identity.name}</bdi>.</p>
            {account.github ? <>
              <p>{linked ? "Sign in with your linked GitHub account to access repositories in this session."
                : "GitHub is required to complete setup. Review both identities before linking. You choose a repository separately."}</p>
              <GitHubSignIn variant="setup" label={linked ? "Sign in with GitHub" : "Link GitHub"} initialFailure={failure} />
            </> : <section className="repository-setup">
              <h2>GitHub setup</h2>
              <p>GitHub is not configured for this private installation.
                {!account.externalMail && " The local mail viewer only works with isolated review accounts."}</p>
            </section>}
            <p>To join a workspace, you’ll need a linked GitHub account with read access to the repository and a Nutshell membership.</p>
          </main>
        </>
      );
    }
    githubId = identity.githubId;
  }
  const repositories = await listRepositories(request).catch(() => undefined);
  if (repositories === null) redirect("/login");
  const invitations = mode === "live" && repositories !== undefined
    ? await listWorkspaceInvites(request).catch(() => null) : [];

  return (
    <>
      {navigation}
      <main className="content-shell" id="content" tabIndex={-1}>
        <h1>Repositories</h1>
        {githubId && <p>Your GitHub user ID · <strong>{githubId}</strong></p>}
        {failure && <p role="alert">{failure}</p>}
        {repositories === undefined ? (
          <p className="lede" role="alert">Repository access is unavailable. Try again later.</p>
        ) : repositories.length === 0 ? (
          account.email ? <>
            <p className="lede">No repositories are available yet.</p>
            <p>Check where the Nutshell GitHub App is installed. You’ll choose a repository before connecting it.</p>
          </> : mode === "live" ? <>
            <p className="lede">No repositories are available to this GitHub account.</p>
            <p>Reconnect GitHub to renew authorization, or check the repository association with your workspace Owner.</p>
            <a className="back-link" href="/login">Reconnect GitHub</a>
          </> : <p className="lede">No repositories are available to this identity.</p>
        ) : (
          <ul className="repository-list" aria-label="Available repositories">
            {repositories.map((repository) => (
              <li key={repository.id}>
                <a href={`/app/repos/${encodeURIComponent(repository.id)}`}>
                  <span>{repository.name}</span>
                  {repository.description && <small>{repository.description}</small>}
                  {mode === "live" && "role" in repository && typeof repository.role === "string" && <small>GitHub role · {repository.role}</small>}
                </a>
              </li>
            ))}
          </ul>
        )}
        {mode === "live" && <>
          <RefreshWorkspaceAccess watch={false} />
          <WorkspaceInvitations key={githubId} invitations={invitations} />
          <GitHubConnections key={"connections:" + githubId} />
        </>}
      </main>
    </>
  );
}
