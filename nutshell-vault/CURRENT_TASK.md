---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: product-experience
task_state: ready_for_review
task_revision: 264
repository_id: 1467144605
branch: feature/product-experience
base_branch: main
pr_number: 53
pr_url: https://github.com/paddybanerjee09/nutshell/pull/53
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Redesign the full Nutshell experience with lighter charcoal and violet surfaces, clearer navigation and transparent PNG branding from favicon through the workspace. Preserve all confirmed access and workflow boundaries.

## Decision

Lead owns shared system, landing page, account experience, branding, docs and integration. Delegates own scoped repository, collaboration and workspace surfaces. Verify keyboard and narrow layouts and preserve existing functionality. No deployment.

## Consequences

PR #53 includes transparent PNG exports, lighter navigation and redesigned entry, settings, repository, document, history and collaboration screens. Local checks passed across 119 test files, the controlled connected browser, isolated restore, compact keyboard navigation and the trusted HTTPS app. The two live-only route cases skip their local-alpha parameter. Verify the final PR head and trusted checks before merging. After confirmation perform the guarded cleanup. No deployment.

## Affected files

- [UI guidance](design/UI_GUIDE.md), [brand](design/BRAND.md) and [acceptance](runs/ACCEPTANCE.md)
