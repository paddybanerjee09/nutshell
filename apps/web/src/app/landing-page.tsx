import { ArrowRight, ArrowUp, BookOpen, GitCommitHorizontal, Network, Workflow } from "lucide-react";
import { BrandArtwork } from "./brand";
import { ProductGuide } from "./product-guide";

const features = [
  {
    id: "vault", title: "Vault", icon: BookOpen,
    detail: "Read the decisions behind a feature in the Markdown files your team keeps alongside the code.",
  },
  {
    id: "memory-graph", title: "Memory Graph", icon: Network,
    detail: "Follow links between notes to find earlier discussions and see which decisions depend on each other.",
  },
  {
    id: "product-map", title: "Product Map", icon: Workflow,
    detail: "Start with a screen or feature and find the files, routes and notes your team has linked to it.",
  },
  {
    id: "changes", title: "Changes", icon: GitCommitHorizontal,
    detail: "Compare before and after screenshots and trace each recorded change to its GitHub revision.",
  },
] as const;

// Four links into the guide. The illustration describes the product without reading a repository.
function FeatureLinks() {
  return <nav className="feature-map" aria-label="Explore features">
    <svg viewBox="0 0 600 452" fill="none" aria-hidden="true" strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <pattern id="dot-field" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="8" cy="8" r="1" fill="#d9d5ed" />
        </pattern>
        <path id="page-face" d="M285 51Q300 43 315 51L501 147Q516 155 501 163L315 259Q300 267 285 259L99 163Q84 155 99 147Z" />
        <path id="page-edge" d="M91.5 155V165Q91.5 169 99 173L285 269Q300 277 315 269L501 173Q508.5 169 508.5 165V155" />
        <g id="junction">
          <ellipse cy="3" rx="12" ry="7" fill="#35206e" />
          <ellipse rx="12" ry="7" fill="#845ff8" stroke="#38266b" strokeWidth="1.5" />
          <ellipse rx="4" ry="2.4" fill="white" />
        </g>
      </defs>
      <path fill="url(#dot-field)" d="M22 30h556v390H22z" />
      <g stroke="#aaa0d2" strokeDasharray="3 6" strokeWidth="1.5">
        <path d="M92 155v144M508 155v144M300 105v306" />
        <path d="m51 274 249 132 249-132M64 171 300 47l236 124" />
      </g>
      <g className="map-history" transform="translate(0 138)" strokeWidth="1.6">
        <use href="#page-edge" fill="#171624" stroke="#171624" />
        <use href="#page-face" fill="#333146" stroke="#191826" />
        <g stroke="#c3b1ff" strokeWidth="3">
          <path d="m143 159 157 81 157-81M235 206l57-29q9-5 18 0l26 13q9 5 18 0l50-26" />
          {[[170,173],[235,206],[299,239],[369,204],[432,172],[336,190]].map(([cx,cy]) =>
            <ellipse key={cx} cx={cx} cy={cy} rx="8" ry="4.5" fill="#363447" />)}
        </g>
      </g>
      <g className="map-notes" transform="translate(0 69)" stroke="#4831a0" strokeWidth="1.6">
        <use href="#page-edge" fill="#5032b5" />
        <use href="#page-face" fill="#8969f5" />
        <g stroke="#ede8ff" strokeWidth="4">
          <path d="m140 153 80 41m-57-42 66 34m-38-35 56 29m-25-31 54 28" />
          <path d="m276 223 36 19 113-59M260 215l-12-6 114-59m-105 47 32 17 123-63" strokeWidth="2" />
        </g>
      </g>
      <g className="map-graph">
        <g stroke="#4b4561" strokeWidth="1.6">
          <use href="#page-edge" fill="#dfdbf2" />
          <use href="#page-face" fill="#f9f8ff" />
        </g>
        <g stroke="#b2a6df" strokeWidth="1.5">
          <path d="m141 155 68 7 9-45 66-26 89 30 65 33-39 23-57 32-51 25-82-72 87-10 46 57m-124-92 78 35 77-31 26 56-103-25-12-61m-75 71 52 33 81 14" />
          <path d="M218 117 296 152 373 121M296 152 261 195 342 209 399 177" stroke="#6945d9" strokeWidth="3" />
        </g>
        {[[141,155],[284,91],[209,162],[438,154],[291,234],[342,209]].map(([cx,cy]) =>
          <ellipse key={cx} cx={cx} cy={cy} rx="6" ry="3.5" fill="white" stroke="#56516c" strokeWidth="2" />)}
        {[[218,117],[373,121],[399,177],[261,195]].map(([x,y]) => <use key={x} href="#junction" x={x} y={y} />)}
        <ellipse cx="296" cy="152" rx="46" ry="25" fill="#754ce6" fillOpacity=".12" />
        <use href="#junction" transform="translate(296 149) scale(2)" />
      </g>
      <g stroke="#645789" strokeWidth="1.4">
        <path d="M121 84v36l50 26M483 78v19l-68 33M80 292v-30l58-28M514 350v-23l-49-21" />
        {[[171,146],[415,130],[138,234],[465,306]].map(([cx,cy]) =>
          <circle key={cx} cx={cx} cy={cy} r="4" fill="#fff" />)}
      </g>
    </svg>
    {features.map(({ id, title, icon: Icon }) => (
      <a key={id} href={`#guide-${id}`}><Icon aria-hidden size={17} strokeWidth={1.5} />{title}</a>
    ))}
  </nav>;
}

