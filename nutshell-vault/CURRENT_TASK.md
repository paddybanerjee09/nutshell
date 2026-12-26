---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: repository-messaging
task_state: in_progress
task_revision: 210
repository_id: 1467144605
branch: feature/repository-messaging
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

Provide a shared repository conversation, one-to-one messages and private groups with current access checks, live refresh, unread state and reconnect recovery.

## Decision

Use plain text, participant-only direct messages and explicit group invitations. Keep private history bounded to the current participation. Only moderators can remove other posts on the shared board. No conversation email, attachments, external delivery or new listeners. The lead owns the contract, schema, web endpoints, verification and sole task file.

## Consequences

Verified PR #41 cleanup at 56d18a6 and the idle revision. Source preflight confirmed repository, main, identity, push access and no open PRs. Add scoped messaging contracts and storage, then verify conversation access across three controlled accounts and two repositories.

## Affected files

- [Workspace access](features/auth-permissions/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
