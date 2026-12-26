import type { Metadata } from "next";
import { CircleCheck, FolderGit2, Link2, ShieldCheck } from "lucide-react";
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
import { GitHubIdentity, RepositoryList } from "./repository-list";
import "./repositories.css";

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
          <main className="repository-shell repository-proof" id="content" tabIndex={-1}>
            <div>
              <h1>{linked ? "Confirm your GitHub identity" : "Connect GitHub to continue"}</h1>
              {account.github ? <>
                <p>{linked ? "Sign in with your linked GitHub account to access repositories in this session."
                  : "Nutshell uses GitHub to check repository access. You’ll review both accounts before linking them."}</p>
                <GitHubSignIn variant="setup" label={linked ? "Sign in with GitHub" : "Link GitHub"} initialFailure={failure} />
              </> : <section className="repository-setup">
                <h2>GitHub setup</h2>
                <p>GitHub is not configured for this private installation. Ask the person running Nutshell to set up the GitHub App.</p>
                {!account.externalMail && <p>The local mail viewer only works with isolated review accounts.</p>}
              </section>}
            </div>
            <ol className="repository-steps" aria-label="Workspace access">
              <li><CircleCheck aria-hidden /><div><strong>Signed in to Nutshell</strong><bdi>{identity.email ?? identity.name}</bdi></div></li>
              <li aria-current="step">{linked ? <ShieldCheck aria-hidden /> : <Link2 aria-hidden />}
                <div><strong>{linked ? "Verify this session" : "Link your GitHub account"}</strong>
                  {linked ? "Use the GitHub account you linked earlier." : "You’ll choose your repositories separately."}</div>
              </li>
              <li><FolderGit2 aria-hidden /><div><strong>Join a workspace</strong>
                You’ll need a Nutshell membership and read access to the repository on GitHub.</div></li>
            </ol>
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
      <main className="repository-shell" id="content" tabIndex={-1}>
        <header className="repository-title">
          <h1>Repositories</h1>
          {githubId && <GitHubIdentity id={githubId} />}
        </header>
        {failure && <p role="alert">{failure}</p>}
        <div className={mode === "live" ? "repository-directory" : undefined}>
          <div>
            {mode === "live" && <>
              <RefreshWorkspaceAccess watch={false} />
              <WorkspaceInvitations key={githubId} invitations={invitations} />
            </>}
            {repositories === undefined ? (
              <p role="alert">Repository access is unavailable. Try again later.</p>
            ) : repositories.length === 0 ? (
              <div className="repository-empty">
                <FolderGit2 aria-hidden />
                {account.email ? <>
                  <h2>No repositories are available yet.</h2>
                  <p>To join a team, share your GitHub user ID with the workspace Owner. Invitations appear here.</p>
                </> : mode === "live" ? <>
                  <h2>No repositories are available to this GitHub account.</h2>
                  <p>Reconnect GitHub to renew authorization, or check the repository association with your workspace Owner.</p>
                  <a className="back-link" href="/login">Reconnect GitHub</a>
                </> : <h2>No repositories are available to this identity.</h2>}
              </div>
            ) : <RepositoryList key={githubId} repositories={repositories} />}
          </div>
          {mode === "live" && <GitHubConnections key={"connections:" + githubId} />}
        </div>
      </main>
    </>
  );
}
