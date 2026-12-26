---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: agent-mapping
task_state: in_progress
task_revision: 222
repository_id: 1467144605
branch: feature/agent-mapping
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

Give an authorized coding session a bounded first mapping pass and a verifiable starting point for baseline capture in an existing checkout. Keep unaccepted uploads distinct from indexed history and manageable by the Owner.

## Decision

Use the installed CLI and reviewed setup, no automatic runner or external analysis. Suggest only observed paths, let the coding agent verify entities and mappings, and surface omissions. Keep private image retention manual and explicit.

## Consequences

Source preflight and PR #44 cleanup verified. Implement the initial mapping workflow, verify from a separate checkout, and test incomplete access and abandoned evidence handling.

## Affected files

- [Product history](features/product-history/CONTEXT.md) and [memory vault](features/memory-vault/CONTEXT.md)
- [CLI](../packages/cli/src/main.ts) and [acceptance](runs/ACCEPTANCE.md)
