import { getAccountControls } from "@nutshell/server/runtime";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { BrandArtwork } from "../../brand";
import { accountEntry } from "../../entry-mode";
import { RefreshWorkspaceAccess } from "../refresh-workspace-access";
import { AccountHeader } from "./account-header";
import { AccountSettings } from "./account-settings";

export const metadata: Metadata = { title: "Account settings" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const entry = accountEntry();
  if (!entry.email) notFound();
  const account = await getAccountControls(await headers()).catch(() => undefined);
  if (account === null) redirect("/login");
  return <>
    <AccountHeader settings />
    <RefreshWorkspaceAccess />
    <main className="content-shell account-settings" id="content" tabIndex={-1}>
      <div className="account-title">
        <BrandArtwork className="account-artwork" />
        <h1>Account settings</h1>
      </div>
      {account ? <AccountSettings key={account.sessions.find(session => session.current)?.ref} initial={account}
        github={entry.github} externalMail={entry.externalMail} timeZones={["UTC", ...Intl.supportedValuesOf("timeZone")]} />
        : <p role="alert">Account settings are unavailable. <a href="/app/account">Try again</a></p>}
    </main>
  </>;
}
