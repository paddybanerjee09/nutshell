# Nutshell

**Your codebase. In a Nutshell.**

A web app for individuals or teams to visualize, understand, and collaborate on AI-assisted GitHub projects.

Start with a new account in [private local review](nutshell-vault/runs/PRIVATE_RELEASE.md). The separate alpha harness is for automated tests and design review.

For a private server rehearsal, see the [hosted deployment runbook](nutshell-vault/runs/HOSTED_RELEASE.md). Enrollment starts closed. Public launch is a separate operator action.

| Capability | Verification |
| --- | --- |
| [Personal data downloads](nutshell-vault/runs/PRIVATE_RELEASE.md#download-your-data) | Account details, tasks and notes you created, and your own visible messages in a selected conversation. Local account and workspace checks use isolated data |
| Better Auth signup and sign-in | Email and password with verification and reset links. Google and GitHub require separate configuration. Live consent and delivery remain unverified |
| Identity linking, repository discovery, membership and setup | Private App registration available. Controlled tests passed. Live consent and installation unverified |
| Product Map and visual history | Installed CLI, private PR comparison and delayed synchronization verified with an isolated checkout, real worker and controlled GitHub responses |
| Tasks and team notes | Connected service and editor checks with local PostgreSQL and controlled GitHub roles |
| Markdown proposals | Private connected drafts and reviewed pull requests with controlled GitHub responses. Live writes remain unverified |
| Task notifications | Repository inbox, local capture or explicit SMTP delivery. TLS tested with private servers |
| Repository conversations | Shared and private messaging on PostgreSQL with controlled GitHub identities |
| Live provider acceptance | No authorized product repository or outbound mail target. Source-development PRs are tracked separately |

## Real accounts and local testing

With the account app running, open [Agents & CLI](https://127.0.0.1:3443/#agents-and-cli) for a calendar example, the [CLI commands](https://127.0.0.1:3443/#cli) and [personal download scopes](https://127.0.0.1:3443/#access). No sign-in is required to read this guide. See [private CLI installation](nutshell-vault/runs/PRIVATE_RELEASE.md#try-the-full-workflow-with-isolated-data) for the local package.

Use [private provider setup](nutshell-vault/runs/PRIVATE_RELEASE.md#connect-github-and-external-email) to configure Google sign-in, a private GitHub App and real SMTP delivery together on this computer. The default launcher below keeps mail local.

The ordinary web build excludes the synthetic preview, persona chooser and simulated merge buttons. For a new local email account, use Node 24.18+, pnpm 11.25.0, PostgreSQL 18 tools and OpenSSL. See [private account setup](nutshell-vault/workflows/LOCAL_SETUP.md#private-account-review) for prerequisites and recovery.

```powershell
pnpm install --frozen-lockfile
pnpm review
```

Open [Nutshell](https://127.0.0.1:3443) and choose **Get started**. Enter a name, test email and a password of 12–128 characters. Choose **Create account**. In a separate browser profile, open the [local viewer](https://127.0.0.1:3444) and enter the key from `.local/account-review/viewer-key.txt`. If a browser warns, stop and check certificate trust first. Copy the verification link to the app profile, lock the viewer and sign in with your password. Use **Forgot password?** to request a reset link. Keep the key and links private. No external mail is sent. Check services with `pnpm review:health` and stop with `pnpm review:stop` in another terminal.

Accounts persist in an isolated PostgreSQL cluster with no sample data. The first step after password or Google sign-in is to [connect or confirm GitHub](nutshell-vault/workflows/LOCAL_SETUP.md#linked-account-review). Without GitHub you can still use **Account settings** to edit your profile, manage sign-in methods or sign out another browser. The first connecting repository administrator becomes Owner. Other users need an invitation and current GitHub read access. Run `node scripts/review.ts verify-linked` with the review service stopped to exercise the two-account flow locally with controlled GitHub responses. The [separate runtime](nutshell-vault/workflows/LOCAL_SETUP.md#configure-the-product-runtime-separately) defaults to GitHub only. Genuine provider testing remains pending.

### Disconnect or reconnect

The Owner can choose **Disconnect repository** from the repository overview. This ends workspace access for everyone, withdraws pending invitations and revokes upload credentials. It leaves GitHub files and installation settings alone. Prior private records remain in local storage and backups. They cannot be read from the replacement workspace.

To reconnect, sign in as the same Owner, restore GitHub App access if necessary, refresh the repository list and choose **Reconnect repository**. Nutshell verifies current GitHub administrator rights and the original repository and owner IDs. A transfer to another account requires separate review. Reconnection starts a fresh workspace. Index the current GitHub revision, invite teammates again and issue new agent credentials.

### Work with teammates

Open **Notifications** from a connected repository to follow tasks, mark updates read and adjust email or reminder preferences. [Task alerts](nutshell-vault/features/tasks-notes/CONTEXT.md) use the time zone in **Account settings**. The local viewer shows recent email in HTML and text. Anyone with the viewer key can read captured messages and reset local passwords.

Open **Team tasks** in the indexed workspace. Choose **New task** to enter an assignee, calendar deadline and related product records. Owners and Managers can delegate work. Members can claim their own unassigned tasks. Select **Copy task brief** for the current version, indexed revision and a direct task link. In **Team notes**, write a shared note or checklist. Tasks and notes stay in the workspace database. They never overwrite the source vault's current task.

Open **Messages** from a repository to read the shared board. Choose **New direct message** for a private chat or **New group** for an invitation-only conversation. A new group member sees messages sent after they join. Use **Mark as read** to save your place. If a send loses its connection, **Retry send** checks the original request before posting. See [conversation privacy and limits](nutshell-vault/features/messaging/CONTEXT.md).

### Review a Markdown change

A workspace contributor with GitHub write access can select an editable vault note and choose **Edit draft**, or choose **New Markdown note**. **Save draft** keeps the text private to your account in this connection. If the source moves, compare the latest indexed file with your text before rebasing. A deleted note or new file at the same path requires separate reconciliation.

Choose **Review changes** to compare all proposed files. Creating a note includes a new catalog entry. Only a confirmed **Open pull request** or **Update pull request** sends files to a GitHub branch, where everyone with repository access can read them. Review and merge on GitHub. Refresh the PR status and sync the repository to see the indexed result. Use team notes for shared writing without GitHub write permission.

### Agent-maintained visual history

On a configured repository, expand **Map this repository with your coding agent**. Copy the request into an authorized coding session in that checkout. The agent can run `nutshell map --json` to survey tracked paths and declared entities, verify matches against source and preview new mappings with `nutshell entity add`. Filename hints are tentative. The survey reads local HEAD and never starts a runner or publishes a change. Review any gaps before using the first recorded visual state as a baseline.

Run `node scripts/pack-cli.ts` for a local archive and follow [private verification](nutshell-vault/workflows/LOCAL_SETUP.md#verify-private-visual-history) to install it in a separate directory. The [agent command examples](nutshell-vault/features/product-history/CONTEXT.md) cover capture, import, upload, retry and change records. The CLI runs inside an authorized coding session. An Owner can issue and revoke upload credentials. Review proposed instructions in setup before opening a pull request.

Open **Product Map**, select a screen and choose **View visual timeline** to compare indexed captures. Images stay private in PostgreSQL. Git carries the metadata. An upload alone does not place an image in accepted history.

### Run the isolated alpha for tests or design review

Use Node 24.18.0 and pnpm 11.25.0 from the workspace root. For this Windows checkout, the provisioned PostgreSQL instance listens on port `55432`.

```powershell
$NutshellPostgres = (Resolve-Path ./.local/postgres-18.7).Path
& "$NutshellPostgres/pgsql/bin/pg_isready.exe" -h 127.0.0.1 -p 55432 -t 3
if ($LASTEXITCODE -ne 0) {
  & "$NutshellPostgres/pgsql/bin/pg_ctl.exe" -D "$NutshellPostgres/data" -l "$NutshellPostgres/postgres.log" -w start
}
pnpm.cmd install --frozen-lockfile
pnpm.cmd alpha:setup
pnpm.cmd alpha:dev
```

For a fresh machine or a different PostgreSQL installation, use the database and environment steps in the [local setup guide](nutshell-vault/workflows/LOCAL_SETUP.md#start-the-local-runtime).

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Sign in as Coordinator and open Field Notes to create a setup proposal and simulate its merge. Once the repository is indexed, select **Open workspace** to browse the snapshot. A Markdown note’s pane actions offer **Read**, **Live preview**, and **Source**. Use **Edit draft** and **Save draft** to save private Markdown for your account. **Propose change** prepares a checked simulated proposal. **Simulate change merge** publishes it through the worker, and the workspace confirms the indexed revision. Open **Memory Graph**, **Product Map**, **Team tasks**, or **Team notes** from the workspace ribbon or command palette. Team tasks include a copyable brief with the indexed source revision. Team notes use a separate structured editor and save to the repository's collaboration database.

Repository writers can upload a PNG, JPEG, or WebP from **Screenshot evidence** in the **Details** dock. Copy the returned ID into the evidence entry of the Git change record. The dock shows each screenshot's provenance and labels unavailable evidence.

Choose **New Markdown note** in Explorer or the command palette to create a private draft. Resume it under **Private Markdown drafts**. After a checked **Simulate change merge**, the worker publishes the file and its catalog row at the indexed revision.

As Owner, open **Compare a pull request** in **Agent credentials** on the repository page. Compare the exact proposed revision with your indexed default branch and reopen the comparison after new commits. The [private review guide](nutshell-vault/runs/PRIVATE_RELEASE.md#review-a-repository-after-authorization) covers limits, delayed sync and gaps.

Open **History** to browse accepted product changes by entity or kind. Follow corrections, reversals, and links to the notes as they appeared at the indexed source revision.

The entry page includes a synthetic editor and graph demo. **Open full demo** gives you an uncropped view before sign-in.

Run `pnpm alpha:verify` on the dedicated test database. `pnpm alpha:verify --webpack` runs the complete verifier with Next.js's Webpack build. Use this option if Windows runs out of native memory in Turbopack. Run `pnpm alpha:reset` to restore its generated fixture scenario once verification has stopped. `pnpm alpha:stop` stops the interactive web and worker. The [setup guide](nutshell-vault/workflows/LOCAL_SETUP.md) includes Playwright installation and local operations.

The [acceptance ledger](nutshell-vault/runs/ACCEPTANCE.md) records local, simulated-provider, live-provider, and source PR evidence. The configured live GitHub mode supports verified setup, indexed browsing, reconciliation, signed revocation, and exact-head Checks. Shared tasks and team notes use workspace roles. Connected Markdown editing and PRs have been tested with controlled GitHub responses. The isolated alpha has its own simulated proposal flow. Actual OAuth consent, installation, and disposable GitHub repository operations require the resources and authorization described in the [GitHub setup guide](nutshell-vault/workflows/LOCAL_SETUP.md#configure-the-product-runtime-separately).

## Start the first megarun

```text
Implement Nutshell locally from this starter workspace.

Read AGENTS.md, then nutshell-vault/_INDEX.md first and
nutshell-vault/CURRENT_TASK.md next. Read SPEC.md once to plan this run.
Follow nutshell-vault/design/UI_GUIDE.md exactly for UI work and preserve
assets/brand/nutshell-logo.png.

Inspect existing work and complete the local and source-PR preflight.
Use the selected, authorized GitHub source repository for feature branches
and real PRs. Respect its existing checks and merge authorization.

Use one lead agent and one active feature task at a time. Delegates may
work in parallel within that feature and report progress to the lead.
Read only relevant notes selected through _INDEX. The lead overwrites
CURRENT_TASK with concise current state; commit code and affected memory
in small coherent slices and open the feature PR early.

After the exact feature PR is confirmed merged, follow the guarded cleanup
workflow to clear CURRENT_TASK. Finish canonical cleanup before starting
the next feature. Do not substitute simulated PRs for source-development PRs.

Continue through implementation, verification, repairs, and documentation
without milestone approval pauses. Make routine reversible decisions,
preserve unrelated work, and complete independent authorized work before
reporting an unavoidable blocker.

Run the app, database, worker, and tests locally. Report local application,
simulated-provider, live-provider, and source-PR evidence separately.
Finish with exact startup commands and an honest acceptance ledger.
```

## Revised memory system

| Path | Purpose |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Required reading order, lead ownership, small commits, feature PRs, note upkeep |
| [SPEC.md](SPEC.md) | Complete first-megarun requirements and acceptance gates |
| [nutshell-vault/_INDEX.md](nutshell-vault/_INDEX.md) | One lightweight catalog of every active managed Markdown file, with descriptions and tags |
| [nutshell-vault/CURRENT_TASK.md](nutshell-vault/CURRENT_TASK.md) | One current feature brief, initially idle, overwritten by the lead and cleared after verified merge/cleanup |
| `nutshell-vault/features/` | Concise current context organized by subsystem |
| `nutshell-vault/decisions/` | Short dated finalized choices; read only when relevant |
| `nutshell-vault/archive/` | Superseded notes and former routing files; excluded from default reads |
| [NOTE.md](nutshell-vault/templates/NOTE.md) | Context, Decision, Consequences, Affected files |
| [GIT_WORKFLOW.md](nutshell-vault/workflows/GIT_WORKFLOW.md) | PR lifecycle and safe post-merge task cleanup |
| [UI_GUIDE.md](nutshell-vault/design/UI_GUIDE.md) | Exact fifteen design requirements |
| [ACCEPTANCE.md](nutshell-vault/runs/ACCEPTANCE.md) | Observed local, simulated-provider, live-provider, and source PR evidence |

The index is the only active router; old nested indexes and the former run checkpoint have been archived. Notes target fewer than 200 lines. Replacing a decision requires marking the previous note superseded, archiving it, and updating the active index and references together.

## Validate the vault locally

Use Node 24.18.0 and pnpm 11.25.0 from the repository root.

```powershell
pnpm install --frozen-lockfile
pnpm nutshell --help
pnpm nutshell validate --working-tree
pnpm lint
pnpm typecheck
pnpm test
```

Compare exact Git revisions with `pnpm nutshell validate --base <ref> --head <ref>`. A configured repository uses the selected base coverage policy and checks new semantic change records. Use `pnpm nutshell impact --base <ref> --head <ref>` to see changed paths, mapped entities, and related notes. Add `--json` for structured results.

Run `pnpm nutshell init` to preview repository setup and `pnpm nutshell init --write` to apply it. For a new vault, initialization creates the control files, templates, and initial records. For an existing valid vault with indexed `AGENTS.md`, it preserves the catalog and notes, appends the managed instructions, and creates the records. If `AGENTS.md` is missing, add it and its catalog row before rerunning setup.

Run `pnpm nutshell change add --help` for the noninteractive record fields. If an older committed change references a note that has since moved to the archive, the CLI checks its original record against local Git history before writing a new record.

From another repository, invoke the same CLI entry point with that repository as the working directory.

```powershell
$NutshellCli = (Resolve-Path ./packages/cli/src/main.ts).Path
$TargetRepository = 'C:\path\to\target-repository'
Push-Location -LiteralPath $TargetRepository
try {
  node $NutshellCli init --json
} finally {
  Pop-Location
}
```

Retrieve context from the checked-out Git revision with a query and optional comma-separated repository paths.

```powershell
pnpm nutshell context --query "fixture setup" --paths "packages/server/src/fixture-onboarding.ts" --budget 8192
pnpm nutshell context --query "workspace panes" --ref main --json
pnpm nutshell context --query "memory protocol" --working-tree --json
```

The budget estimates tokens from UTF-8 bytes and includes the complete index and current task. A budget below their combined size produces an error. Use `--include-archive` when investigating historical notes. Details are in the [memory context](nutshell-vault/features/memory-vault/CONTEXT.md).

The product's local-alpha mode uses real persistence and application logic with a simulated external GitHub provider. It does not require live product GitHub App credentials. **Building Nutshell still requires the real source PR workflow above.** Simulated product merges cannot clear the development task or prove a source PR was merged. Report the two evidence classes separately.

The supplied [original logo](assets/brand/nutshell-logo.png) is unchanged and has an opaque light background. Use the [transparent PNG](assets/brand/nutshell-transparent.png) for the interface and the [PNG icon](apps/web/src/app/icon.png) for browser tabs. See [BRAND.md](nutshell-vault/design/BRAND.md).
