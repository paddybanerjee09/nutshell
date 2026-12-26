---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: release-review
task_state: in_progress
task_revision: 226
repository_id: 1467144605
branch: feature/release-review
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

Verify a private real-account release candidate. Make worker health and interrupted work observable and reproducible. Document startup, data protection, recovery, verified journeys and external release blockers.

## Decision

Keep app, database and captured mail on loopback. Exercise browser and recovery checks only with isolated data and controlled providers. Use the existing certificate for the ordinary app. Never open ingress, opt into external mail, grant GitHub App permissions or publish the package.

## Consequences

Main is clean after PR #45. Verify startup and worker readiness, pending work across restart, controlled journeys, independent browser access and the full local quality gates. Preserve the live provider boundary and record specific release limitations.

## Affected files

- [Local setup](workflows/LOCAL_SETUP.md) and [acceptance](runs/ACCEPTANCE.md)
- [Review launcher](../scripts/review.ts) and [worker](../apps/worker/src/review.ts)
