---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: repository-messaging
task_state: ready_for_review
task_revision: 212
repository_id: 1467144605
branch: feature/repository-messaging
base_branch: main
pr_number: 42
pr_url: https://github.com/paddybanerjee09/nutshell/pull/42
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

PR #42 implements the board, direct conversations and private groups. Passed 22 focused service and boundary tests, 27 UI tests, lint, types, vault, optimized build and the installed CLI and three-account Firefox journey with backup restore. Only controlled GitHub identities were used. Verify the final head and trusted status, then confirm merge and guarded cleanup.

## Affected files

- [Workspace access](features/auth-permissions/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
