---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: visual-history-continuity
task_state: in_progress
task_revision: 241
repository_id: 1467144605
branch: feature/visual-history-continuity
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

Preserve private visual comparisons when multiple changes reach the default branch between observations. Keep Product Map preview reads lightweight and permission checked.

## Decision

Use verified first-parent ancestry and the existing connection, projection and image authorization. Do not publish interim states as the current workspace. The lead owns projection, publication and integration. Delegates own adapter traversal, private thumbnails and controlled browser evidence.

## Consequences

PR #48 and its one-file reset are confirmed. Source access and draft PR preflight passed. Exercise delayed sync, gaps and recovery with isolated providers. No deployment or use of live customer credentials.

## Affected files

- [Sync](features/github-sync/CONTEXT.md), [visual history](features/product-history/CONTEXT.md), [acceptance](runs/ACCEPTANCE.md)
- [Worker](../packages/server/src/github-live-sync.ts) and [provider](../packages/server/src/github-app-repository.ts)
