import { getAccountControls } from "@nutshell/server/runtime";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Download, KeyRound, Monitor, UserRound } from "lucide-react";
import { accountEntry } from "../../entry-mode";
import { RefreshWorkspaceAccess } from "../refresh-workspace-access";
import { AccountHeader } from "./account-header";
import { AccountSettings } from "./account-settings";

export const metadata: Metadata = { title: "Account settings" };
export const dynamic = "force-dynamic";

export default async function AccountPage({ searchParams }: {
  searchParams?: Promise<{ google?: string | string[] }>;
}) {
  const entry = accountEntry();
  if (!entry.email) notFound();
  const account = await getAccountControls(await headers()).catch(() => undefined);
  if (account === null) redirect("/login");
  const googleResult = (await searchParams)?.google;
  return <>
    <AccountHeader settings />
    <RefreshWorkspaceAccess />
    <main className="content-shell account-settings" id="content" tabIndex={-1}>
      <div className="account-index">
        <h1>Account settings</h1>
        {account && <nav aria-label="Account settings">
          <a href="#account-profile"><UserRound size={16} strokeWidth={1.5} aria-hidden />Profile</a>
          <a href="#account-email"><KeyRound size={16} strokeWidth={1.5} aria-hidden />Sign-in methods</a>
          <a href="#account-sessions"><Monitor size={16} strokeWidth={1.5} aria-hidden />Sessions</a>
          <a href="#account-download"><Download size={16} strokeWidth={1.5} aria-hidden />Downloads</a>
        </nav>}
      </div>
      {account ? <AccountSettings key={account.sessions.find(session => session.current)?.ref} initial={account}
        google={entry.google} googleResult={googleResult === "error" || googleResult === "linked" ? googleResult : undefined}
        github={entry.github} externalMail={entry.externalMail} timeZones={["UTC", ...Intl.supportedValuesOf("timeZone")]} />
        : <p role="alert">Account settings are unavailable. <a href="/app/account">Try again</a></p>}
    </main>
  </>;
}
