import type { Metadata } from "next";
import { BrandArtwork, SiteHeader } from "../brand";
import { accountEntry, entryMode } from "../entry-mode";
import { EmailSignIn } from "./email-sign-in";
import { githubFailure } from "./github-sign-in-request";
import "./email-sign-in.css";

export const metadata: Metadata = { title: "Account access", referrer: "no-referrer", robots: { index: false } };
export const dynamic = "force-dynamic";

type Search = { [key in "github" | "intent" | "error" | "verified" | "password"]?: string | string[] };

function accessState(query: Search, { email, google, github, enrollment }: ReturnType<typeof accountEntry>) {
  const requested = query.intent;
  const intent = email && ((requested === "signup" && enrollment !== "closed") || requested === "forgot" || requested === "reset" || requested === "resend")
    ? requested : "signin";
  const error = query.error;
  const failure = google && error === "google"
    ? "Google sign-in didn’t finish. If you already have an account, sign in with your original method and link Google in Account settings."
    : email && error === "invalid-link" ? "The email link is no longer valid. Request a new one."
    : github ? githubFailure(query.github) : null;
  const notice = !failure && email && intent === "signin" ? query.verified === "1"
    ? "Email verified. Sign in to continue."
    : query.password === "changed" ? "Password updated. Sign in with your new password." : null : null;
  return { intent, failure, notice, invalidLink: email && error === "invalid-link" } as const;
}

// Decorative links follow the same graph language as the workspace. No account data is loaded here.
function AccessIllustration() {
  return <aside className="access-illustration" aria-hidden="true">
    <svg viewBox="0 0 620 344" fill="none">
      <g stroke="var(--ns-graph-edge)" strokeWidth="1.5">
        <path d="M-20 155 79 66 201 88 305 26 441 70 531 142 657 92 M-20 155 139 176 201 88 314 166 441 70 421 228 531 142 557 270 660 226 M79 66 139 176 314 166 421 228 347 310 226 252 139 176 56 291 -25 270 M56 291 226 252 201 88 M226 252 314 166 305 26 M314 166 531 142 M421 228 557 270 433 343 347 310 M560 22 531 142 M560 22 441 70 M56 291 79 66 M139 176 159 327" />
      </g>
      <g fill="var(--ns-icon)">
        {[[79,66,5],[305,26,4],[531,142,6],[557,270,5],[56,291,4],[226,252,6],
          [347,310,4],[560,22,3],[159,327,3]].map(([cx,cy,r]) =>
          <circle key={cx} cx={cx} cy={cy} r={r} />)}
      </g>
      <g fill="var(--ns-chrome-alt)" stroke="var(--ns-text)" strokeWidth="1.5">
        <circle cx="201" cy="88" r="9" /><circle cx="139" cy="176" r="8" />
        <circle cx="441" cy="70" r="7" /><circle cx="421" cy="228" r="10" />
      </g>
      <circle cx="314" cy="166" r="34" fill="var(--ns-accent-tint)" />
      <circle cx="314" cy="166" r="16" fill="var(--ns-accent)" />
    </svg>
    <p>Your codebase. <br /><span>In a Nutshell.</span></p>
  </aside>;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<Search> }) {
  const mode = entryMode();
  if (process.env.NUTSHELL_WEB_TARGET !== "live" && mode === "local-alpha") {
    const { LocalPersonas } = await import("./personas");
    return <>
      <SiteHeader />
      <main className="content-shell login-content" id="content" tabIndex={-1}>
        <BrandArtwork className="login-artwork" />
        <h1>Sign in</h1>
        <p className="lede">Choose a local fixture identity to open its repositories.</p>
        <LocalPersonas />
      </main>
    </>;
  }
  const account = mode === "live" ? accountEntry() : null;
  const query = await searchParams;
  return <div className="access-layout">
    <a className="access-brand" href="/" aria-label="Nutshell home">
      <BrandArtwork className="access-artwork" />Nutshell
    </a>
    <AccessIllustration />
    <main id="content" className="access-content" tabIndex={-1}>
      {account && (account.email || account.github || account.google)
        ? <EmailSignIn {...account} {...accessState(query, account)} />
        : <div className="access-form">
            <h1>Sign in</h1>
            <p role="alert">Sign-in is unavailable. Try again later.</p>
          </div>}
    </main>
  </div>;
}
