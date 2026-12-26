---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: live-providers
task_state: ready_for_review
task_revision: 234
repository_id: 1467144605
branch: feature/live-providers
base_branch: main
pr_number: 47
pr_url: https://github.com/paddybanerjee09/nutshell/pull/47
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Enable genuine GitHub App registration, connection and external delivery of sign-in codes, address verification and task mail during private review.

## Decision

Keep credential setup private and separate from source development. Use the existing GitHub App and workspace authorization paths. Keep isolated local capture available. Prevent unverified local identities and test queues from being used for external delivery. No deployment, public receiver or paid infrastructure.

## Consequences

PR #47 passed local transport and browser tests, TypeScript, lint, clean optimized build, isolated provider startup and vault checks. The private setup page awaits owner registration and the sender's SMTP settings. No live installation, repository read, SMTP acceptance or receipt has been verified. Recheck GitHub source gates after the final evidence commit. Keep this task until a confirmed authorized merge and guarded cleanup.

## Affected files

- [Local setup](workflows/LOCAL_SETUP.md), [account access](features/auth-permissions/CONTEXT.md), [task delivery](features/tasks-notes/CONTEXT.md) and [acceptance](runs/ACCEPTANCE.md)
- [Launcher](../scripts/review.ts) and [server](../packages/server/src/runtime.ts)
