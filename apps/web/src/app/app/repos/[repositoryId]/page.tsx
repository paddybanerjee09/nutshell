import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight, Download, FolderGit2, GitPullRequest, KeyRound, MessagesSquare, Unplug, Users } from "lucide-react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { readFixtureOnboarding } from "@nutshell/server/fixture-onboarding";
import { readFixtureSnapshot } from "@nutshell/server/fixture-sync";
import { getWorkspaceAccess, readGitHubWorkspace, readRepository } from "@nutshell/server/runtime";
import { SiteHeader } from "../../../brand";
import { accountEntry, entryMode } from "../../../entry-mode";
import { AccountHeader } from "../../account/account-header";
import { SignOut } from "../../sign-out";
import { PersonalDownload } from "../../personal-download";
import { WorkspacePeople } from "../../workspace-access";
import { RepositoryConnection } from "../../repository-connection";
import { RefreshWorkspaceAccess } from "../../refresh-workspace-access";
import { GitHubIndexRequest } from "./github-index-request";
import { GitHubSetup } from "./github-setup";
import { AgentCredentials } from "./agent-credentials";
import { NotificationLink } from "./notifications/notification-link";
import "./messages/messages.css";
import "../../repositories.css";
import "./repository-detail.css";

export const metadata: Metadata = { title: "Repository" };
export const dynamic = "force-dynamic";

const liveIndexStatus = {
  pending: "Waiting for the first indexed snapshot.",
  current: "The current GitHub revision is indexed.",
  stale: "Showing the last valid snapshot while the current GitHub revision is pending.",
  invalid: "The current GitHub revision could not be indexed.",
} as const;

export default async function RepositoryPage({ params }: { params: Promise<{ repositoryId: string }> }) {
  const mode = entryMode();
  if (mode === "unavailable") notFound();
  const { repositoryId } = await params;
  const requestHeaders = await headers();
  const live = mode === "live" ? await readGitHubWorkspace(requestHeaders, repositoryId).catch(() => null) : null;
  const repository = live?.repository ?? await readRepository(requestHeaders, repositoryId).catch(() => null);
  if (!repository) notFound();

  let panel: ReactNode;
  if (mode === "live") {
    const snapshot = live?.snapshot;
    const access = await getWorkspaceAccess(requestHeaders, repository.id).catch(() => null);
    if (!access) notFound();
    const admin = access.githubAdmin;
    const owner = access.role === "owner";
    const canConfigure = admin && owner;
    const path = "/app/repos/" + encodeURIComponent(repository.id);
    panel = <>
      <RefreshWorkspaceAccess />
      <div className="repository-detail">
        <div className="repository-rail">
          <nav aria-label="Repository sections">
            <a href="#workspace-index"><FolderGit2 aria-hidden />Workspace</a>
            <a href="#repository-setup"><GitPullRequest aria-hidden />Repository setup</a>
            <a href="#workspace-access"><Users aria-hidden />Workspace access</a>
            <a href="#work-downloads"><Download aria-hidden />Your contributions</a>
            {owner && <a href="#agent-credentials"><KeyRound aria-hidden />Agent credentials</a>}
            {owner && access.disconnect && <a href="#repository-connection"><Unplug aria-hidden />Connection</a>}
          </nav>
          {repository.role && <section aria-labelledby="github-access">
            <h2 id="github-access">GitHub access</h2>
            <p>GitHub role · {repository.role}</p>
          </section>}
        </div>
        <div className="repository-sections">
          <section className="repository-setup" id="workspace-index" aria-labelledby="workspace-heading" tabIndex={-1}>
            <div className="repository-title">
              <h2 id="workspace-heading">Workspace</h2>
              {snapshot?.revision && snapshot.snapshot &&
                <a className="setup-button" href={path + "/workspace"}>Open workspace <ArrowRight aria-hidden /></a>}
            </div>
            <p role="status" className="repository-index" data-state={snapshot?.status}>
              {snapshot ? liveIndexStatus[snapshot.status] : "Workspace indexing is unavailable."}
            </p>
            {snapshot?.revision && snapshot.snapshot &&
              <dl className="setup-revision"><dt>Indexed revision</dt><dd><code>{snapshot.revision}</code></dd></dl>}
            {canConfigure && snapshot?.status !== "current" &&
              <GitHubIndexRequest key={access.sessionRef} repositoryId={repository.id} sessionRef={access.sessionRef} />}
            <div className="repository-communication">
              <a href={path + "/messages"}>
                <MessagesSquare aria-hidden />Messages
              </a>
              <NotificationLink key={access.githubId + ":" + repository.id} repositoryId={repository.id} />
            </div>
          </section>
          <GitHubSetup repositoryId={repository.id} canConfigure={canConfigure} sessionRef={access.sessionRef} />
          <WorkspacePeople repositoryId={repository.id} repositoryName={repository.name} access={access} admin={admin} />
          <section className="repository-setup" id="work-downloads" aria-labelledby="contributions-heading" tabIndex={-1}>
            <h2 id="contributions-heading">Your contributions</h2>
            <p>Download current versions of tasks and team notes you created here. Large collections come in parts. Keep the JSON files private.</p>
            <div className="personal-downloads">
              <PersonalDownload source={{ kind: "tasks", repositoryId }} sessionRef={access.sessionRef} />
              <PersonalDownload source={{ kind: "notes", repositoryId }} sessionRef={access.sessionRef} />
            </div>
          </section>
          {owner && <AgentCredentials key={[access.githubId, repository.id, access.sessionRef].join(":")}
            repositoryId={repository.id} repositoryName={repository.name} sessionRef={access.sessionRef} />}
          {owner && access.disconnect && <RepositoryConnection
            key={[repository.id, repository.name, access.disconnect.connectionEpoch, access.disconnect.sessionRef].join(":")}
            repositoryId={repository.id} repositoryName={repository.name} confirmation={access.disconnect} />}
        </div>
      </div>
    </>;
  } else if (process.env.NUTSHELL_WEB_TARGET !== "live") {
    const { RepositorySetup } = await import("./setup-panel");
    const setup = await readFixtureOnboarding(requestHeaders, repositoryId).catch(() => null);
    const snapshot = await readFixtureSnapshot(requestHeaders, repositoryId).catch(() => null);
    const sync = snapshot ? { status: snapshot.status, headRevision: snapshot.headRevision, revision: snapshot.revision } : null;
    panel = <RepositorySetup repositoryId={repository.id} initialSetup={setup} initialSnapshot={sync} />;
  } else notFound();

  return (
    <>
      {accountEntry().email ? <AccountHeader /> : <SiteHeader><SignOut /></SiteHeader>}
      <main className="repository-shell" id="content" tabIndex={-1}>
        <a className="back-link" href="/app"><ArrowLeft aria-hidden />Repositories</a>
        <h1><bdi>{repository.name}</bdi></h1>
        {repository.description && <p className="lede">{repository.description}</p>}
        {panel}
      </main>
    </>
  );
}
