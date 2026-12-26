---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: task-notifications
task_state: ready_for_review
task_revision: 208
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

Added task events, worker delivery, reminder scheduling, recipient settings, inbox navigation and private mail links. The 61-test server run, focused web tests, lint, both TypeScript projects, vault, optimized build and controlled signed-in and signed-out Firefox journeys passed. No external email or product GitHub access. Check source gates, then merge only the verified head and confirm the exact cleanup.

## Affected files

- [Shared tasks](features/tasks-notes/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
