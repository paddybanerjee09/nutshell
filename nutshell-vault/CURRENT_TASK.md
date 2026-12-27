---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: private-app-registration
task_state: in_progress
task_revision: 270
repository_id: 1467144605
branch: feature/private-app-registration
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

GitHub rejected the loopback webhook URL in the private GitHub App registration form. Keep manual sync, trusted browser callbacks and the undeployed app.

## Decision

Lead owns manifest, focused tests and documentation. Independent review may check the documented registration contract. Do not publish an endpoint, change DNS, register an App or replace credentials.

## Consequences

Source access and branch preflight passed. Open the feature PR, verify registration output for both owner types and refresh only the idle local setup listener. Live registration remains with the owner.

## Affected files

- [Private setup](runs/PRIVATE_RELEASE.md), [provider decision](decisions/2026-12-26-private-provider-owners.md), [acceptance](runs/ACCEPTANCE.md)
