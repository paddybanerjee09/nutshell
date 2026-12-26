---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: rc-linked-identities
task_state: ready_for_review
task_revision: 181
repository_id: 1467144605
branch: feature/rc-linked-identities
base_branch: main
pr_number: 35
pr_url: https://github.com/paddybanerjee09/nutshell/pull/35
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Connect an independent Nutshell account to a GitHub identity with explicit confirmation. Require fresh provider sign-in for repository access on each email session. Support first sign-in and account collisions without silently granting membership.

## Decision

Use the [approved flow](decisions/2026-12-25-account-and-workspace-access.md) and controlled GitHub responses only. Keep the email-only viewer and the existing GitHub runtime usable. The lead owns schema, runtime integration, task, checks and Git.

## Consequences

PR #35 is open. Lint, type checks, 72 tests, the production build and controlled desktop and narrow Firefox linking passed. Ordinary email review restarted and passed fresh browser checks. Confirm final source status and merge authorization before merging. Verify the exact merge before guarded cleanup. Genuine provider use remains deferred.

## Affected files

- [Account context](features/auth-permissions/CONTEXT.md), [runtime](../packages/server/src/runtime.ts) and [schema](../packages/server/src/schema.ts)
- [GitHub contract](architecture/GITHUB_CONTRACT.md) and [acceptance evidence](runs/ACCEPTANCE.md)
