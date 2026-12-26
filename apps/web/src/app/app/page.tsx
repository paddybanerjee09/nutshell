import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSession, listRepositories } from "@nutshell/server/runtime";
import { SiteHeader } from "../brand";
import { accountEntry, entryMode } from "../entry-mode";
import { GitHubConnections } from "./github-connections";
import { SignOut } from "./sign-out";

export const metadata: Metadata = { title: "Repositories" };
export const dynamic = "force-dynamic";

export default async function RepositorySelection() {
  const mode = entryMode();
  if (mode === "unavailable") redirect("/login");
  if (mode === "live" && !accountEntry().github) {
    const session = await getSession(await headers());
    if (!session) redirect("/login");
    return (
      <>
        <SiteHeader><SignOut /></SiteHeader>
        <main className="content-shell" id="content" tabIndex={-1}>
          <h1>No repositories yet</h1>
          <p className="lede" style={{ overflowWrap: "anywhere" }}>Signed in as <bdi>{session.user.email}</bdi>.</p>
          <section className="repository-setup">
            <h2>GitHub setup</h2>
            <p>GitHub is not configured for this private installation. The local mail viewer only works with isolated review accounts.</p>
            <p>To join a workspace, you’ll need a linked GitHub account with read access to the repository and a Nutshell membership.</p>
          </section>
        </main>
      </>
    );
  }
  const repositories = await listRepositories(await headers()).catch(() => undefined);
  if (repositories === null) redirect("/login");

  return (
    <>
      <SiteHeader><SignOut /></SiteHeader>
      <main className="content-shell" id="content" tabIndex={-1}>
        <h1>Repositories</h1>
        {repositories === undefined ? (
          <p className="lede" role="alert">Repository access is unavailable. Try again later.</p>
        ) : repositories.length === 0 ? (
          mode === "live" ? <>
            <p className="lede">No repositories are available to this GitHub account.</p>
            <p>Reconnect GitHub to renew authorization, or check the repository association with your workspace coordinator.</p>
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
        {mode === "live" && <GitHubConnections />}
      </main>
    </>
  );
}
