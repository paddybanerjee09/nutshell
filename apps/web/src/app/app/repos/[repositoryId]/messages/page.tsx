import { workspaceRequestSchema } from "@nutshell/core/workspace-access";
import { getBoard } from "@nutshell/server/messaging";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { SiteHeader } from "../../../../brand";
import { accountEntry } from "../../../../entry-mode";
import { SignOut } from "../../../sign-out";
import { MessageBoard } from "./message-board";
import "./messages.css";

export const metadata: Metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

export default async function MessagesPage({ params }: { params: Promise<{ repositoryId: string }> }) {
  const { repositoryId } = await params;
  if (!accountEntry().github || !workspaceRequestSchema.shape.repositoryId.safeParse(repositoryId).success) notFound();
  const board = await getBoard(await headers(), repositoryId).catch(() => undefined);
  if (board === null) notFound();
  return <>
    <SiteHeader><SignOut /></SiteHeader>
    <main id="content" tabIndex={-1}>
      {board ? <MessageBoard key={repositoryId + board.sessionRef} repositoryId={repositoryId} initial={board} />
        : <div className="content-shell">
          <a className="back-link" href="/app">Repositories</a>
          <h1>Messages</h1>
          <p role="alert">Messages are temporarily unavailable. <a href={`/app/repos/${repositoryId}/messages`}>Try again</a></p>
        </div>}
    </main>
  </>;
}
