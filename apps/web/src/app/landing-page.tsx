import { ArrowRight, BookOpen, GitCommitHorizontal, Network, Workflow } from "lucide-react";
import { ProductGuide } from "./product-guide";

const features = [
  {
    id: "vault", title: "Vault", icon: BookOpen, x: 85, y: 109,
    detail: "Read the Markdown notes in your repository. Follow a link to a related decision or use backlinks to find the notes that refer to it.",
  },
  {
    id: "memory-graph", title: "Memory Graph", icon: Network, x: 166, y: 279,
    detail: "See how notes link to one another. Pick a node to open the original note and read the reasoning behind a change.",
  },
  {
    id: "product-map", title: "Product Map", icon: Workflow, x: 270, y: 157,
    detail: "Explore the features your team has documented and the relationships between them. Select a feature to see its details.",
  },
  {
    id: "changes", title: "Changes", icon: GitCommitHorizontal, x: 433, y: 244,
    detail: "Find the changes recorded for a feature and check which GitHub revision Nutshell has indexed.",
  },
] as const;

// An in-page index of public topics. No repository, session or graph service is involved.
function FeatureLinks() {
  return (
    <nav className="feature-map" aria-label="Explore features">
      <svg viewBox="0 0 520 380" fill="none" aria-hidden="true">
        <path d="M85 109 166 279 270 157 85 109 161 34 270 157 384 58 433 244 270 157 333 319 433 244
          M85 109 24 185 166 279 59 308 24 185 M270 157 243 48 161 34 M243 48 384 58 487 119 433 244 498 301
          M166 279 333 319 277 359 M384 58 348 132 270 157 M348 132 433 244 M85 109 35 60 M166 279 112 354" />
        {[[161,34,4],[384,58,6],[24,185,4],[333,319,5],[59,308,3],[243,48,3],[487,119,4],
          [498,301,3],[277,359,3],[348,132,4],[35,60,3],[112,354,3]].map(([cx, cy, r]) =>
          <circle key={cx} cx={cx} cy={cy} r={r} />)}
      </svg>
      {features.map(({ id, title, icon: Icon, x, y }) => (
        <a key={id} href={`#guide-${id}`} style={{ left: `${x / 520 * 100}%`, top: `${y / 380 * 100}%` }}>
          <Icon aria-hidden="true" size={18} strokeWidth={1.5} />
          <span>{title}</span>
        </a>
      ))}
    </nav>
  );
}

export function LandingPage({ email, github }: { email: boolean; github: boolean }) {
  return (
    <main className="landing" id="content" tabIndex={-1}>
      <div className="landing-hero">
        <div className="marketing-intro">
          <h1><span>Your codebase.</span>{" "}<span>In a Nutshell.</span></h1>
          <p>Read the notes behind your GitHub project, see how features fit together and find out why they changed.</p>
          <a className="primary-cta" href={email ? "/login?intent=signup" : "/login"}>Get started<ArrowRight aria-hidden="true" size={16} strokeWidth={1.5} /></a>
        </div>
        <FeatureLinks />
      </div>
      <section className="landing-section" id="guide" aria-labelledby="guide-heading" tabIndex={-1}>
        <h2 id="guide-heading">Inside Nutshell</h2>
        <dl>
          {features.map(({ id, title, icon: Icon, detail }) => (
            <div key={id} id={`guide-${id}`} tabIndex={-1}>
              <dt><Icon aria-hidden="true" size={18} strokeWidth={1.5} />{title}</dt>
              <dd>{detail}</dd>
            </div>
          ))}
        </dl>
      </section>
      <ProductGuide email={email} github={github} />
      <section className="landing-section" id="about" aria-labelledby="about-heading" tabIndex={-1}>
        <h2 id="about-heading">About Nutshell</h2>
        <div>
          <p>Nutshell is for teams building software together, including people who work with AI coding agents. It gives developers, designers and project leads a shared place to understand the decisions behind the code.</p>
          <p>When you inherit a feature, you can start with its name, read the notes your teammates left and follow the changes they recorded in GitHub.</p>
          {email && !github && <p>This installation supports email accounts. GitHub connections are currently off.</p>}
          {email && <a href="/login?intent=signup">Sign up with email<ArrowRight aria-hidden="true" size={16} strokeWidth={1.5} /></a>}
        </div>
      </section>
    </main>
  );
}
