---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: rc-email-accounts
task_state: in_progress
task_revision: 172
repository_id: 1467144605
branch: feature/rc-email-accounts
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

Support independent email signup and returning sign-in using Better Auth codes on a private machine. Capture mail for key-protected local review. Never use fixtures, send email externally, or grant a workspace on signup.

## Decision

The lead owns configuration, runtime integration, local HTTPS startup, memory and browser verification. Delegates own separate email plugin, mail viewer and entry UI files. Follow the [approved account flow](decisions/2026-12-25-account-and-workspace-access.md) and [private review boundary](decisions/2026-12-25-private-integration-review.md).

## Consequences

Preflight passed on the clean base after PR #33. Six local viewer tests passed. Next, open the draft, integrate the email handler and UI, then exercise private HTTPS with a separate PostgreSQL cluster. Product App credentials and external delivery remain unavailable.

## Affected files

- [Account context](features/auth-permissions/CONTEXT.md) and [runtime](../packages/server/src/runtime.ts)
- [Local setup](workflows/LOCAL_SETUP.md) and [acceptance ledger](runs/ACCEPTANCE.md)
