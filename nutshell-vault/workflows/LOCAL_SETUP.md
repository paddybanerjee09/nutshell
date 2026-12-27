---
id: workflow-local-setup
date: "2026-12-26"
status: active
tags: [workflow, setup, preflight, local-alpha, pull-requests]
---

## Context

This note records the local infrastructure preflight and tracks application startup as implementation proceeds. [SPEC.md](../../SPEC.md) owns the required commands and acceptance gates.

Two GitHub relationships are distinct: the real development source repository requires authentication and feature-PR capability before feature work; Nutshell's optional live product GitHub App connects customer/test repositories. Local product fixtures do not satisfy the development PR gate.

## Decision

### Read and establish the source PR gate

After normal root AGENTS instructions, read [_INDEX.md](../_INDEX.md) first, then [CURRENT_TASK.md](../CURRENT_TASK.md). Follow the specification's first-run or bounded-task reading rule.

Before any feature implementation, verify the exact development repository/remote, GitHub authentication, configured Git author identity, and authority for its feature branches and real PRs. Establish permitted branch-push/PR-creation operations, existing required checks/reviews, and an authorized merge/cleanup route under [GIT_WORKFLOW.md](GIT_WORKFLOW.md). Do not invent identity, infer broad permission from a token, or weaken repository protections.

If source-repository access, authentication, or required PR capability is unavailable, record the blocked preflight in CURRENT_TASK. Do not begin feature implementation. Independent environment setup and diagnosis may continue; a local commit or simulated PR is not a substitute. Complete one-time account/consent or installer steps before an unattended feature run when those steps require the user.

### Check the local environment

- Open the actual local checkout in Codex; select the intended model/effort and permitted client execution mode.
- Complete Codex sign-in/project trust as needed. Inspect existing instructions, overrides, branch/worktree, and unrelated user changes.
- Verify a supported Node LTS runtime; select compatible stable dependencies and pin actual Node/pnpm/dependency versions and the lockfile.
- Provide local PostgreSQL through a native installation or available Docker setup. Verify connectivity and restart behavior; do not assume Docker or WSL exists.
- Verify dependency-download access, the Playwright browser for the host, and the required operating-system dependencies.
- Verify project writes, permitted Git operations, app ports, and scoped database/media directories.
- Keep the machine awake and session online during the run. Use PowerShell-compatible or cross-platform scripts for Windows.

Resolve allowed preflight problems. Client permissions are separate from these documents; a no-prompt setting does not supply missing capability. Do not evade a denied operation.

### Observed on the Windows development machine

