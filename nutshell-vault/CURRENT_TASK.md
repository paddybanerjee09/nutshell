---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: connected-work
task_state: ready_for_review
task_revision: 200
repository_id: 1467144605
branch: feature/connected-work
base_branch: main
pr_number: 39
pr_url: https://github.com/paddybanerjee09/nutshell/pull/39
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Bring shared tasks and structured team notes into connected workspaces. Enforce the approved action matrix independently of GitHub write permission and keep source development tracking separate.

## Decision

Use the existing task and note validation, editors and conflict recovery with a session-bound repository access check. Partition connected rows by connection epoch. Recheck assignment targets and deny ineligible operations server-side. The lead owns integration, the database schema, access guard, migration, controlled browser journey and vault evidence. No external messages or provider changes.

## Consequences

Browser verification passed assignment across two sessions, direct links, concurrent edits, role downgrade in a second open tab and denial after removal. Focused PostgreSQL, HTTP and UI tests, lint, type checks and the optimized build passed. Record the tested head on PR #39 and confirm GitHub merge and one-file cleanup. Live provider acceptance is deferred.

## Affected files

- [Team work](features/tasks-notes/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
