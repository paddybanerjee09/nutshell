---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: connected-editing
task_state: in_progress
task_revision: 214
repository_id: 1467144605
branch: feature/connected-editing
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

Bring private Markdown drafts, review and revision-bound pull request proposals to connected workspaces. Preserve canonical history and the separate fixture workflow.

## Decision

Require a current contributor grant and GitHub write access. Enforce exact draft, source, base and branch versions. Keep real product writes deferred. Use controlled provider tests and the existing private app. The lead owns the runtime boundary, schema, integration and sole task record.

## Consequences

Verified canonical idle revision 213 after PR #42, authenticated repository, clean checkout and new feature branch. Inspect the existing editor and proposal service, integrate checked GitHub requests and verify conflicts and draft privacy.

## Affected files

- [Editor](features/workspace-editor/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
