---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: workspace-access
task_state: ready_for_review
task_revision: 190
repository_id: 1467144605
branch: feature/workspace-access
base_branch: main
pr_number: 37
pr_url: https://github.com/paddybanerjee09/nutshell/pull/37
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

PR #37 implements the fixed role policy, migration 0016, active identity checks, Owner bootstrap, invitations, removal and transfer. All 525 tests, lint, types, the production build, two-account Firefox checks and backup restore passed. The ordinary app resumed with trusted HTTPS. GitHub product calls were controlled. Check the final PR head and trusted source status before authorized integration. Keep this task active until the matching merge is confirmed.

## Affected files

- [Access context](features/auth-permissions/CONTEXT.md), [approved account rules](decisions/2026-12-25-account-and-workspace-access.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
