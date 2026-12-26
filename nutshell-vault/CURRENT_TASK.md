---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: workspace-work-search
task_state: ready_for_review
task_revision: 249
repository_id: 1467144605
branch: feature/workspace-work-search
base_branch: main
pr_number: 50
pr_url: https://github.com/paddybanerjee09/nutshell/pull/50
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Make older tasks and team notes reachable in large workspaces. The former limits of 200 tasks and 50 notes are now page sizes.

## Decision

Search and filter within the authorized connection on the server. Use bounded pages, preserve notification destinations and protect unsaved work. The lead owns the API routes, shared contracts, schema indexes and integration. Delegates own service queries, workspace interaction and the controlled browser journey.

## Consequences

PR #50 passed local build, lint, type checks, PostgreSQL, two controlled Firefox runs and restore. Verify the trusted source status and tested head before any authorized merge. Keep this task active until the merge and guarded cleanup are confirmed. No deployment, genuine product GitHub consent or external mail receipt.

## Affected files

- [Tasks and notes](features/tasks-notes/CONTEXT.md) and [acceptance](runs/ACCEPTANCE.md)
- [Task service](../packages/server/src/team-tasks.ts) and [note service](../packages/server/src/team-notes.ts)
