---
id: run-private-release
date: "2026-12-26"
status: active
tags: [verification, operations, recovery, release]
---

# Nutshell private release review

## Context

**Your codebase. In a Nutshell.**

Use this review to try an ordinary local account, repeat the controlled team journey or diagnose a stopped installation. Keep it on a private machine. The source repository and its pull requests are separate from the GitHub App that a customer would install. No external mailbox, product repository, public receiver or deployment is enabled by the default launch.

## Decision

### Start and sign in

Use Node 24.18 or a later Node 24 patch, pnpm 11.25.0, OpenSSL 3 and the PostgreSQL 18 tools in [local setup](../workflows/LOCAL_SETUP.md#private-account-review). The local Windows checkout can also use the portable PostgreSQL installation described there. Run these commands at the repository root.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd review
```

The launcher builds the ordinary app, validates configuration, starts a dedicated loopback database, runs migrations, starts the private mail worker and verifies web and database readiness. The repository worker starts only in linked mode. A second launch cannot take over the active instance.

1. Open [Create an account](https://127.0.0.1:3443/login?intent=signup) or [Sign in](https://127.0.0.1:3443/login). Choose **Continue with email**. Use a private test address.
2. Open the [mail viewer](https://127.0.0.1:3444/) in a separate browser profile. Enter the value in `.local/account-review/viewer-key.txt` directly in that form. Never paste it into a URL, terminal command or chat. Use the latest six-digit code within five minutes and lock the inbox.
3. A new account starts empty. Set your name and time zone in **Account settings**. Sign out and sign in again with a fresh code. Anyone with the viewer key can retrieve codes for any address on the instance. Local verification does not demonstrate mailbox ownership.
4. In another terminal run `pnpm.cmd review:health`. The web, database and mail checks should be ready. A disabled repository worker is expected for ordinary email-only review. Stop the launcher with `pnpm.cmd review:stop` before switching modes, building again or backing up.

Use HTTPS on the exact loopback IP. An existing valid certificate and matching key are reused. On a new machine, a generated self-signed certificate does not create browser trust. If the browser warns, stop and arrange a trusted local certificate for the IP before entering any data. Never disable browser verification. The health command checks the local certificate independently and cannot attest to browser trust.

### Try the full workflow with isolated data

With the ordinary service stopped, run from the source root in PowerShell. Install Firefox with `pnpm.cmd exec playwright install firefox` only if it is missing. The workflow needs an existing Git author identity. Keep the same Playwright browser directory for installation and execution.

```powershell
pnpm.cmd review:verify
node scripts/pack-cli.ts
$install = Join-Path $PWD ('.local/cli-' + [guid]::NewGuid().ToString('N'))
$archive = (Resolve-Path -LiteralPath 'dist/nutshell-cli-0.2.0.tgz').Path
npm.cmd install --offline --ignore-scripts --no-audit --no-fund --prefix $install "file:$archive"
$env:NUTSHELL_VERIFY_CLI = Join-Path $install 'node_modules/@nutshell/cli/src/main.js'
node $env:NUTSHELL_VERIFY_CLI --version
node scripts/review.ts verify-visual --built
```

Use the absolute `file:` specification. npm can interpret a bare two-part relative path as a remote Git dependency. The second verification reuses the ordinary optimized build from the first command. It creates a separate PostgreSQL cluster on 55441, a real temporary Git checkout, private mail, synthetic identities and controlled GitHub responses. Browser contexts cannot request other origins. Signed events are generated locally. The test never starts an externally reachable site.

### Review a repository after authorization

Genuine App access remains deferred. The following is a walkthrough for a future approved test repository. No real repository has been selected. Do not reuse the source developer credentials.

1. Use [linked review](../workflows/LOCAL_SETUP.md#linked-account-review) with a separate GitHub App and the private settings file. The callback is `https://127.0.0.1:3443/api/auth/callback/github`. The linked launcher is `node scripts/review.ts --github`. Mail remains local.
2. Sign in or link GitHub, confirm the account and numeric ID, then discover installations. Request administrator approval if needed. Select only the authorized repository. The first connecting GitHub administrator becomes Owner. Every teammate needs current repository read access and a Nutshell grant.
3. Inspect the setup proposal and the complete AGENTS.md change. If the repository already has a valid vault, inspect the existing files and any optional instruction upgrade. Opening a real setup PR, approving it or merging it requires authorization. Once the default branch contains the files, request **Index current revision**. Compare the indexed revision with GitHub before opening the workspace. Refresh the status after a failed job. The last valid revision can remain visible during a failure.
4. Expand **Map this repository with your coding agent**. Check the repository ID and revision and copy the request into an authorized coding session. From that checkout use the installed CLI. Run `nutshell map --json` and inspect candidate source. Review the [mapping and capture examples](../features/product-history/CONTEXT.md). A new entity is a declaration. Capture the first observed state before changing the implementation. Repeat the same approved state after committing the implementation. Submit portable references and notes in a later metadata commit in the same PR. The default-branch worker accepts history after indexing.
5. In **Product Map**, select the affected entity and open **View visual timeline**. Compare matching route, state, viewport and environment, enlarge both images and follow the original notes. Inspect the agent and implementation revision separately from the indexed merge. A source match checks declared content. It does not prove deployment. A failed or absent capture remains a gap.
6. Review [roles and invitations](../features/auth-permissions/CONTEXT.md), the [task event matrix](../features/tasks-notes/CONTEXT.md) and [conversation privacy](../features/messaging/CONTEXT.md). A Manager can assign work with GitHub read access. A GitHub writer who is a Viewer cannot. An invitation is for one identity and expires after seven days. Do not invite actual teammates during the controlled review.

## Consequences

### Operations and recovery

- Web and database readiness are available at [health](https://127.0.0.1:3443/api/health). Use the local command to include the locked viewer and worker progress. Only service states are printed. A healthy process cannot establish provider reachability, queue completion or external delivery.
- If startup fails, check the failed phase, loopback ports 3443, 3444 and 55440, certificate dates, key pairing, required executables and whether another review owns the lock. Do not remove a PostgreSQL PID file or use verification reset on account data. Check the private PostgreSQL log locally. Never attach raw logs, a database URL or an environment file to a report.
- Stop and restart the matching launcher to resume queued work. An accepted push delivery ID can be replayed safely. Use manual indexing after a missed delivery. For failed task mail use **Retry email** when the address and access are current. In-app notices persist independently. Local capture does not imply provider acceptance or receipt.
- Ordinary account data lives in `.local/account-review` on this machine. The database contains identities, sessions, memberships, snapshots, drafts, notes, tasks, inbox entries, messages, accepted changes and sanitized images. The directory also contains credentials and keys. The local viewer holds recent codes and rendered mail only in memory. Stopping it clears that display. The viewer's bounded duplicate acknowledgement cache also resets.
- For a private installation export, stop review cleanly. Back up the complete stopped directory to encrypted storage and record the matching source revision and PostgreSQL version. Restore to a separate empty location first. Never restore over a running instance. For rollback preserve the current stopped directory, use the previous complete copy with its matching code and PostgreSQL major version, rebuild and check health and sign-in. A fresh review uses an absent account directory, after preserving the previous one.
- No automatic purge is enabled. Owners may revoke credentials and discard pending uploads. Disconnection ends access and preserves old records under the previous connection. It does not erase a repository or unpublish files already in Git. Task and note deletion, message deletion markers and account unlinking have their own scope. There is no self-service full account erasure or per-person export in this build. Backups, test directories under `.local/verify-*`, CLI caches under the worktree's private Git directory and external Git history require separate handling. Delete nothing on a schedule without an approved retention policy.

### Limits before release

The local viewer and its shared key are for private review. Real address ownership, external transactional mail, genuine OAuth consent, organizational installation approval, live repository reads and writes, network webhook delivery and actual external branch policies remain unverified. No agent runs outside an authorized coding session. Missing visual evidence warns. Native game-engine automation, external attachments and conversation emails are absent. Generic image import accepts agent-created images. Current verification evidence and outstanding limitations are in the [acceptance ledger](ACCEPTANCE.md).

## Affected files

- [Review launcher](../../scripts/review.ts), [health command](../../scripts/review-health.ts) and [worker](../../apps/worker/src/main.ts)
- [Account walkthrough](../../scripts/verify-account-review.ts), [connected walkthrough](../../scripts/verify-linked-browser.ts) and [restore assertions](../../scripts/verify-account-backup.ts)
- [CLI packaging](../../scripts/pack-cli.ts) and [installed visual walkthrough](../../scripts/verify-visual-history.ts)
