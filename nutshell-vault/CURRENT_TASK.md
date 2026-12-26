---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: github-reconciliation
task_state: ready_for_review
task_revision: 239
repository_id: 1467144605
branch: feature/github-reconciliation
base_branch: main
pr_number: 48
pr_url: https://github.com/paddybanerjee09/nutshell/pull/48
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Keep private GitHub workspaces and their Product Map accurate through manual sync, including organization-owned installations, reinstallations, dynamic routes and source changes without agent upkeep.

## Decision

Use existing App, repository and asset authorization. Keep source paths separate from vault paths, require deliberate Owner recovery after reinstall and preserve historical evidence. The lead integrates visual freshness, CLI and verification. Delegates own source path handling, installation recovery and private registration. No public receiver, deployment or product-side remote writes.

## Consequences

PR #48 passed the full serial rerun, types, lint, optimized build, offline CLI, private restore, real browser and controlled provider journeys. Recheck the trusted GitHub status on the final head. Real GitHub consent, installation, repository activity, SMTP acceptance and receipt still need the account owner. Preserve the active task through merge and guard its one-file cleanup.

## Affected files

- [GitHub sync](features/github-sync/CONTEXT.md), [history](features/product-history/CONTEXT.md) and [acceptance](runs/ACCEPTANCE.md)
- [Private setup](../scripts/provider-setup.ts), [GitHub sync](../packages/server/src/github-live-sync.ts) and [CLI](../packages/cli/src/main.ts)
