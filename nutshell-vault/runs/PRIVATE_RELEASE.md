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

1. Open [Create an account](https://127.0.0.1:3443/login?intent=signup). Enter a name, private test address and a password of 12–128 characters. Choose **Create account**.
2. Open the [mail viewer](https://127.0.0.1:3444/) in a separate browser profile because cookies can cross ports. Enter the value in `.local/account-review/viewer-key.txt` directly in that form. Keep the key and links out of chat, logs, screenshots and terminal commands. Copy the verification link into the app profile and lock the viewer. The viewer clears messages after five minutes. Verification links expire after one hour. Use **Resend verification link** if needed.
3. [Sign in](https://127.0.0.1:3443/login) with your verified email and password. The app asks you to connect GitHub immediately. Without GitHub you can still open **Account settings** to edit your name, time zone and sign-in methods. **Forgot password?** sends a single-use reset link valid for 30 minutes. Saving a new password ends all sessions. Anyone with the viewer key can reset local passwords. Local capture does not demonstrate external mailbox ownership.
4. In another terminal run `pnpm.cmd review:health`. The web, database and mail checks should be ready. A disabled repository worker is expected without GitHub. Stop the launcher with `pnpm.cmd review:stop` before switching modes, building again or backing up.

Use HTTPS on the exact loopback IP. An existing valid certificate and matching key are reused. On a new machine, a generated self-signed certificate does not create browser trust. If the browser warns, stop and arrange a trusted local certificate for the IP before entering any data. Never disable browser verification. The health command checks the local certificate independently and cannot attest to browser trust.

### Configure Google sign-in

Open [private setup](https://127.0.0.1:3445/) using the [instructions below](#connect-github-and-external-email). **Continue with Google** appears when the server has a Google OAuth client and a mail transport. An explicit sign-in contacts Google even during private review.

1. Create or choose a project in [Google Auth Platform](https://console.cloud.google.com/auth/overview). Set the app name to Nutshell and provide your support and contact addresses. For personal use choose **External**, stay in testing and add your own Google account under **Audience**. Request only basic identity, email and profile access.
2. Under [Clients](https://console.cloud.google.com/auth/clients), create a **Web application**. Add exactly `https://127.0.0.1:3443/api/auth/callback/google` to **Authorized redirect URIs**. Copy the client ID and secret into the local setup page and choose **Save Google settings**. This checks the format. Only a sign-in can verify the [web client](https://developers.google.com/identity/protocols/oauth2/web-server) with Google.
3. For a new account choose **Continue with Google** and authorize a verified address. If the address belongs to an existing account, sign in by its original method. Choose **Account settings** → **Sign-in methods** → **Link Google** and prove control of the same verified Google address. Aliases do not count. An email match alone never combines accounts. Google does not grant repository access.

The saved Google pair is used only for provider review and takes precedence over the process environment. Without a saved pair, both `pnpm.cmd review:providers` and the separate captured-mail `pnpm.cmd review` accept `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from the server environment. Omit both to disable the fallback. A partial pair prevents startup. Keep the secret distinct from `BETTER_AUTH_SECRET` and out of command arguments, chat, logs and Git.

### Try the full workflow with isolated data

With the ordinary service stopped, run from the source root in PowerShell. Install Firefox with `pnpm.cmd exec playwright install firefox` only if it is missing. The workflow needs an existing Git author identity. Keep the same Playwright browser directory for installation and execution.

```powershell
pnpm.cmd review:verify
node scripts/pack-cli.ts
$install = Join-Path $PWD ('.local/cli-' + [guid]::NewGuid().ToString('N'))
$archive = (Resolve-Path -LiteralPath 'dist/nutshell-cli-0.3.0.tgz').Path
npm.cmd install --offline --ignore-scripts --no-audit --no-fund --prefix $install "file:$archive"
$env:NUTSHELL_VERIFY_CLI = Join-Path $install 'node_modules/@nutshell/cli/src/main.js'
$cli = Join-Path $install 'node_modules/.bin/nutshell.cmd'
& $cli --version
& $cli entity add --help
node scripts/review.ts verify-visual --built
```

Use the absolute `file:` specification. npm can interpret a bare two-part relative path as a remote Git dependency. The second verification reuses the ordinary optimized build from the first command. It creates a separate PostgreSQL cluster on 55441, a real temporary Git checkout, private mail, synthetic identities and controlled GitHub responses. Browser contexts cannot request other origins. Signed events are generated locally. The test never starts an externally reachable site.

In a connected workspace, open **Team tasks** and enter part of a title, description or blocker. Press Enter, then combine the result with status, assignee or deadline filters. **Team notes** searches titles and visible document text. Results are newest first. Use the arrow buttons to page through older results. If a teammate changes the page boundary, use **Refresh tasks** or **Refresh notes**. Finish or cancel an edit before switching results.

### Connect GitHub and external email

Start with the prerequisites and trusted IP certificate from ordinary [account review](../workflows/LOCAL_SETUP.md#private-account-review). Run `pnpm.cmd providers:setup` at the source root. Open [private setup](https://127.0.0.1:3445/) on this computer. Keep this terminal open while setting up and running Nutshell.

1. Enter the local value of `.local/provider-review/setup-key.txt` in the unlock form. It is separate from the mail viewer key. Never put it in chat or a URL. The browser session lasts 30 minutes. To enable all three providers, [save Google settings](#configure-google-sign-in) before activation.
2. Pick the account that owns your repository. Leave **GitHub organization** blank for personal use. For a team enter the organization login, then choose **Register on GitHub** and **Continue to GitHub**. Review the [private App registration](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). The App needs Metadata read, Contents write and Pull requests write for reviewed proposals. Keep expiring user tokens enabled. Return in the same browser to complete the exchange. Installation is separate. A [private App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private) is limited to one owner. For organization Apps, only members can authorize. Registration and installation may require an organization administrator.
3. Enter the sender's SMTP hostname, username, SMTP password or app password, authorized sender address and up to 50 comma-separated allowed recipients. Include your own address. Choose implicit TLS on 465 or STARTTLS on 587. Use a provider that allows password authentication over TLS. **Verify SMTP** authenticates without sending. Use only addresses authorized for this private instance. For Gmail use `smtp.gmail.com` on 465, the full Gmail address for both username and sender, and a dedicated [app password](https://support.google.com/accounts/answer/185833) with 2-Step Verification. Enter it without display spaces. Use another SMTP provider if the account cannot create app passwords.
4. Choose **Activate all three providers** (or **Activate GitHub and email** if you skipped Google). GitHub and SMTP are rechecked before stopping a healthy local mail review. Stop a linked or verification run normally first. Activation builds the app, starts a separate PostgreSQL cluster on loopback port 55442, migrates it and starts the web and sync workers. The local mail viewer is off. The setup page closes shortly after success. For subsequent launches use `pnpm.cmd review:providers`. Stop with `pnpm.cmd review:stop`.
5. [Create an account](https://127.0.0.1:3443/login?intent=signup) in this separate database. Use an allowed email, follow the verification link from its real inbox and sign in with your password. Choose **Link GitHub** and check the GitHub identity before confirming. Each new password or Google session needs fresh GitHub proof. Alternatively start with GitHub and choose **Send verification link** in **Account settings**. Open it in the original session and choose **Confirm email address** within five minutes. A verified address allows **Set a password**.
6. Install the App only on the selected private repository under that owner. Wait for any required administrator approval, then refresh discovery. Check its identity and current access in Nutshell. Follow the repository walkthrough below. Only an explicitly reviewed proposal can write to a connected repository. Use manual sync on loopback. Task links in email point to this computer.
7. Check `pnpm.cmd review:health`. The expected mail state is `smtp-configured`. This reports the selected transport. Test an authorized task assignment separately and compare its in-app alert, **Accepted by email provider** status and actual receipt. Only the recipient can confirm arrival. A connection loss after the SMTP server has accepted a message can lead to duplicate email on retry.

Protect `.local/provider-review` as private account data, including the setup key, unencrypted Google, GitHub and SMTP credential files, session secret, database and password. Preserve the trusted certificate and matching key under `.local/account-review` too. Never commit, attach or share these files. Back up both directories only after stopping the app and setup. A return to `pnpm.cmd review` uses the separate local accounts and captured mail. No inbox or queue is transferred between modes.

Private registration uses browser callbacks for setup and sign-in. Leave webhook delivery and event subscriptions unset. GitHub [rejects loopback webhook destinations](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/troubleshooting-webhooks#url-host-localhost-is-not-supported), including the inactive URL sent by earlier setup pages. Manual sync needs no public server.

If GitHub reports an invalid hook URL, close the old form and check [your GitHub Apps](https://github.com/settings/apps) or the selected organization’s developer settings for a completed registration. If none was created, reopen [private setup](https://127.0.0.1:3445/), unlock it and start **Register on GitHub** again. The old form retains the rejected URL. Each GitHub App registration token can be exchanged only once.

If credentials have changed, stop provider review and setup first. To replace the Google pair, move `.local/provider-review/google.json` to secure storage outside the checkout and reopen setup. Preserve the old files privately, rotate compromised credentials at the provider and configure the replacement. Keep the existing App identity for a database with linked accounts. Replacing a GitHub App requires a fresh provider database or explicit migration. Use the same private App for all repository operations in a workspace.

### Review a repository after authorization

The owner selects the test repository during installation. No live repository is selected automatically. Do not reuse the source developer credentials.

1. Use [provider setup](#connect-github-and-external-email) above for real mail or [linked review](../workflows/LOCAL_SETUP.md#linked-account-review) for local capture with a separate GitHub App. The sign-in callback is `https://127.0.0.1:3443/api/auth/callback/github`.
2. Sign in or link GitHub, confirm the account and numeric ID, then discover installations. Request administrator approval if needed. Select only the authorized repository. The first connecting GitHub administrator becomes Owner. Every teammate needs current repository read access and a Nutshell grant.
3. Inspect the setup proposal and the complete AGENTS.md change. If the repository already has a valid vault, inspect the existing files and any optional instruction upgrade. Opening a real setup PR, approving it or merging it requires authorization. Once the default branch contains the files, request **Index current revision**. Compare the indexed revision with GitHub before opening the workspace. Refresh the status after a failed job. The last valid revision can remain visible during a failure.
4. Expand **Map this repository with your coding agent**. Check the repository ID and revision and copy the request into an authorized coding session. In the same PowerShell session, switch to the root of the selected checkout. Run `& $cli map --json` and inspect candidate source. For the [mapping and capture examples](../features/product-history/CONTEXT.md), replace the leading `nutshell` with `& $cli`. The private install does not change PATH.
   - Reuse a matching indexed baseline. If an existing screen has none, capture the clean original, upload it, attach its reference to a change and have that baseline reviewed, merged and indexed before editing the implementation. An older capture cannot be attached to a different implementation. A new screen starts with its first recorded appearance.
   - Commit the new implementation, repeat the approved state, upload and reference the new capture in a following metadata commit on the same feature PR. Validate the comparison. The default-branch worker accepts history after indexing.
   - Before merging, open **Compare a pull request** in **Agent credentials** as the Owner. Enter the open PR number and choose **Compare changes**. Check both revision IDs, select the proposed change and state, and enlarge the images. Repeat after a new commit. This read does not publish anything. The base must be indexed and current. Only same-repository branches targeting the default branch qualify.
   - Sync promptly after merging. If several changes land between syncs, Nutshell looks back through at most 32 first-parent commits including the new tip. The first index establishes a baseline. Unproven ancestry or an excessive interval breaks comparisons. An original revision cannot always be recovered outside that window.
5. In **Product Map**, select the affected entity and open **View visual timeline**. Compare matching route, state, viewport and environment, enlarge both images and follow the original notes. Inspect the agent and implementation revision separately from the indexed merge. A source match checks declared content. It does not prove deployment. If the map says **Source needs review**, have the agent inspect the mapped changes and attach fresh evidence or explain a nonvisual edit. Earlier images remain in History. Include a known same-repository PR number with `--pr` when authoring the change.
6. Review [roles and invitations](../features/auth-permissions/CONTEXT.md), the [task event matrix](../features/tasks-notes/CONTEXT.md) and [conversation privacy](../features/messaging/CONTEXT.md). A Manager can assign work with GitHub read access. A GitHub writer who is a Viewer cannot. An invitation is for one identity and expires after seven days. Do not invite actual teammates during the controlled review.

## Consequences

### Download your data

Use a private device. Each download is an unencrypted JSON file, created by the browser. Keep the file private even after leaving a workspace. Revocation stops future requests and cannot recall files already saved.

- In **Account settings**, select **Download my account** for your display name, verified address if present, time zone, sign-in methods and up to 50 current session summaries. `sessionsTruncated` marks additional active sessions. Only a session with fresh GitHub proof includes the linked GitHub ID.
- In a repository, find **Your contributions**. Select **Download my tasks** or **Download my notes**. These are the current versions of records you created in this connection. They can include shared edits. Assignment alone does not establish authorship.
- In **Messages**, open a conversation and select the download icon labelled **Download my messages**. Only your own visible posts from that conversation appear. Deleted posts and other participants' text are excluded.

The file format is `nutshell.personal.v1`. Each file records the export time, collection, part number and whether more parts remain. A part ends after 20 pages or after the page that reaches 8 MiB of record data. Select the next part until `hasMore` is false. Use **Start over** to restart a multipart download. Reopen the view if access changes. After rate limiting, wait one minute before retrying.

Each page reflects current permissions and saved content. These copies omit private drafts, Git source, images, audit records, notification history and credentials. Use the installation backup procedure for recovery.

### Operations and recovery

- Web and database readiness are available at [health](https://127.0.0.1:3443/api/health). Use the local command to include the locked viewer and worker progress. Only service states are printed. A healthy process cannot establish provider reachability, queue completion or external delivery.
- If startup fails, check the failed phase, loopback ports 3443, 3444 and 55440, certificate dates, key pairing, required executables and whether another review owns the lock. Do not remove a PostgreSQL PID file or use verification reset on account data. Check the private PostgreSQL log locally. Never attach raw logs, a database URL or an environment file to a report.
- Stop and restart the matching launcher to resume queued work. An accepted push delivery ID can be replayed safely. Use manual indexing after a missed delivery. For failed task mail use **Retry email** when the address and access are current. In-app notices persist independently. Local capture does not imply provider acceptance or receipt.
- Ordinary account data lives in `.local/account-review` on this machine. The database contains identities, sessions, memberships, snapshots, drafts, notes, tasks, inbox entries, messages, accepted changes and sanitized images. The directory also contains credentials and keys. The local viewer holds recent account and task messages only in memory. Stopping it clears that display. The viewer's bounded duplicate acknowledgement cache also resets.
- For a private installation export, stop review cleanly. Back up the complete stopped directory to encrypted storage and record the matching source revision and PostgreSQL version. Restore to a separate empty location first. Never restore over a running instance. For rollback preserve the current stopped directory, use the previous complete copy with its matching code and PostgreSQL major version, rebuild and check health and sign-in. A fresh review uses an absent account directory, after preserving the previous one.
- No automatic purge is enabled. Owners may revoke credentials and discard pending uploads. Disconnection ends access and preserves old records under the previous connection. It does not erase a repository or unpublish files already in Git. Task and note deletion, message deletion markers and account unlinking have their own scope. Self-service full account erasure is unavailable. Personal downloads cover the categories listed above. Backups, test directories under `.local/verify-*`, CLI caches under the worktree's private Git directory and external Git history require separate handling. Delete nothing on a schedule without an approved retention policy.

### Confirmed journeys

These checks ran with isolated identities and PostgreSQL. The connected tests used a second Git checkout and controlled GitHub responses. No live customer repository, organization, invited person or mailbox participated.

| Journey | What passed |
| --- | --- |
| New account and repository | An earlier account review exercised sign-out and return. Controlled GitHub linking, administrator connection, setup preview, indexing and workspace navigation ran separately. See the [acceptance ledger](ACCEPTANCE.md) for current coverage. |
| Agent upkeep | CLI 0.3.0 mapped a calendar and recorded an agenda and columns. Firefox compared a controlled open PR as Owner, denied a Manager and Viewer, and checked the pending assets remained private. A subsequent sync recovered two separate imported changes after a missed edit. The timeline preserved both notes, revisions and the gap. |
| Evidence failure | A failed upload recovered without duplicate history. The tests distinguished stale evidence and a backend-only change. Pending and revoked links denied access. |
| Permissions | A Manager with GitHub read access assigned work. GitHub administrator privileges did not let a Viewer do so. Role changes affected open tabs and direct API calls. |
| Personal downloads | Firefox opened files from email and linked accounts. The GitHub ID appeared only after fresh proof. The Manager received 202 tasks and 51 notes. The Owner received empty files for those collections. A direct conversation and a private group returned only the requesting author's posts. Removing access blocked new requests. |
| Larger workspaces | With 202 tasks and 51 notes, Firefox reached older work by paging and by searching. It refreshed after a concurrent change to the last row and edited an older note. A Viewer could page through results. Removal denied both search endpoints. Backup restoration retained both collections and the revised note. |
| Task alerts | Assignment, deadline, reassignment and completion checks covered recipient inboxes and local HTML and text mail. A signed-out reader returned to a task beyond the first page. Database tests checked retry and cancellation of stale reminders. |
| Conversations | Three users in two repositories exercised a shared board, isolated DMs, invitation-only groups, removal, missed messages and interrupted sends. |
| Recovery | A signed delivery and duplicate waited while the worker was stopped. Restart published one revision in one attempt. A restored database retained six accepted changes from five deliveries, four private images with matching digests and distinct original revisions, and the intervening gap. Local suspension and revocation replays denied prior access. |

### Review defaults

- Coding agents work during authorized sessions. A missing image warns without blocking a valid proposal. An Owner can discard pending uploads. Accepted images remain private with their history.
- Chat is chronological. A new or returning group member sees messages from joining onward. Private conversations require participation. The repository role alone grants no private history.
- Task inbox and email are enabled by default, including self-assignment. Due-soon and overdue reminders run once each, starting at 09:00 on the preceding and following day in the account time zone, falling back to UTC. See the [event matrix](../features/tasks-notes/CONTEXT.md) for the other recipients.

### Limits before release

The local viewer and its shared key are for private review. Real address ownership, external transactional mail, genuine OAuth consent, organizational installation approval, live repository reads and writes, network webhook delivery and actual external branch policies remain unverified. No agent runs outside an authorized coding session. Missing visual evidence warns. Native game-engine automation, external attachments and conversation emails are absent. Generic image import accepts agent-created images. Current verification evidence and outstanding limitations are in the [acceptance ledger](ACCEPTANCE.md).

## Affected files

- [Review launcher](../../scripts/review.ts), [health command](../../scripts/review-health.ts) and [worker](../../apps/worker/src/main.ts)
- [Account walkthrough](../../scripts/verify-account-review.ts), [connected walkthrough](../../scripts/verify-linked-browser.ts) and [restore assertions](../../scripts/verify-account-backup.ts)
- [CLI packaging](../../scripts/pack-cli.ts) and [installed visual walkthrough](../../scripts/verify-visual-history.ts)
