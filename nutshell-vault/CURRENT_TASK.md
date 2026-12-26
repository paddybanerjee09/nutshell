---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: repository-lifecycle
task_state: in_progress
task_revision: 218
repository_id: 1467144605
branch: feature/repository-lifecycle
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

Let the current Owner disconnect a repository and explicitly reconnect it after verified GitHub approval. Keep prior access, invitations, data and jobs isolated across connections.

## Decision

Use a confirmed Owner operation and require the same linked Owner with repository administration on reconnect. Preserve old records without replaying old grants or altering GitHub. A changed repository identity must fail closed. The lead owns shared contracts, integration and the task record.

## Consequences

Verified main idle revision 217 after PR #43, authorization, checkout and feature branch. Existing revocation advances epochs. The current connect path rejects inactive installations and associations. Implement deliberate re-entry and verify stale requests, revoked grants and isolation.

## Affected files

- [GitHub sync](features/github-sync/CONTEXT.md) and [workspace access](features/auth-permissions/CONTEXT.md)
- [Runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
