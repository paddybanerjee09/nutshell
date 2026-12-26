---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: account-landing
task_state: ready_for_review
task_revision: 185
repository_id: 1467144605
branch: feature/account-landing
base_branch: main
pr_number: 36
pr_url: https://github.com/paddybanerjee09/nutshell/pull/36
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Extend the signed-out Nutshell homepage with product information, an About section and direct account actions. Keep the existing signup and sign-in flows, original branding and private repository boundaries.

## Decision

Use public product documentation for the interactive guide. Keep example projects exclusive to the local alpha build. The lead owns the application integration, memory, tests and Git. Review desktop and mobile navigation on the real HTTPS service.

## Consequences

PR #36 contains the account landing page and verified account destinations. The production build, focused lint, web types, 67 tests, Edge and Chrome checks passed. Review the exact final head and trusted source check before any authorized merge. Keep the task active until GitHub confirms a matching merge and guarded cleanup.

## Affected files

- [Homepage](../apps/web/src/app/page.tsx) and [entry tests](../apps/web/src/app/entry-surfaces.test.tsx)
- [Product overview](product/OVERVIEW.md), [UI guide](design/UI_GUIDE.md) and [acceptance evidence](runs/ACCEPTANCE.md)
