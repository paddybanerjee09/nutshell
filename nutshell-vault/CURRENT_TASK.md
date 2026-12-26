---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: task-notifications
task_state: in_progress
task_revision: 206
repository_id: 1467144605
branch: feature/task-notifications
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

Provide persistent repository task alerts, authorized deep links and private email delivery for eligible workspace members.

## Decision

Queue changes with their task transaction. Recheck authorization before disclosure or delivery. Use account time zones for calendar reminders and a local-only mail adapter. No external delivery, other communication alerts or new listeners. The lead owns integration, contracts, migrations, acceptance evidence and the sole source task.

## Consequences

Verified PR #40 and guarded cleanup d408a03. Preflight confirmed the source repository, main, idle revision 205, identity, permission and no competing PR. Define the notification contract and delivery lifecycle, then verify assignment, reassignment, changed dates, completion and revocation in isolated tests.

## Affected files

- [Shared tasks](features/tasks-notes/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
