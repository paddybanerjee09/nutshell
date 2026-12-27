---
id: feature-auth-permissions
date: "2026-12-27"
status: active
tags: [feature, auth, permissions, isolation]
---

## Context

The local alpha creates Better Auth database sessions for three fixture identities. The ordinary app uses real accounts. Server queries authorize repository access through active installations, local membership and current provider grants on each request.

## Decision

The [download endpoints](../../../apps/web/src/app/api/personal-download.ts) require same-origin JSON and a reference from the displayed session. Profile exports use the account session. Include a verified email when available and the GitHub ID only after current GitHub proof. Summarize up to 50 active sessions by browser family and dates. Workspace files additionally require the exact workspace reference, live GitHub access and current membership on each request. A process-local budget permits 120 pages per minute per account independently of settings changes. Private responses are checked against the requested record type and are never cached.

The [personal download format](../../../packages/core/src/personal-download.ts) separates the account profile from tasks, notes and one conversation. Each type has a strict field list. The server checks the result before disclosure. Session references, raw device details, access credentials, database identities and pagination handles have no place in a saved file. A download is a copy. It does not withdraw access, change retention or erase records.

[Account controls](../../../packages/core/src/account-controls.ts) separate profile edits, session revocation, email enrollment and unlinking. [Migration 0019](../../../packages/server/migrations/0019_account_controls.sql) stores a time zone preference and one verification challenge per account. The challenge is tied to its requesting session and expires within five minutes. Removing the session removes its challenge.

[Account settings](../../../packages/server/src/account-controls.ts) return browser family, UTC timestamps and opaque references specific to the requesting session for at most 50 active sessions. A user may sign out one other session or all others. Unlink requires an independently verified address with a password or configured linked Google identity, proof of the same GitHub identity, an unchanged workspace count and no active ownership. Unlinking ends the other sessions, withdraws pending offers, audits each departure and removes local GitHub credentials. It leaves the GitHub App installed.

The [session proof](../../../packages/server/src/github-session-proof.ts) ties a new session to an exact GitHub account row and numeric ID. A second session of the same user does not inherit proof. The [migration](../../../packages/server/migrations/0015_github_session_proof.sql) enforces one GitHub identity per user and one owner per identity. Resolve pre-existing duplicates with the owner before migration. Never silently delete or transfer a binding. GitHub-first internal identifiers under `github.nutshell.invalid` cannot receive email.

The [pending GitHub identity](../../../packages/server/src/github-identity-flow.ts) uses one-use database records, PKCE and a separate browser cookie. Requests expire after ten minutes and previews after five. The encrypted request and confirmation retain the expected GitHub account row or its absence. A replaced link or a pending record from an earlier build requires restarting sign-in. Confirmation re-reads the numeric ID and handle with the same grant. [Account binding](../../../packages/server/src/linked-account.ts) serializes competing claims and checks the initiating session again. Provider tokens remain encrypted in pending and confirmed records.

The [private release account decision](../../decisions/2026-12-26-account-sign-in.md) separates signup from access to repositories. The [workspace policy](../../../packages/core/src/workspace-access.ts) accepts only fixed roles and strict commands. Check membership and current repository access first. Derive resource ownership, group participation and assignee eligibility from trusted records.

The [settings endpoint](../../../apps/web/src/app/api/account/route.ts) checks the origin and the initiating session reference before a write. [First-email verification](../../../packages/server/src/account-email.ts) requires proof of the current GitHub identity, a new address and the original session. The user follows a single-use link and confirms the address. Wait one minute between sends. An existing address never moves between accounts.

The [local mail viewer](../../../packages/server/src/review-mail.ts) accepts mail with a separate internal key over certificate-pinned HTTPS. A local viewer key opens the HTML and text messages in memory for five minutes. Anyone holding this key can reset a review user's password. Never use captured mail as evidence of external mailbox control or a GitHub identity.

The [fixture read guard](../../../apps/web/src/app/api/fixture-read.ts) rejects direct setup, task, team note, history, original memory, screenshot metadata and image requests before fixture services run outside local alpha. Existing service authorization still applies in the fixture environment.

[Web builds](../../../apps/web/next.config.ts) default to real-account entry. Fixture entry components and simulated merge controls require an explicit local-alpha build. Server configuration rejects mismatched web and runtime modes.

[Better Auth](../../../packages/server/src/email-auth.ts) accepts passwords of 12–128 characters. Signup requires email verification by link within one hour and a separate sign-in. A single-use reset link expires in 30 minutes. Completing a reset revokes existing sessions. An account with a verified social address can set its first password the same way. The server restricts routes, origins, request sizes and request rates. Per-process throttling resets on restart. Only the HttpOnly cookie carries the session token to the browser.

