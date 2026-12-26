---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: workspace-work-search
task_state: in_progress
task_revision: 246
repository_id: 1467144605
branch: feature/workspace-work-search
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

Make older tasks and team notes reachable in large workspaces. Existing lists stop at 200 tasks or 50 notes and task filters only see the first page.

## Decision

Search and filter within the authorized connection on the server. Use bounded pages, preserve notification destinations and protect unsaved work. The lead owns the API routes, shared contracts, schema indexes and integration. Delegates own service queries, workspace interaction and the controlled browser journey.

## Consequences

Verified PR #49 merge and one-file cleanup on main, authentication, empty open PR list and branch push preflight. Verify queries, roles, filters, deep links, recovery and private browser behavior. Keep Nutshell undeployed. Open a draft after the first verified slice.

## Affected files

- [Tasks and notes](features/tasks-notes/CONTEXT.md) and [acceptance](runs/ACCEPTANCE.md)
- [Task service](../packages/server/src/team-tasks.ts) and [note service](../packages/server/src/team-notes.ts)
