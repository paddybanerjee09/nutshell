---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: workspace-access
task_state: in_progress
task_revision: 187
repository_id: 1467144605
branch: feature/workspace-access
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

Implement independent workspace roles, administrator bootstrap, seven-day invitations, removal, role changes and accepted ownership transfers for connected repositories. Require GitHub read access and matching membership at each boundary.

## Decision

Use the approved fixed roles and stable GitHub identities. The lead integrates shared types, policy, runtime, tests and vault updates. Delegates own membership persistence, onboarding and web controls. Use controlled providers only. No external invitations.

## Consequences

PR #36 merged and the canonical cleanup was verified. The source preflight passed. Implement the access policy, test invitation and transfer boundaries, then verify the integrated account journey.

## Affected files

- [Access context](features/auth-permissions/CONTEXT.md), [approved account rules](decisions/2026-12-25-account-and-workspace-access.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
