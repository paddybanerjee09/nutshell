---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: private-app-registration
task_state: ready_for_review
task_revision: 272
repository_id: 1467144605
branch: feature/private-app-registration
base_branch: main
pr_number: 55
pr_url: https://github.com/paddybanerjee09/nutshell/pull/55
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

GitHub rejected the loopback webhook URL in the private GitHub App registration form. Keep manual sync, trusted browser callbacks and the undeployed app.

## Decision

Lead owns manifest, focused tests and documentation. Independent review may check the documented registration contract. Do not publish an endpoint, change DNS, register an App or replace credentials.

## Consequences

PR #55 removes webhook and event fields for private manual sync. Three regression checks reproduced the prior bug. All 22 scoped tests, typechecks and scoped lint passed. Edge and Firefox verified submissions for both owner types with local interception. The setup listener was refreshed with the existing provider settings preserved. Actual registration remains unverified. Verify the final PR head and trusted checks before merging. After confirmation perform the guarded cleanup. No deployment.

## Affected files

- [Private setup](runs/PRIVATE_RELEASE.md), [provider decision](decisions/2026-12-26-private-provider-owners.md), [acceptance](runs/ACCEPTANCE.md)
