import type { Metadata } from "next";
import type { ReactNode } from "react";
import { BrandArtwork, SiteHeader } from "../brand";
import { accountEntry, entryMode } from "../entry-mode";
import { githubFailure } from "./github-sign-in-request";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ github?: string | string[]; intent?: string | string[] }> }) {
  const mode = entryMode();
  const account = mode === "live" ? accountEntry() : null;
  let navigation: ReactNode;
  let entry: ReactNode;
  if (process.env.NUTSHELL_WEB_TARGET !== "live" && mode === "local-alpha") {
    const { LocalPersonas } = await import("./personas");
    entry = <>
      <p className="lede">Choose a local fixture identity to open its repositories.</p>
      <LocalPersonas />
    </>;
  } else if (account?.email) {
    const { EmailSignIn } = await import("./email-sign-in");
    const { intent, github } = await searchParams;
    const signup = intent === "signup";
    navigation = signup ? <a href="/login">Sign in</a> : <a href="/login?intent=signup">Create account</a>;
    entry = <EmailSignIn signup={signup} github={account.github} externalMail={account.externalMail}
      initialFailure={githubFailure(github)} />;
  } else if (account?.github) {
    const { GitHubSignIn } = await import("./github-sign-in");
    entry = <>
      <p className="lede">Sign in with GitHub to see the repositories you can access in Nutshell.</p>
      <GitHubSignIn initialFailure={githubFailure((await searchParams).github)} />
    </>;
  } else {
    entry = <p className="lede" role="alert">Sign-in is unavailable. Try again later.</p>;
  }

  return (
    <>
      <SiteHeader>{navigation}</SiteHeader>
      <main className="content-shell login-content" id="content" tabIndex={-1}>
        <BrandArtwork className="login-artwork" />
        {!account?.email && <h1>Sign in</h1>}
        {entry}
      </main>
    </>
  );
}
