import { BrandArtwork } from "./brand";
import { accountEntry, entryMode } from "./entry-mode";
import { LandingPage } from "./landing-page";
import { MarketingSectionLinks } from "./marketing-navigation";
import "./marketing.css";
import "./landing.css";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const mode = entryMode();
  const account = mode === "live" ? accountEntry() : null;
  const Preview = process.env.NUTSHELL_WEB_TARGET !== "live" && mode === "local-alpha"
    ? (await import("./marketing-preview")).MarketingPreview : null;
  return (
    <>
      <header className={account ? "marketing-header landing-header" : "marketing-header"}>
        <nav className="marketing-nav" aria-label="Main navigation">
          <a className="marketing-brand" href="/" aria-label="Nutshell home">
            <BrandArtwork className="marketing-brand-artwork" />
            <span>Nutshell</span>
          </a>
          {account && <MarketingSectionLinks sections={[
            { label: "Features", href: "#guide" }, { label: "Agents & CLI", href: "#agents-and-cli" },
            { label: "About", href: "#about" },
          ]} />}
          {Preview && <MarketingSectionLinks sections={[
            { label: "Product", href: "#product" }, { label: "How it works", href: "#how-it-works" },
          ]} />}
          {mode !== "unavailable" && <a className="marketing-sign-in" href="/login">Sign in</a>}
        </nav>
      </header>
      {account ? <LandingPage {...account} /> : <main className={Preview ? "marketing-page" : "account-entry"} id="content" tabIndex={-1}>
        <div className="marketing-intro">
          <h1><span>Your codebase.</span>{" "}<span>In a Nutshell.</span></h1>
          {!Preview ? <p role="alert">Sign-in is unavailable. Check the server configuration and try again.</p> : <>
            <p>Shared project memory, connected features, and clear change history for teams building with AI.</p>
            <a className="primary-cta" href="/login">Open local alpha</a>
          </>}
        </div>
        {Preview && <>
        <section className="marketing-showcase" id="product" aria-label="Workspace preview" tabIndex={-1}>
          <Preview />
        </section>
        <section className="marketing-how" id="how-it-works" aria-labelledby="how-it-works-title" tabIndex={-1}>
          <h2 id="how-it-works-title">How it works</h2>
          <dl>
            <div><dt>Read the vault</dt><dd>Open repository Markdown, follow wikilinks, and explore connections in the Memory Graph.</dd></div>
            <div><dt>Trace changes</dt><dd>Use the Product Map and History to see what changed and find the original source revision.</dd></div>
            <div><dt>Work with your team</dt><dd>Keep tasks and team notes in the repository workspace. Propose Markdown changes for review.</dd></div>
          </dl>
        </section>
        </>}
      </main>}
    </>
  );
}
