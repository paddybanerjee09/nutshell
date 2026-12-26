import { getTaskInbox } from "@nutshell/server/task-notifications";
import { workspaceRequestSchema } from "@nutshell/core/workspace-access";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { SiteHeader } from "../../../../brand";
import { accountEntry } from "../../../../entry-mode";
import { SignOut } from "../../../sign-out";
import { NotificationCentre } from "./notification-centre";

export const metadata: Metadata = { title: "Task notifications" };
export const dynamic = "force-dynamic";

export default async function NotificationsPage({ params }: { params: Promise<{ repositoryId: string }> }) {
  const { repositoryId } = await params;
  const config = accountEntry();
  if (!config.github || !workspaceRequestSchema.shape.repositoryId.safeParse(repositoryId).success) notFound();
  const inbox = await getTaskInbox(await headers(), repositoryId).catch(() => undefined);
  if (inbox === null) notFound();
  return <>
    <SiteHeader><SignOut /></SiteHeader>
    <main className="content-shell notification-centre" id="content" tabIndex={-1}>
      {inbox ? <NotificationCentre key={repositoryId + inbox.sessionRef} repositoryId={repositoryId} initial={inbox}
        accounts={config.email} externalMail={config.externalMail} />
        : <>
          <a className="back-link" href="/app">Repositories</a>
          <h1>Task notifications</h1>
          <p role="alert">Notifications are temporarily unavailable. <a href={`/app/repos/${repositoryId}/notifications`}>Try again</a></p>
        </>}
    </main>
  </>;
}
