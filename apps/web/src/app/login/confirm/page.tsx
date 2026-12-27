import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getIdentityPreview } from "@nutshell/server/runtime";
import { SiteHeader } from "../../brand";
import { accountEntry } from "../../entry-mode";
import { ClearTaskReturn } from "../task-return-link";
import { ConfirmIdentity } from "./confirm-identity";
import "./confirm.css";

export const metadata: Metadata = { title: "Confirm GitHub identity", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

export default async function ConfirmPage() {
  const account = accountEntry();
  if ((!account.email && !account.enrollment) || !account.github) redirect("/login");
  const preview = await getIdentityPreview(await headers());
  const linking = preview?.email != null && !preview.linked;
  return <>
    <SiteHeader />
    <main className="content-shell login-content confirm-account" id="content" tabIndex={-1}>
      {preview ? <>
        <h1>{linking ? "Link this GitHub account?" : "Confirm GitHub sign-in"}</h1>
        <p className="lede">{linking
          ? "You’ll be able to sign in with either method. Installing the GitHub App and connecting repositories are separate steps."
          : preview.linked ? "Confirm your linked identity to check repository access in this session."
          : account.enrollment === "invited" ? "New invitees should sign up with their invited email first, then link GitHub."
          : account.enrollment === "closed" ? "Only existing accounts and the designated operator can sign in."
          : "If this GitHub identity is new to Nutshell, we’ll create an account. You can choose repositories later."}</p>
        <dl className="identity-review">
          <div><dt>Nutshell account</dt><dd><bdi>{preview.email ?? "@" + preview.login}</bdi></dd></div>
          <div><dt>GitHub identity</dt><dd><bdi>@{preview.login}</bdi></dd></div>
          <div><dt>GitHub user ID</dt><dd>{preview.githubId}</dd></div>
        </dl>
        <ConfirmIdentity confirmation={preview.confirmation} linking={linking} />
      </> : <>
        <ClearTaskReturn />
        <h1>Confirmation unavailable</h1>
        <p className="lede">This request may have expired. Return to Nutshell to start again.</p>
        <a className="back-link" href="/app">Return to Nutshell</a>
      </>}
    </main>
  </>;
}
