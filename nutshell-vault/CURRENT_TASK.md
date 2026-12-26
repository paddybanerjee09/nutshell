---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: rc-entry-isolation
task_state: ready_for_review
task_revision: 169
repository_id: 1467144605
branch: feature/rc-entry-isolation
base_branch: main
pr_number: 33
pr_url: https://github.com/paddybanerjee09/nutshell/pull/33
last_verified_head: d53aa4ea9b6225787f6a6ca34f56dc4bc8a6742d
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Isolate alpha demos and persona entry from real accounts, including direct requests and invalid configuration. Preserve explicit local test scenarios and existing databases. No deployment, public preview, external delivery or product GitHub authorization.

## Decision

The lead owns entry, API boundaries, integration and memory. Delegates cover direct request tests, the offline account preview and an isolated PostgreSQL test instance. [Approved identity and access](decisions/2026-12-25-account-and-workspace-access.md) precede separate account implementation.

## Consequences

[PR #33](https://github.com/paddybanerjee09/nutshell/pull/33) covers fixture API denials and separate web builds. The approved workflow policy restored trusted validation. The account build passed focused checks and two Firefox sessions. The complete alpha regression passed with 448 tests and worker recovery. Product GitHub acceptance remains unverified. Verify the final source check and merge, then compare the exact canonical task before cleanup. [Private integration review](decisions/2026-12-25-private-integration-review.md) records the approved callback and mail setup for later work.

## Affected files

- [Entry page](../apps/web/src/app/page.tsx) and [entry checks](../apps/web/src/app/entry-surfaces.test.tsx)
- [Read guard](../apps/web/src/app/api/fixture-read.ts) and [direct request tests](../apps/web/src/app/api/fixture-isolation.test.ts)
- [Account context](features/auth-permissions/CONTEXT.md) and [acceptance ledger](runs/ACCEPTANCE.md)
