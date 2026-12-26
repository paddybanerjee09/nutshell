---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: visual-history-continuity
task_state: pr_open
task_revision: 243
repository_id: 1467144605
branch: feature/visual-history-continuity
base_branch: main
pr_number: 49
pr_url: https://github.com/paddybanerjee09/nutshell/pull/49
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Preserve private visual comparisons when multiple changes reach the default branch between observations. Keep Product Map preview reads lightweight and permission checked. Let Owners compare a pending visual change on an exact PR head with the current accepted baseline.

## Decision

Use verified first-parent ancestry and the existing connection, projection and image authorization. Do not publish interim states as the current workspace. The lead owns projection, publication, private review service and integration. Delegates own adapter traversal, private previews and controlled browser evidence.

## Consequences

Draft PR #49 has passing isolated checks for projection and provider traversal. Verify the complete worker, private previews, an exact PR comparison, and recovery on isolated infrastructure. No deployment or use of live customer credentials.

## Affected files

- [Sync](features/github-sync/CONTEXT.md), [visual history](features/product-history/CONTEXT.md), [acceptance](runs/ACCEPTANCE.md)
- [Worker](../packages/server/src/github-live-sync.ts) and [provider](../packages/server/src/github-app-repository.ts)
