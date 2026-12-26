---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: github-reconciliation
task_state: pr_open
task_revision: 238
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

Draft PR #48 has owner recovery, organization registration, source path support and CLI 0.3.0. The isolated browser confirmed that an unrecorded calendar edit removes its preview and preserves both historical images. Verification is running for a later imported image and a restored backup. Recheck the final suite and GitHub gates. Owner registration and SMTP credentials are still absent.

## Affected files

- [GitHub sync](features/github-sync/CONTEXT.md), [history](features/product-history/CONTEXT.md) and [acceptance](runs/ACCEPTANCE.md)
- [Private setup](../scripts/provider-setup.ts), [GitHub sync](../packages/server/src/github-live-sync.ts) and [CLI](../packages/cli/src/main.ts)
