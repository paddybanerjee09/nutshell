import { GitPullRequest, LockKeyhole, PanelsTopLeft, Terminal } from "lucide-react";

const topics = [
  { id: "workspace", title: "The workspace", icon: PanelsTopLeft },
  { id: "agent-workflow", title: "Agent workflow", icon: GitPullRequest },
  { id: "cli", title: "CLI commands", icon: Terminal },
  { id: "access", title: "Access & files", icon: LockKeyhole },
];

export function ProductGuide({ email, github }: { email: boolean; github: boolean }) {
  return (
    <section className="landing-section product-guide" id="agents-and-cli" aria-labelledby="workflow-heading" tabIndex={-1}>
      <div className="guide-index">
        <h2 id="workflow-heading">How Nutshell works</h2>
        <nav aria-label="Product guide">
          {topics.map(({ id, title, icon: Icon }) => (
            <a key={id} href={`#${id}`}><Icon size={16} strokeWidth={1.5} aria-hidden="true" />{title}</a>
          ))}
        </nav>
      </div>
      <div className="guide-body">
        <div id="workspace" tabIndex={-1}>
          <h3>Trace a change from code to screen</h3>
          <p>Imagine your team changed a calendar from a list to a weekly grid. To find out why, open Calendar in the Product Map.
            Follow its links to the code and the decision in the Vault, then open the visual timeline
            to compare the two layouts and see which revision introduced the change.</p>
          <p>To set up a workspace, a repository administrator connects GitHub and reviews the setup pull request
            if the project needs one. Nutshell reads the default branch and builds the map from the
            features, notes and relationships your team records there.</p>
          <p>A Manager can assign the redesign and set a deadline. Discuss it in Messages and
            follow task updates in your inbox. Tasks, team notes and conversations stay in the
            workspace. The Vault’s Markdown notes travel with the code in Git.</p>
        </div>
        <div id="agent-workflow" tabIndex={-1}>
          <h3>How your coding agent keeps the map current</h3>
          <p>Open <strong>Map this repository with your coding agent</strong> and choose <strong>Copy mapping request</strong>.
            Give it to your agent in an authorized coding session. Your team decides when the agent runs.</p>
          <ol>
            <li><strong>Find the right notes.</strong> The agent follows <code>AGENTS.md</code>, reads
              the vault index and checks the current task. It uses the index to find the design decisions
              and constraints that apply to this change.</li>
            <li><strong>Map the feature.</strong> The agent checks the source and links the calendar screen
              to its files, route and decision notes. It flags gaps for review.</li>
            <li><strong>Record the original view.</strong> Before editing, the agent checks for a matching
              screenshot in History. If one is missing, review and index the original in a separate change first.</li>
            <li><strong>Capture the update.</strong> After testing and committing the new grid, the agent
              repeats the same route, state, viewport and environment with controlled data. It masks private
              fields and uploads the image with a credential scoped to that repository.</li>
            <li><strong>Review the difference.</strong> The agent records the reason for the change, updates
              the notes and their index, then commits the map and image reference with those edits in the
              same pull request. For a change with no visible effect, it explains why. After merge,
              Nutshell indexes the revision and adds the accepted change to History.</li>
          </ol>
          <p>If mapped files change without a record, the Product Map can flag <strong>Source needs review</strong>.
            Earlier captures remain in History.</p>
        </div>
        <div id="cli" tabIndex={-1}>
          <h3>Use the Nutshell CLI</h3>
          <p>The command-line interface lets you and your agent work from the same checkout.
            These examples assume the private CLI is installed as <code>nutshell</code> and the
            repository setup has merged. Run them from the project root. If the project is new,
            run <code>nutshell init</code> to preview the proposed setup without writing files.</p>
          <h4>Find the relevant notes and possible screens</h4>
          <pre><code>{`nutshell --version
nutshell context --query "weekly calendar" --budget 4000 --json
nutshell map --json`}</code></pre>
          <p>Context ranks notes for the task. Map suggests features to investigate. Check the suggestions
            against the source before adding them.</p>
          <h4>Inspect the commands for recording a change</h4>
          <pre><code>{`nutshell entity add --help
nutshell evidence --help
nutshell change add --help`}</code></pre>
          <p>Use the flags in these help pages to link a feature, capture a local web page or import a
            sanitized image, and describe the change. Keep credentials out of commands, prompts and Git.</p>
          <details>
            <summary>See a calendar capture, upload and retry</summary>
            <p>This example checks the capture settings without taking or sending a screenshot.
              Replace the project name, GitHub repository ID, screen and local address with your own.</p>
            <pre><code>nutshell evidence capture --ref week2 --repo-id 8123 --repo review-org/review-project --entity calendar --route /calendar --state Week --viewport 960x540 --environment controlled --target http://127.0.0.1:4173 --ready main --mask "[data-private]" --exclude /login --preview</code></pre>
            <p>For the actual capture, start your local app, check the masks and remove <code>--preview</code>.
              The CLI uses Playwright Firefox. Give each capture a new name.</p>
            <p>Set the server address and repository credential privately in the agent’s environment.
              After you approve the image, the first command below uploads it.</p>
            <pre><code>{`nutshell evidence upload --ref week2
nutshell evidence status --ref week2`}</code></pre>
            <p>If the upload failed, run <code>nutshell evidence retry --ref week2</code>.
              Reference the successful upload with <code>--evidence week2</code> when adding the change.
              It stays pending until merge and indexing.</p>
          </details>
          <h4>Check the branch before review</h4>
          <pre><code>{`nutshell impact --base origin/main --head HEAD
nutshell validate --base origin/main --head HEAD`}</code></pre>
          <p>Replace <code>origin/main</code> with the actual base of your pull request.
            Impact lists affected files, features and notes. Validate checks the committed changes
            against the repository’s rules.</p>
        </div>
        <div id="access" tabIndex={-1}>
          <h3>Who can see and download the work?</h3>
          <p>Everyone in a connected workspace needs current GitHub read access and a Nutshell role.
            A Manager can assign tasks without GitHub write access. Direct messages stay between
            participants, even when someone else owns the workspace.</p>
          <p>In <strong>Your contributions</strong>, download tasks or notes you created, including shared edits.
            In <strong>Messages</strong>, download your own visible posts from the open conversation.
            {email && " In Account settings, you can also download your profile and session summaries."}
            {" "}Keep the JSON files private. Removing access cannot recall copies already saved.</p>
          {!github && <p>GitHub connections are off on this installation. The repository workflow requires a connected workspace.</p>}
        </div>
      </div>
    </section>
  );
}
