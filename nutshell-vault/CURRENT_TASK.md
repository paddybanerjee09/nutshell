---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: rc-entry-isolation
task_state: in_progress
task_revision: 166
repository_id: 1467144605
branch: feature/rc-entry-isolation
base_branch: main
pr_number: null
pr_url: null
last_verified_head: null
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

Source preflight passed on main at idle revision 164. Seven fixture read handlers now check the mode before service access. The API and entry run passed 175 tests. Product GitHub acceptance remains unverified. Next, bind the draft PR and isolate the synthetic preview and persona chooser from ordinary builds.

## Affected files

- [Entry page](../apps/web/src/app/page.tsx) and [entry checks](../apps/web/src/app/entry-surfaces.test.tsx)
- [Read guard](../apps/web/src/app/api/fixture-read.ts) and [direct request tests](../apps/web/src/app/api/fixture-isolation.test.ts)
- [Account context](features/auth-permissions/CONTEXT.md) and [acceptance ledger](runs/ACCEPTANCE.md)