export function LandingPage({ email, github, enrollment }: { email: boolean; github: boolean; enrollment?: "closed" | "invited" | "public" }) {
  const canSignUp = email && enrollment !== "closed";
  return (
    <main className="landing" id="content" tabIndex={-1}>
      <div className="landing-hero">
        <div className="marketing-intro">
          <h1><span>Your codebase.</span>{" "}<span>In a Nutshell.</span></h1>
          <p>See how your GitHub project fits together. Follow a feature from the notes behind it to the code and screenshots that show what changed.</p>
          <div className="hero-actions">
            <a className="primary-cta" href={canSignUp ? "/login?intent=signup" : "/login"}>Get started<ArrowRight aria-hidden size={18} strokeWidth={1.5} /></a>
            <a href="#workspace">How it works</a>
          </div>
        </div>
        <FeatureLinks />
      </div>
      <section className="landing-section" id="guide" aria-labelledby="guide-heading" tabIndex={-1}>
        <h2 id="guide-heading">Inside Nutshell</h2>
        <dl>
          {features.map(({ id, title, icon: Icon, detail }) => (
            <div key={id} id={`guide-${id}`} tabIndex={-1}>
              <dt><Icon aria-hidden size={18} strokeWidth={1.5} />{title}</dt>
              <dd>{detail}</dd>
            </div>
          ))}
        </dl>
      </section>
      <ProductGuide email={email} github={github} />
      <section className="landing-section" id="about" aria-labelledby="about-heading" tabIndex={-1}>
        <h2 id="about-heading">About Nutshell</h2>
        <div>
          <p>Nutshell gives developers, designers and project leads a shared record of how their software works. Your team and its coding agents keep that record in Git, where you can review updates alongside the code.</p>
          <p>When you inherit a feature, start with its name. Read the decisions your teammates made, compare earlier versions and ask a question in the same workspace.</p>
          {email && !github && <p>This installation supports email accounts. GitHub connections are currently off.</p>}
          {canSignUp && <a href="/login?intent=signup">Sign up with email<ArrowRight aria-hidden size={16} strokeWidth={1.5} /></a>}
        </div>
      </section>
      <footer className="landing-footer">
        <a className="wordmark" href="/"><BrandArtwork />Nutshell</a>
        <a href="#content">Back to top<ArrowUp aria-hidden size={16} strokeWidth={1.5} /></a>
      </footer>
    </main>
  );
}
