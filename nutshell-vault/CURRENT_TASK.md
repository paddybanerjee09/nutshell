---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: task-notifications
task_state: pr_open
task_revision: 207
repository_id: 1467144605
branch: feature/task-notifications
base_branch: main
pr_number: 41
pr_url: https://github.com/paddybanerjee09/nutshell/pull/41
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

PR #41 adds the contract, migration and durable delivery lifecycle. Four focused tests passed using the isolated test cluster. Integrate transactional task events, the private inbox, worker checks and local email capture, then exercise retries, stale recipients and access loss.

## Affected files

- [Shared tasks](features/tasks-notes/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
