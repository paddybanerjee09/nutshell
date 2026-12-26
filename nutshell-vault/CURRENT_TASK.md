---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: agent-visual-history
task_state: pr_open
task_revision: 195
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

The controlled browser journey verified two indexed calendar layouts, pending image isolation, the nonvisual reminder change and Product Map comparison in an optimized build. A CLI regression now checks both the coverage error and the missing-image warning. Repeat the journey with the latest offline package, setup preview, removal checks and restore, then confirm the full quality gates. Live GitHub product testing remains deferred.

## Affected files

- [Product history](features/product-history/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