- Git 2.54.0.windows.1 and Git Credential Manager 2.7.3 authenticated to the source repository. GitHub reported repository ID 1467144605, default branch `main`, and push authority. The first branch push and [draft PR #1](https://github.com/paddybanerjee09/nutshell/pull/1) succeeded. Branch protection, applicable rulesets, required status checks, and Actions workflows were absent at preflight. The owner authorized verified feature merges and expected-head, task-file-only cleanup on `main`.
- Node 24.18.0, npm 11.16.0, and pnpm 11.25.0 ran locally. The npm registry and GitHub API returned HTTP 200 when reached through approved host execution. Next.js lists Windows and Node 20.9 or later in its [system requirements](https://nextjs.org/docs/app/getting-started/installation#system-requirements).
- Playwright 1.65.1 installed Chrome Headless Shell 159.0.8154.6 under `.local/playwright-preflight/browsers`. A headless smoke test filled a form, clicked a button, and verified the DOM update. See the [Playwright browser installation guide](https://playwright.dev/docs/browsers).
- PostgreSQL 18.7 ran from the official Windows binaries in `.local/postgres-18.7` after a SHA-256 check. A SCRAM-authenticated query connected over loopback on port 55432, inserted a test row, and verified its value after restart. The probe removed its table and stopped PostgreSQL. The host execution was approved after the default sandbox could not create the Windows restricted token for `pg_ctl`. See the [PostgreSQL Windows distributions](https://www.postgresql.org/download/windows/).

Start, connect to, and stop that existing project-scoped PostgreSQL instance from the workspace in PowerShell:

```powershell
$pg = (Resolve-Path ./.local/postgres-18.7).Path
& "$pg/pgsql/bin/pg_ctl.exe" -D "$pg/data" -l "$pg/postgres.log" -w start
$env:PGPASSFILE = "$pg/pgpass.conf"
& "$pg/pgsql/bin/psql.exe" -X -w -h 127.0.0.1 -p 55432 -U nutshell_local -d postgres
& "$pg/pgsql/bin/pg_ctl.exe" -D "$pg/data" -w -m fast stop
```

These checks cover the database and browser prerequisites. Application migration, browser journeys, and worker startup have their own acceptance gates.

### Private account review

Use Node 24.18 or a later Node 24 patch, pnpm 11.25.0 and PostgreSQL 18 command-line tools (`initdb`, `pg_ctl`, `psql`, `createdb`, `pg_dump`, `pg_restore`). The launcher prefers this checkout's portable installation and otherwise uses PATH. Install OpenSSL 3 on PATH or use Git for Windows at its default location. Use a private OS account with access to the checkout. Keep the ignored `.local` directory private and out of shared drives.

1. In a clean checkout run `pnpm install --frozen-lockfile`. Stop any other Next build or alpha service in the checkout because they share the output directory.
2. Run `pnpm review` at the root. It builds the ordinary application, reuses the local TLS certificate or creates one on first launch without changing system trust, starts dedicated PostgreSQL on 127.0.0.1 port 55440, migrates `nutshell_account_review` without fixtures, starts a local mail worker and checks the served web database connection. No product credentials or root environment file are needed.
3. Visit [Nutshell](https://127.0.0.1:3443) and [local mail](https://127.0.0.1:3444) in separate browser profiles because cookies can cross ports. A clean installation generates a self-signed certificate. If a browser warns, stop and obtain a trusted loopback certificate before entering data. Keep verification enabled. Check [web health](https://127.0.0.1:3443/api/health) or run `pnpm review:health` for the [service checks](../runs/PRIVATE_RELEASE.md#operations-and-recovery). The viewer shows a locked form at its root.
4. Choose **Get started**, enter a name, test address such as `owner@example.test` and password of 12–128 characters, then choose **Create account**. Enter the contents of `.local/account-review/viewer-key.txt` in the viewer. The key opens every captured message. Never put it in a URL, command line, screenshot or message. Copy the latest verification link to your app profile and lock the viewer. The viewer keeps up to 50 account messages, one per purpose and address, plus up to 50 recent task messages for five minutes or until the worker stops.
5. Open the verification link within one hour, then sign in with your password. Use **Resend verification link** if needed. **Forgot password?** requests a single-use reset link valid for 30 minutes. Saving a password ends all sessions. Local capture cannot verify actual mailbox ownership. Without GitHub, you can manage your account but cannot enter a workspace. For optional Google OAuth settings before launch, see [Configure Google sign-in](../runs/PRIVATE_RELEASE.md#configure-google-sign-in).
6. Run `pnpm review:stop` in a second terminal. If the service crashed, confirm no review processes remain and inspect the dedicated PostgreSQL log before recovering a stale lock. Never remove a PostgreSQL PID file or start another cluster over it.

For verification, stop the interactive service, install Firefox with `pnpm exec playwright install firefox`, then run `pnpm review:verify`. This builds and runs the same services with a separate directory `.local/verify-*` and database port 55441. It uses synthetic email addresses, private browser sessions, and a separate backup restore target. No external delivery, provider request or source credential is needed. For repeat runs on an unchanged ordinary build, `node scripts/review.ts verify --built` skips only the build.

To back up local review, stop it cleanly and copy the entire `.local/account-review` directory to private encrypted storage. This includes the PostgreSQL data, password, TLS private key, viewer key and session secret. Never share it. For rollback, stop the service, preserve the current directory under a different private name, restore a complete stopped copy using the matching PostgreSQL major version and matching source revision, and rebuild with `pnpm review`. Check health and sign in again. Do not combine older schema code with a newer migrated cluster. For a clean start, preserve the stopped directory and start with the original path absent. No automatic deletion of accounts or verification clusters occurs.

### Linked account review

For the controlled journey, stop an existing review instance first. Run `node scripts/review.ts verify-linked` with the prerequisites above. It creates a separate verification cluster, temporary credentials and independent Firefox sessions. A browser route supplies the consent response. The verification web and sync worker processes load a [controlled provider](../../scripts/controlled-identity-provider.ts) for token exchange, profiles, installation discovery, repository grants and setup status. The test connects as an administrator, invites a second user, changes their role and removes them. This does not contact GitHub or send invitations externally. An unchanged real-account build also supports `node scripts/review.ts verify-linked --built`.

For both GitHub and real mail follow [private provider setup](../runs/PRIVATE_RELEASE.md#connect-github-and-external-email). The older `node scripts/review.ts --github` option connects an existing App with local capture. It requires the five `GITHUB_APP_*` settings described below in a private `.local/account-review/github.env` file. Keep credentials out of chat, logs, source control and process arguments. Use the exact callback `https://127.0.0.1:3443/api/auth/callback/github`. Neither ordinary `pnpm review` nor the verifier loads this file. No tunnel is configured.

- After password or Google sign-in, connect or confirm GitHub to continue. Choose **Link GitHub** to add the identity or **Continue with GitHub** from the login page for an existing GitHub account. Check the GitHub handle and numeric ID before accepting. Confirmation rotates the session. Closing the preview does not associate accounts. A conflicting link requires sign-in to the original account. Every new password or Google session needs fresh GitHub proof before discovery or workspace access. The linked launcher supervises the repository sync worker alongside the web and local mail services.
- GitHub-first users can add a first address in **Account settings** with fresh GitHub proof. Choose **Send verification link**, open the link in the original session and choose **Confirm email address** within five minutes. An existing address cannot be claimed. Under **Sign-in methods**, choose **Set a password** or **Link Google** with the same verified address. Use the provider's own recovery process for Google or GitHub.
- Before unlinking GitHub, verify an address, set a password or link an enabled Google account, and transfer any workspace ownership. Confirming leaves your workspaces, clears pending offers and local GitHub credentials, invalidates agent access and signs out other sessions. The App remains installed. Rejoining requires a new invitation and the original GitHub identity.

### Verify private visual history

Use Node 24 and installed workspace dependencies. Install Firefox for review and capture with `pnpm exec playwright install firefox` if missing. Use the same `PLAYWRIGHT_BROWSERS_PATH` for installation and testing. Stop any interactive review service first. Run these PowerShell commands from the Nutshell source root with your normal Git author identity configured.

```powershell
node scripts/pack-cli.ts
$install = Join-Path $PWD ('.local/cli-' + [guid]::NewGuid().ToString('N'))
$archive = (Resolve-Path -LiteralPath 'dist/nutshell-cli-0.3.0.tgz').Path
npm.cmd install --offline --ignore-scripts --no-audit --no-fund --prefix $install "file:$archive"
$env:NUTSHELL_VERIFY_CLI = Join-Path $install 'node_modules/@nutshell/cli/src/main.js'
node scripts/review.ts verify-visual
```

This creates a separate local checkout and an isolated database. The [controlled provider](../../scripts/controlled-tree.ts) serves only committed test data to the web and worker processes. The [visual journey](../../scripts/verify-visual-history.ts) checks setup preview, credential creation, upload recovery, indexing, duplicate signed local events, pending and accepted image access, a backend change, Product Map and two historical calendar states. It does not open a real PR or contact GitHub. See the [product history guide](../features/product-history/CONTEXT.md) for commands to use inside an authorized repository.

On a connected project, review **Preview proposed files** before requesting setup. If the original managed instructions are unchanged, **Preview updated instructions** offers a separate optional proposal. After indexing, expand **Map this repository with your coding agent** for a first pass. Use only controlled content and test accounts for capture. Credentials are supplied privately to the upload process. The CLI needs a trusted HTTPS origin. For a local issuer outside Node's built-in trust, use Node's system certificate support or a trusted public certificate file via `NODE_EXTRA_CA_CERTS`. Never disable verification.

### Verify team work

Use the same offline installation and environment above. Run `node scripts/review.ts verify-work` for two repositories and three isolated GitHub identities. This skips image capture. The [editor check](../../scripts/verify-connected-editor.ts) opens and updates a controlled Markdown proposal while the default source stays unchanged. The [browser check](../../scripts/verify-connected-work.ts) uses a Manager with GitHub read access to assign the Owner a calendar task. It opens the exact task, resolves concurrent edits, checks the brief and structured note, then verifies role and access changes. The [notification check](../../scripts/verify-task-notifications.ts) inspects the inbox and both email formats, opens the task link, changes the deadline, reassigns work and verifies completion recipients. The [messaging check](../../scripts/verify-messaging.ts) covers separate histories, lost send responses, offline recovery, a private group, excluded owners and live removals. The [reconnect check](../../scripts/verify-lifecycle.ts) verifies that old access ends for one repository while the other stays available. No teammate is contacted. `verify-visual` also runs this journey.

In linked review, open **Notifications** on the repository page. Select **Notification preferences** for email and local calendar reminders. The worker checks GitHub read access again before delivering to the private viewer. Verify your address in Account settings before retrying missing-address mail. If a delivery fails, check the viewer, account and GitHub access, then choose **Retry email**. Captured means local acknowledgement. No external delivery is configured.

### Workspace access

The first repository administrator with write access who explicitly connects becomes Owner. For an existing workspace without an Owner, an administrator who was already a member must connect again. An additional GitHub administrator needs an invitation like everyone else.

On **Repositories**, the recipient can find their numeric GitHub user ID after linking. The Owner opens the repository, enters that ID under **Invite a teammate**, chooses Manager, Member or Viewer and confirms. The recipient must already have a linked account with current repository read access. They have seven days to accept under **Workspace invitations**. Revocation, expiry and removal require a new invitation. There is no external delivery.

Under **Workspace access**, the Owner can change roles, remove a member or offer ownership to a member with current GitHub administrator and write access. The Owner can cancel while the offer is pending. Acceptance makes the previous Owner a Manager and cancels pending invitations. Each protected request rechecks access. Open repository and workspace tabs refresh on focus, history restoration and every minute while visible.

### Start the local runtime

Start your PostgreSQL server first. For this checkout use the portable startup command above. For another local installation, set `DATABASE_URL` and `TEST_DATABASE_URL` for `nutshell_alpha` and `nutshell_alpha_test` on loopback. Use an account that can create these dedicated databases and apply migrations, or provision both databases in advance.

```powershell
pnpm install --frozen-lockfile
pnpm alpha:setup
pnpm alpha:dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Setup uses the existing project-scoped portable database when both URLs are absent. It generates separate session and fixture webhook secrets in ignored `.env` and applies Drizzle migrations and fixture inserts. Existing fixture access and persisted sessions survive repeated setup. Run setup again when updating an older database or environment file.

To initialize the Field Notes fixture, sign in as Coordinator, open Field Notes, create a setup proposal, and select **Simulate setup merge**. The repository page shows the proposal revision and the indexed merge revision. Select **Open workspace** to browse the published documents or product records. If webhook delivery fails after a simulated merge, the retry action reuses the same delivery. The Reader can view the Field Notes workspace and the Other repository user can configure Harbor Atlas.

Use `pnpm alpha:stop` to stop the supervised web and worker. The database is started independently. See the portable stop command above if it is your project's server.

Install the browser for your platform with `pnpm exec playwright install firefox` on Windows or `pnpm exec playwright install --only-shell chromium` elsewhere. When reusing this checkout's project-local browsers, set `PLAYWRIGHT_BROWSERS_PATH` to the absolute path of `.local/playwright-preflight/browsers` before installing. Run `pnpm alpha:verify`. Verification uses `nutshell_alpha_test` and binds to [http://127.0.0.1:3001](http://127.0.0.1:3001). It checks the persisted worker, receipt recovery after restart, entry flow, repository isolation, signed fixture deliveries, authorized snapshot reads, invalid-revision handling, and browser shutdown. Browser evidence goes to `.local/verification/`.

Run `pnpm alpha:reset` to restore the generated verification scenario after verification stops. It uses the configured test database and accepts no target argument. To repeat the restart proof with an existing optimized verification build, run `pnpm exec node scripts/alpha.ts verify-worker`.

On this Windows host, Chromium's native child stayed alive after the browser connection closed, including with a synthetic page and a direct DevTools connection. Playwright Firefox exited successfully in the independent Windows probe. The verifier uses Firefox on Windows. It closes its own test pages, disconnects the Playwright client, and checks graceful native browser shutdown separately from the browser journey. See the [acceptance ledger](../runs/ACCEPTANCE.md#decision) for the application checks.

If Windows runs out of native memory during the Turbopack build, use a temporary PowerShell session and select the supported Webpack production build. The same test, TypeScript, worker, browser, and teardown steps run. [Next.js bundler options](https://nextjs.org/docs/app/api-reference/turbopack#using-webpack-instead).

```powershell
$env:NODE_OPTIONS = '--max-old-space-size=768 --max-semi-space-size=8'
pnpm.cmd alpha:verify --webpack
```

The Windows optimized build uses two Next.js page-data workers after a worker exited with code `3221226505` during an eleven-worker build. Next.js selects the configured worker limit at build time. [Next.js build source](https://github.com/vercel/next.js/blob/canary/packages/next/src/build/index.ts)

Verification runs the test files in sequence because PostgreSQL integration tests change shared fixture grants and connection epochs. On Windows, Vitest uses worker threads to avoid the observed fork shutdown timeouts.

The verification database lease checks the configured URL and the connected database name and loopback address. Setup, verification, and fixture reset use the same PostgreSQL advisory lock. The reset transaction validates the original fixture repositories and personas before clearing generated scenario state, refreshing connection epochs, and restoring seed grants. This preserves unrelated repositories, jobs, and screenshot assets.

If the PostgreSQL verification connection drops, the verifier reports the lost lease, stops its active test or fixture process, and drains its browser, web, and worker when present. PostgreSQL releases the advisory lock on disconnect, so wait for the old verifier to exit and for PostgreSQL to accept connections before retrying. Browser QA and builds ran serially on this Windows host after concurrent browser QA exhausted its paging capacity.

Web startup reports the failed phase and waits for HTTP 200 from its own loopback health route before signalling readiness. Transient unavailability permits up to three checks within the supervisor deadline. Provisioning and migration each allow 15 seconds per local connection. The PostgreSQL integration suites use explicit setup, test, and cleanup deadlines.

The pinned runtime uses Node 24.18.0, pnpm 11.25.0, PostgreSQL 18.7, Next.js 16.4.6, Better Auth 1.7.28, Drizzle 0.45.4, and pg-boss 12.40.0.

The workspace graphs use React Flow 13.0.3 with d3-force 3.0.1. The lockfile pins the graph and editor dependencies used by the app. [React Flow layout guide](https://reactflow.dev/learn/layouting/layouting) and [d3-force reference](https://d3js.org/d3-force).

### Operate and recover local state

For a fixture sync failure, inspect the current revision and `fixture_delivery` for the affected repository, connection epoch, receipt status, attempts, and failure code. Restart the worker to resume queued work. A previously accepted receipt keeps its identity on redelivery. Correct invalid source in a new simulated proposal and merge that proposal to produce a new signed revision. Use `alpha:reset` only for the generated verification scenario.

Retain private media in `.local/media/alpha` together with the corresponding `screenshot_asset` metadata. Keep referenced assets and the accepted history that supplies their source context. Retain the normal application database, private media directory, and `.env` in private backups. Database sessions, drafts, collaboration, published provenance, and original media have local state that Git alone cannot supply. Treat the test database and `.local/media/verify` as disposable verification data.

Stop the interactive web and worker before taking a matched database and media backup. Use PostgreSQL `pg_dump -Fc` and restore into a newly created empty database with `pg_restore --exit-on-error --single-transaction --no-owner --no-privileges`. Check tables, repository scope, and expected retained records in the restored copy before using it. Match the restore with the saved private media and environment secret. The acceptance run tested the database portion against the synthetic verification database and removed the disposable restore afterward.

### Configure the product runtime separately

The [private review decision](../decisions/2026-12-26-private-provider-owners.md) defines loopback registration, manual sync and external mail isolation. The separate runtime below defaults to GitHub only and cannot use either dedicated review database. Keep the application undeployed and do not expose a public webhook URL.

The ordinary web build targets real accounts. The explicit alpha harness supplies both `NUTSHELL_MODE=local-alpha` and `NUTSHELL_DEPLOYMENT=local` for a fixture build. Do not mix these outputs. Rebuild after switching modes, including after `alpha:verify`. The web build inlines only its target, never an App credential. Configuration errors or a mismatched target deny access. A production build alone cannot validate actual GitHub consent. [.env.example](../../.env.example) records local mode, deployment, origin, dedicated database URLs, session secrets, and the GitHub App credential names.

Local-alpha product operation requires real PostgreSQL, sessions, authorization, and durable jobs, but no product GitHub App or cloud storage account. The development source PR gate remains mandatory. Optimized local builds may use synthetic providers; hosted mode rejects them, and missing live configuration fails closed.

For separately authorized live product acceptance, supply the registered development GitHub App, exact disposable repositories/operations, completed consents, backend credentials, and configured reachable callback/webhook endpoints. Follow [GITHUB_CONTRACT.md](../architecture/GITHUB_CONTRACT.md). Without these, implement the adapter and controlled contract tests; leave live acceptance not run.

Configured GitHub sign-in requires `NUTSHELL_MODE=live`, explicit `NUTSHELL_DEPLOYMENT`, an HTTPS `NUTSHELL_ORIGIN`, a separate `DATABASE_URL`, and `BETTER_AUTH_SECRET`. Set `GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, and `GITHUB_APP_WEBHOOK_SECRET` in the server environment. The GitHub App callback is the configured origin plus `/api/auth/callback/github`. Enable expiring user access tokens and use the permission list in the contract.

Only `NUTSHELL_DEPLOYMENT=hosted` with GitHub configured accepts `NUTSHELL_HOSTED_MAIL=1`. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_FROM`. Hosted enrollment defaults to closed with a numeric GitHub owner exception. In invited mode, `SMTP_RECIPIENTS` lists 1–50 eligible addresses. In public mode, verified recipients can exceed 50 within the delivery budget. See [account access](../features/auth-permissions/CONTEXT.md). Private SMTP review retains the 1–50 address restriction. [Google](../runs/PRIVATE_RELEASE.md#configure-google-sign-in) requires mail. Leave the hosted flag unset for loopback review.

With the live environment loaded, run `node scripts/live-migrate.ts` to migrate the separately provisioned database without seeding local identities. Build with `pnpm --filter @nutshell/web build`. For a loopback origin behind configured HTTPS termination, run `pnpm --filter @nutshell/web exec next start --hostname 127.0.0.1 --port 3000` and forward the configured Host. In a separate terminal with the same environment, run `node apps/worker/src/main.ts`. `alpha:setup` and `alpha:dev` use local-alpha configuration.

After GitHub sign-in, choose **Find GitHub repositories**. The **Install Nutshell on GitHub** action opens the verified App's installation page. The App's optional setup URL can return to the configured origin plus `/app`. Refresh discovery after installation, select the private repository, and choose **Connect repository**. See [Workspace access](#workspace-access) for membership rules. The Owner with current GitHub administrator and write access can select **Create setup pull request** to propose changes against the displayed source revision. Review and merge it in GitHub under the repository's rules. The overview shows the checked proposal or the source revision containing Nutshell files.

For a separately authorized webhook receiver, the GitHub App webhook URL is the configured origin plus `/api/github/webhook`. Match `GITHUB_APP_WEBHOOK_SECRET` and subscribe to `push`. This ingress accepts bodies up to 1 MiB. GitHub cannot deliver directly to the private loopback review service. For an existing revision, missed delivery or exhausted retries, the Owner with current GitHub administrator and write access can select **Index current revision** and then **Check indexing status**. A queued request names the exact provider revision. After successful publication the overview shows **Open workspace** for indexed notes and graphs. An invalid head retains the previous valid revision for current authorized users.

Inspect `github_push_delivery` for terminal `failed` jobs and their source, and `github_index_state` for validation errors and retained revisions. Restarting the worker resumes queued work. Redelivery of the same accepted GitHub ID is idempotent. A subsequent signed push or a fresh administrator request can schedule work again. The connected [editor](../features/workspace-editor/CONTEXT.md) has controlled draft and PR coverage. Real provider writes remain unverified.

Subscribe to `repository` with `push`. GitHub sends installation, repository selection, and app authorization lifecycle deliveries to GitHub Apps automatically. Inspect `github_revocation_delivery` by delivery ID after a negative lifecycle event. If a write fails or times out, redeliver the exact event from GitHub after the database recovers. For changes without removed repository IDs, current GitHub access checks still govern reads and indexing. Re-enabling a disabled association and migrating private workspace data after transfer require a separate verified operation. [GitHub webhook event reference](https://docs.github.com/en/webhooks/webhook-events-and-payloads).

Subscribe to `pull_request` for the worker to publish the **Nutshell validation** Check. Open, reopen, synchronize, or mark ready an open same-repository pull request targeting the canonical default branch. Inspect `github_pull_check_delivery` by delivery ID for its exact comparison, Check identity, result, or retry exhaustion. A later base or head change requires a fresh comparison. GitHub rules independently determine merge requirements and bypass authority. [GitHub pull request events](https://docs.github.com/en/webhooks/webhook-events-and-payloads#pull_request).

## Consequences

On resume, read the router and reconcile CURRENT_TASK with Git and service state. Feature work requires real source PR preflight. Live product credentials are optional for local verification. Track simulated and live evidence separately.

## Affected files

- [SPEC.md](../../SPEC.md) — command requirements and gates.
- [_INDEX.md](../_INDEX.md), [CURRENT_TASK.md](../CURRENT_TASK.md), and [GIT_WORKFLOW.md](GIT_WORKFLOW.md).
- [ACCEPTANCE.md](../runs/ACCEPTANCE.md) — observed verification only.
- [Local command implementation](../../scripts/alpha.ts) and [environment example](../../.env.example).
- [Private launcher](../../scripts/review.ts), [isolated cluster](../../scripts/account-postgres.ts), [mail worker](../../apps/worker/src/review.ts), [browser checks](../../scripts/verify-account-review.ts) and [restore check](../../scripts/verify-account-backup.ts).
