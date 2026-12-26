---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: agent-visual-history
task_state: ready_for_review
task_revision: 196
repository_id: 1467144605
branch: feature/agent-visual-history
base_branch: main
pr_number: 38
pr_url: https://github.com/paddybanerjee09/nutshell/pull/38
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Build agent-maintained visual history linked to Product Map for connected repositories. Preserve the existing fixture workflow and keep all review traffic private.

## Decision

Use an installable, in-session CLI with local capture and import. Keep only portable metadata in Git. Separate pending uploads from accepted history and verify implementation content at indexing. Recheck access per read. No package publication, external delivery or connected repository writes. The lead integrates contracts, provenance, indexing, tests and vault evidence.

## Consequences

The installed CLI, linked app, worker, two browser accounts and restored database passed the controlled visual journey. The CLI regression passed after checking both diagnostics. Verified lint, types and optimized build. Record the final tested commit in PR #38, recheck GitHub and verify the merge before resetting this task. Live product GitHub testing remains deferred.

## Affected files

- [Product history](features/product-history/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