[Google sign-in](../../runs/PRIVATE_RELEASE.md#configure-google-sign-in) requires a verified Google email. A matching email never automatically links accounts. Sign in to the original account first, then initiate linking with the active session reference. Check the same session and matching verified address at the OAuth callback. Use PKCE and discard Google credentials. [Migration 0030](../../../packages/server/migrations/0030_account_sign_in.sql) enforces unique account bindings.

Private review uses a dedicated database and loopback TLS. By default the app captures mail locally and rejects GitHub credentials. External SMTP review has a separate database, issuer secret and 1–50 allowed recipients. Google requires a configured mail transport.

The [hosted policy](../../../packages/server/src/hosted-policy.ts) requires the exact apex HTTPS origin. `NUTSHELL_ENROLLMENT` defaults to `closed`. Only an explicitly configured `NUTSHELL_OWNER_GITHUB_ID` can create a first account then, after GitHub OAuth and confirmation of the same numeric ID. This exception grants no workspace privileges. With `invited`, additional users register with a listed `SMTP_RECIPIENTS` address using verified Google or email and password, then link GitHub. With `public`, new GitHub and email accounts may register without a list. Hosted GitHub confirmation and session proof apply even when mail is off.

Better Auth checks creation separately from sign-in and linking. Existing users retain sign-in and verified recovery after closure. A pending email verification must still qualify under the current policy. Hosted verification links require both the signed user-bound token and a matching hashed, single-use database entry. Password reset uses Better Auth's independent consumable record. Hosted signup and recovery suppress SMTP outcomes and return without waiting for transport. A stopped process can interrupt delivery. Request a fresh link after restart. Anonymous auth throttles are shared per path and process and ignore forwarded IP headers. [Mail quotas](../tasks-notes/CONTEXT.md) persist across restarts.

Explicit linked review also requires full App settings. The [confirmation endpoint](../../../packages/server/src/identity-auth.ts) rotates the session and binds provider proof only after consent. It locks the user and checks the exact account plus the initiating session before granting proof and consuming that prior session together. A stale confirmation must not clear a newer cookie. Every linked review repository request checks this proof before provider operations. Discovery and linking do not create membership. Live provider consent and external mailbox ownership are unverified.

[Migration 0016](../../../packages/server/migrations/0016_workspace_access.sql) binds existing live memberships to matching linked GitHub IDs as Viewers. Unbound rows cannot authorize live requests. A unique index limits a repository to one active Owner. The [membership service](../../../packages/server/src/workspace-membership.ts) locks the current installation, repository, epoch, session and identity, consumes offers once and commits an audit record in the same transaction. Creating an offer locks and rechecks the exact recipient account row that passed provider eligibility. Do not issue an offer for an incompatible prior identity. Ownership changes cancel older invitations. Membership removal requires a fresh invitation to return.

Follow [R-08 accounts and access](../../../SPEC.md#11-r-08-accounts-access-and-github-integration) and [R-11 security](../../../SPEC.md#14-r-11-security-and-correctness-constraints). Local personas must exercise real centralized authorization; live GitHub acceptance remains separate.

The local endpoint accepts one fixed persona identifier in a same-origin request. The server resolves the fixture user; request roles and repository IDs grant no authority. Repository pages resolve the current session and grant before returning a title or description.

The GitHub App auth adapter configures HTTPS-only Better Auth sessions, S256 PKCE, origin-bound sign-in, and encrypted provider account credentials. Its PostgreSQL token store locks the account row before refresh and persists both rotated credentials together. GitHub App settings are independent from source-development credentials.

Live repository authorization matches the current GitHub user to their linked account and compares the observed repository, installation, owner, and node identities with the active local association. The resolver reuses results only within the same request and exact connection epoch. The caller rechecks active local facts before disclosure.

The configured runtime selects the GitHub Better Auth handler in live mode and excludes the local persona plugin. Live connections use a separate PostgreSQL database. The default repository list and overview disclose only currently authorized local associations. Discovery is a separate live-only action on the repository list, and connection requests require the configured origin and exact numeric targets. The fixture worker and local tooling require local-alpha configuration.

The browser starts GitHub authorization with a same-origin POST and accepts only the configured GitHub OAuth destination and callback. Unavailable live authorization exposes a generic reconnect state. Local persona controls are rendered only in local-alpha mode.

Live setup status rechecks the exact linked account, active membership, installation, owner, repository node, connection epoch, and session before and after provider reads. The proposal request holds those authorization rows through the bounded provider operation and rechecks current administrator and write permission with GitHub.

Live workspace pages and the private snapshot API verify current linked user read access before observing the provider's default ref. A single scoped database query rechecks current session, account, membership, installation, ownership, and association before joining the snapshot pointer and projection on the same epoch. Provider denial or failed rechecks withhold the retained content.

Manual live indexing and opening a setup proposal require a same-origin request from the Owner with current GitHub administrator and write access. The runtime rechecks the role under lock before enqueueing a revision or requesting a proposal. An archived repository cannot pass the write requirement.

Signed GitHub deauthorization invalidates the exact linked account's stored credentials and application sessions while preserving its user and collaboration records. Signed installation and repository revocations deactivate the affected scopes and increment their repository epochs. Old cached snapshots and queued work then lose authority. Access-granting webhooks do not restore the archived association. Only [explicit reconnect](../github-sync/CONTEXT.md) can start a new connection. Message and task inbox requests bind the signed-in session to the repository and connection epoch. A stale tab cannot create a room or change notification preferences for a replacement workspace.

GitHub repository discovery matches the App's JWT-authenticated identity and uses the linked user's token to list installations and readable private repositories. It bounds pagination and excludes suspended installations and mismatched owners. The install link uses the verified App slug and the fixed GitHub.com destination. [GitHub App installation API](https://docs.github.com/en/rest/apps/installations?apiVersion=2026-03-10) and [installation URL format](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party).

An explicit connection revalidates current user access before any local write. The transaction checks the session and linked GitHub account again and locks stable local connection state. The first connecting GitHub administrator with write access becomes Owner. A legacy association with no prior Owner or bootstrap record requires an existing, active Viewer with the matching GitHub ID and the same provider qualifications to explicitly connect. A second administrator cannot enroll by connecting. Revoked memberships, inactive connections, changed epochs and different owners or node identities fail closed.

An Owner can invite a linked GitHub ID after a current read check. A recipient sees only their own pending offers after a fresh provider check. Acceptance checks the same identity and current access again. Transfer requires an existing teammate with current administrator and write permission, checked on offer and acceptance. The former Owner becomes Manager. No invitation grants permission to open workspace data before acceptance.

## Consequences

In the real-account [settings page](../../../apps/web/src/app/app/account/page.tsx), set a display name and IANA time zone, review session creation and expiry in UTC, verify an address, manage sign-in methods or review GitHub unlinking. A new password or Google session requires fresh GitHub sign-in to use a workspace. Confirming a destructive action always shows its impact first.

**Get started** opens signup when enabled. **Sign in** opens the returning-user form. After password or Google sign-in, the app immediately prompts the user to connect or confirm GitHub. Personal settings stay available without repository access. The local GitHub-only configuration keeps the existing OAuth flow.

Dedicated PostgreSQL tests covered cookie flags, session persistence, cross-repository denial, access revocation, and setup preservation of revoked grants. The live adapter and authorization on later product surfaces are tracked in [the acceptance ledger](../../runs/ACCEPTANCE.md).

Controlled Better Auth HTTP and refresh tests cover valid and rejected state binding, encrypted storage, credential expiry, rotation, and disabled browser token endpoints. External OAuth consent, setup proposal publication, and indexed live workspace use have separate evidence.

Controlled authorization tests cover mismatched accounts, provider denial, ownership transfer, reconnects, and revocation between requests.

The repository list shows the current GitHub user ID and verified invitations. A provider outage shows an availability message and withholds offers until a successful refresh. Only the Owner sees the roster and pending invitations. Open live repository pages revalidate on focus, browser history restoration and once a minute while visible. A displayed page can lag a role change until revalidation. Mutations always check current access on the server.

Live workspace commands use a session reference tied to the signed-in account, session, repository ID and connection version. The server checks it against the same access grant used for the command. Previously loaded invitations, credential forms, setup and index requests cannot act on the replacement connection. An open setup PR on GitHub can still appear with its original base and proposed revision. Disconnecting does not withdraw a GitHub PR.

## Affected files

- [Email configuration](../../../packages/server/src/config.ts) and [email handler](../../../packages/server/src/email-auth.ts).
- [Workspace controls](../../../apps/web/src/app/app/workspace-access.tsx), [access refresh](../../../apps/web/src/app/app/refresh-workspace-access.tsx) and [command endpoint](../../../apps/web/src/app/api/workspace-access/route.ts).

- [SPEC.md](../../../SPEC.md) — cited requirements.
- [SYSTEM.md](../../architecture/SYSTEM.md) and [GITHUB_CONTRACT.md](../../architecture/GITHUB_CONTRACT.md) — authority boundaries.
- [Server access and sessions](../../../packages/server/src/runtime.ts) and [integration tests](../../../packages/server/src/runtime.test.ts).
- [GitHub App auth](../../../packages/server/src/github-app-auth.ts), [account token storage](../../../packages/server/src/github-app-auth-tokens.ts), and [controlled auth tests](../../../packages/server/src/github-app-auth.test.ts).
- [Current GitHub authorization](../../../packages/server/src/github-live-access.ts) and [controlled authorization tests](../../../packages/server/src/github-live-access.test.ts).
- [Verified local connections](../../../packages/server/src/github-live-onboarding.ts) and [connection route](../../../apps/web/src/app/api/github/connections/route.ts).
- [Runtime configuration](../../../packages/server/src/config.ts), [unseeded live migration](../../../scripts/live-migrate.ts), and [local and live setup](../../workflows/LOCAL_SETUP.md).
- [Sign-in page](../../../apps/web/src/app/login/page.tsx), [GitHub authorization request](../../../apps/web/src/app/login/github-sign-in-request.ts), and [entry surface tests](../../../apps/web/src/app/entry-surfaces.test.tsx).
