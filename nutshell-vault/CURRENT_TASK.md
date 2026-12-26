---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: release-review
task_state: pr_open
task_revision: 228
repository_id: 1467144605
branch: feature/release-review
base_branch: main
pr_number: 46
pr_url: https://github.com/paddybanerjee09/nutshell/pull/46
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Verify a private real-account release candidate. Make worker health and interrupted work observable and reproducible. Document startup, data protection, recovery, verified journeys and external release blockers.

## Decision

Keep app, database and captured mail on loopback. Exercise browser and recovery checks only with isolated data and controlled providers. Use the existing certificate for the ordinary app. Never open ingress, opt into external mail, grant GitHub App permissions or publish the package.

## Consequences

PR #46 passed clean-source production signup, controlled team and recovery checks. The complete run found a stale installation suspension assertion. Both affected suites now pass with stricter notice retirement checks and three pages of timeline data. Rerun all gates and verify the ordinary account service in separate Windows browsers before review. External testing remains deferred.

## Affected files

- [Local setup](workflows/LOCAL_SETUP.md) and [acceptance](runs/ACCEPTANCE.md)
- [Review launcher](../scripts/review.ts) and [worker](../apps/worker/src/review.ts)
