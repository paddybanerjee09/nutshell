import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { canEditFixtureMarkdown } from "@nutshell/server/fixture-drafts";
import { readFixtureSnapshot } from "@nutshell/server/fixture-sync";
import { getIdentityStatus, getSession, readGitHubWorkspace, readRepository } from "@nutshell/server/runtime";
import { BrandArtwork, SiteHeader } from "../../../../brand";
import { accountEntry, entryMode } from "../../../../entry-mode";
import { taskReturnPath } from "../../../../login/task-return";
import { TaskReturnLink } from "../../../../login/task-return-link";
import { RefreshWorkspaceAccess } from "../../../refresh-workspace-access";
import { hasIndexedSnapshot, workspaceData } from "./workspace-data";
import { WorkspaceShell } from "./workspace-shell";
import { taskTarget } from "./workspace-work";
import "./workspace.css";

export const metadata: Metadata = { title: "Workspace" };
export const dynamic = "force-dynamic";

export default async function WorkspacePage({ params, searchParams }: {
  params: Promise<{ repositoryId: string }>;
  searchParams: Promise<{ history?: string | string[]; note?: string | string[]; task?: string | string[] }>;
}) {
  const mode = entryMode();
  if (mode === "unavailable") notFound();
  const { repositoryId } = await params;
  const request = await headers();
  const query = await searchParams;
  const { history, note, task } = query;
  const initialTask = taskTarget(task);
  const initialHistory = typeof history === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(history) ? {
    changeId: history,
    ...(typeof note === "string" && note.length <= 512 ? { path: note } : {}),
  } : undefined;
  if (mode === "live") {
    if (initialTask && Object.keys(query).length === 1 && taskReturnPath(repositoryId, initialTask)) {
      const entry = accountEntry();
      if (entry.email && entry.github) {
        const identity = await getIdentityStatus(request).catch(() => undefined);
        if (identity === undefined) notFound();
        if (!identity?.verified) return <>
          <SiteHeader />
          <main className="content-shell login-content" id="content" tabIndex={-1}>
            <BrandArtwork className="login-artwork" />
            <h1>{identity ? "Confirm your GitHub identity" : "Sign in to open a task"}</h1>
            <p className="lede">Sign in with GitHub in this tab. Nutshell will check your workspace access before opening the task.</p>
            <TaskReturnLink signedIn={Boolean(identity)} repositoryId={repositoryId} taskId={initialTask} />
          </main>
        </>;
      }
    }
    const live = await readGitHubWorkspace(request, repositoryId).catch(() => null);
    if (!live) notFound();
    if (!hasIndexedSnapshot(live.snapshot)) return <>
      <RefreshWorkspaceAccess />
      <AwaitingIndex repository={live.repository} invalid={live.snapshot.status === "invalid"} />
    </>;
    const data = workspaceData(live.repository, live.userId, live.snapshot, Boolean(live.editorSession), "github");
    // Discard in-memory controls and loaded private data when a refreshed grant changes.
    // Persistent layout preferences remain scoped to the user and repository.
    return <><RefreshWorkspaceAccess /><WorkspaceShell key={[data.layoutKey, live.accessKey, live.sessionRef, live.editorSession].join(":")}
      data={data} initialHistory={initialHistory} initialTask={initialTask} editorSession={live.editorSession}
      sessionRef={live.sessionRef} /></>;
  }
  const [session, repository, snapshot] = await Promise.all([
    getSession(request), readRepository(request, repositoryId), readFixtureSnapshot(request, repositoryId),
  ]);
  if (!session || !repository || !snapshot) notFound();

  if (!hasIndexedSnapshot(snapshot)) return <AwaitingIndex repository={repository} invalid={snapshot.status === "invalid"} />;

  const canEdit = await canEditFixtureMarkdown(request, repositoryId);
  const data = workspaceData(repository, session.user.id, snapshot, canEdit);
  return <WorkspaceShell key={data.layoutKey} data={data} initialHistory={initialHistory} initialTask={initialTask} />;
}

function AwaitingIndex({ repository, invalid }: { repository: { id: string; name: string }; invalid: boolean }) {
  return <main className="content-shell" id="content" tabIndex={-1}>
    <a className="back-link" href={"/app/repos/" + repository.id}>Repository setup</a>
    <h1>{repository.name}</h1>
    <p className="lede">{invalid ? "The current repository head could not be indexed." : "This repository is waiting for its first indexed snapshot."}</p>
  </main>;
}
