---
id: feature-github-sync
date: "2026-11-26"
status: active
tags: [feature, github, synchronization, provider]
---

## Context

The local fixture provider stores an immutable source tree and a default-branch head for each fixture repository. The separately supervised worker processes accepted fixture receipts and continues to serve the pg-boss health probe.

## Decision

Follow [R-08 integration](../../../SPEC.md#11-r-08-accounts-access-and-github-integration) and [R-09 durable sync](../../../SPEC.md#12-r-09-durable-synchronization-validation-and-media). Reuse domain services across providers and preserve explicit source revisions and error states.

The GitHub App transport fixes requests to GitHub.com, bounds response bodies and pagination, and reports typed provider errors. User actions retain user authority through success and failure. Installation credentials use repository and permission scopes for background reads and app-owned Checks.

The adapter verifies current user access for a stable repository and installation, reads managed blobs at immutable Git revisions, and targets the observed head of an open same-repository PR for Checks. Archived repositories retain authorized read access. Check results and branch enforcement are reported separately.

Source inventory accepts framework route parameters such as `src/app/(studio)/[id]/page.tsx` and `[[...slug]]`. Brackets match literally. The survey still excludes sensitive labels. Managed notes, record paths and writes keep their stricter path rules. The GitHub adapter uses object identities for ordinary source without downloading source bodies.

Pull validation compares exact base and head tree inventories, including path additions and removals, object changes, and file modes. It loads managed text through the existing bounded blob reader. The service checks coverage and semantic declarations against trusted base policy and passes both observed revisions to Check publication. GitHub's Check targets the head SHA. The adapter rechecks the base before posting. A connected service can supply its retained accepted records. Without that evidence, validation requires historical links to resolve in the immutable base.

Signed same-repository PR events enqueue the exact branch, base, and head on their active connection epoch. The worker loads retained semantic records for that epoch, applies trusted validation, and pins the connection during final Check publication. Closed, moved, fork, and merge queue candidates do not produce success. Retry lookup uses the exact app, head, and comparison-specific external identifier to recover a lost successful response. [GitHub Check runs](https://docs.github.com/en/rest/checks/runs).

The fixture webhook validates the configured raw-body HMAC and accepts default-branch push deliveries through the [receipt outbox](../../decisions/2026-11-26-fixture-receipt-outbox.md). The core projector validates the immutable tree and the authenticated snapshot API returns the published revision, provider head, and status.

Local alpha verification stops its first worker and keeps the optimized web process running. It stages a test fixture tree, sends a signed delivery, and observes its committed queue record with zero attempts. A new worker must publish that exact revision on its first attempt before browser verification starts.

The setup tree builder reads the immutable base, preserves tracked owner content, and appends one delimited instructions section to `AGENTS.md`. It generates missing vault and record files, refuses conflicting managed content, and validates the resulting tree with the same projector used by the worker.

[Fixture setup](../../decisions/2026-11-26-fixture-setup-proposals.md) requires an explicit configuration grant and uses a revision-bound proposal. The setup route sends the stored merge delivery to the signed ingress and reuses the same identity on retry.

The GitHub setup adapter prepares the same managed files, creates a GitHub branch with the user's grant, and commits with the expected branch head. It targets the verified default branch from a separate setup PR and reuses observed matching proposals after a retry.

The live repository overview reads current setup through the linked user's authority. It compares an existing marked PR with the expected file bytes and single-parent commit before reporting it. Creating a proposal requires an explicit same-origin request for the displayed revision. The repository page distinguishes config files observed on GitHub from a published Nutshell index.

In live mode the webhook verifies the GitHub App HMAC over the raw body and accepts only signed default-branch push candidates for the exact local association. The scoped worker confirms the repository identity, owner, current ref, and epoch, projects one immutable tree with the same validators used for fixtures, and commits receipt progress, new semantic records, and the snapshot pointer together. An invalid head preserves the last validated revision. Older jobs and interrupted attempts cannot regress the pointer.

The Nutshell Owner with current GitHub administrator and write access can request indexing of the provider-observed default revision from the repository overview. The durable job records whether it came from reconciliation or a signed webhook. Repeated requests for the same queued ref, epoch, and policy share one job. An already current revision needs no new job. The same worker verifies and publishes both sources.

Signed lifecycle receipts and their local access changes commit atomically. The service stores a digest of the normalized target to make redelivery idempotent and keep the raw webhook outside durable storage. GitHub can report a narrowing to selected repositories without enumerating removals. Nutshell records that delivery and relies on current provider verification for each repository when no removal IDs are present. [GitHub installation repository events](https://docs.github.com/en/webhooks/webhook-events-and-payloads#installation_repositories).

Simulated setup and Markdown proposals use the same changed-path validation with repository-scoped retained events. The simulated merge checks the proposed tree again. Pending setup proposals from the earlier policy can be refreshed on the same proposal after revalidation. Signed default-branch ingestion continues to validate the actual published tree.

[Migration 0025](../../../packages/server/migrations/0025_repository_lifecycle.sql) extends the connection audit to explicit disconnect and reconnect. When a GitHub repository or installation is disabled and its epoch changes, withdraw non-owner grants, pending offers, delegated upload credentials and pending task mail. Preserve the Owner binding for a deliberate reconnect. An inactive repository or installation denies access to that Owner as well. Prior data stays in the database under the original epoch.

[Repository discovery](../../../packages/server/src/github-live-onboarding.ts) offers an explicit reconnection only to the prior linked Owner when GitHub lists the same repository ID. An ordinary connection cannot reactivate a disabled association. Reconnection checks current repository administration and matching stable repository node and owner IDs. A renamed repository or replacement installation can qualify. A transfer does not. Restoring an installation disables its other attached repositories first. Each must reconnect separately. Stale confirmation or lost proof leaves the association unchanged.

Manual discovery also offers recovery when the installation ID changed without a revocation delivery. On confirmation the transaction disables the selected old association before switching installations. This withdraws previous grants and queued mail even if the local connection had still appeared active. A removal and full restoration between observations under an unchanged installation ID cannot be inferred.

The [connection controls](../../../apps/web/src/app/app/repository-connection.tsx) require a confirmation bound to the session, action, repository and epoch. Reconnect also binds the selected installation. The [connection endpoint](../../../apps/web/src/app/api/repos/%5BrepositoryId%5D/connection/route.ts) accepts only an explicit same-origin command. After a lost response, refresh discovery to check the outcome.

The [history planner](../../../packages/server/src/project-history.ts) validates a verified first-parent interval in chronological order. It retains separate projections for newly introduced changes and the tip. An implementation commit immediately followed by metadata on the same source tree can describe one change. A separate merge or different source state can interrupt continuity. An invalid tip yields no publishable batch.

For delayed sync the adapter follows at most 32 first-parent commits including the new tip. It first proves the previous index is on that path. It reuses identical managed blobs, limits earlier trees to 16 MiB of aggregate managed text and 400 additional distinct managed blobs, and never loads other parents as historical states. Unknown ancestry or exceeded limits breaks comparisons rather than publishing a partial interval. A provider outage retries. Under the existing publication lock, a changed index anchor requires retry unless another worker already published this tip. Only the last revision becomes current, atomically with its history.

Only intermediate events whose canonical declarations survive at the tip enter the accepted batch. A withdrawn record interrupts comparison for its entities without replacing the introducing revision of other records. Missing, over-budget or nonportable historical inventories cannot establish continuity. The current tree must still pass all checks.

## Consequences

The connected setup page shows proposed file contents before submission. The optional instruction upgrade requires an exact prior managed block and preserves surrounding text. Ambiguous or edited blocks stay untouched. A configured repository shows a copyable first mapping request with its verified repository ID and observed revision. A coding session can follow the same request in the managed instructions. No runner starts. The two previous managed versions must match exactly to qualify for an upgrade. Only an existing verified GitHub PR can retain a previous managed version. See [agent setup and capture](../product-history/CONTEXT.md) for the offline package and evidence workflow.

The local repository page shows awaiting merge, indexing, or confirmation of the exact indexed revision. Reader sessions can view the setup state. Source-development PRs, revision-linked history, and live GitHub App behavior have separate evidence.

Controlled transport, repository, and setup tests cover authority separation, immutable managed files, permission denial, archived access, exact-head Checks, branch rules, and idempotent proposal recovery. Real OAuth consent and disposable-repository operations remain separate gates.

## Affected files

- [GITHUB_CONTRACT.md](../../architecture/GITHUB_CONTRACT.md) — provider and record semantics.
- [Local execution decision](../../decisions/2026-11-26-local-alpha-execution.md).
- [Record projector](../../../packages/core/src/repo-snapshot.ts), [fixture synchronization](../../../packages/server/src/fixture-sync.ts), and [worker](../../../apps/worker/src/main.ts).
- [Setup tree builder](../../../packages/core/src/fixture-setup-tree.ts) and [owner-content regressions](../../../packages/core/src/fixture-setup-tree.test.ts).
- [Fixture onboarding service](../../../packages/server/src/fixture-onboarding.ts) and [local browser journey](../../../scripts/local-browser.ts).
- [Fixture webhook](../../../apps/web/src/app/api/github/webhook/route.ts) and [verification journey](../../../scripts/fixture-sync-verify.ts).
- [Worker-offline fixture](../../../scripts/fixture-worker-offline.ts) and [local verification supervisor](../../../scripts/alpha.ts).
- [GitHub App transport](../../../packages/server/src/github-app-transport.ts) and [controlled transport tests](../../../packages/server/src/github-app-transport.test.ts).
- [GitHub App adapter](../../../packages/server/src/github-app.ts), [repository and Check authority](../../../packages/server/src/github-app-repository.ts), and [GitHub setup proposals](../../../packages/server/src/github-app-setup.ts).
- [Live setup route](../../../apps/web/src/app/api/repos/%5BrepositoryId%5D/github-setup/route.ts) and [repository setup panel](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/github-setup.tsx).
- [Live push outbox and index](../../../packages/server/src/github-live-sync.ts), [persistence migration](../../../packages/server/migrations/0011_github_live_index.sql), and [configured worker](../../../apps/worker/src/main.ts).
- [Reconciliation route](../../../apps/web/src/app/api/repos/%5BrepositoryId%5D/github-index/route.ts) and [queue source migration](../../../packages/server/migrations/0012_github_index_reconciliation.sql).
- [Signed access revocation service](../../../packages/server/src/github-live-revocation.ts) and [receipt migration](../../../packages/server/migrations/0013_github_access_revocation.sql).
- [Pull request Check worker](../../../packages/server/src/github-live-checks.ts) and [durable Check receipts](../../../packages/server/migrations/0014_github_pull_check_delivery.sql).
- [Trusted change validator](../../../packages/core/src/repository-change-validation.ts), [GitHub Check orchestration](../../../packages/server/src/github-app-validation.ts), and [simulated proposal validation](../../../packages/server/src/fixture-change-validation.ts).
