---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: connected-editing
task_state: pr_open
task_revision: 215
repository_id: 1467144605
branch: feature/connected-editing
base_branch: main
pr_number: 43
pr_url: https://github.com/paddybanerjee09/nutshell/pull/43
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

Opened #43 after five tests covering connected requests and fixture regressions with migration 0024. Integrate scoped access, storage, review dialog and provider operations. Verify two controlled users, a lost reply and exact GitHub branch conflicts.

## Affected files

- [Editor](features/workspace-editor/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
