---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: provider-onboarding
task_state: in_progress
task_revision: 266
repository_id: 1467144605
branch: feature/provider-onboarding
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

Prepare genuine Google and GitHub sign-in and external mail on private HTTPS. Reduce owner steps by adding Google OAuth settings to the protected setup flow. Keep all live consent, repository selection and credentials with the owner.

## Decision

Lead owns setup handling, activation, integration and documentation. Delegates may work on scoped setup UI and validation. Check readiness without external writes, real messages or a deployment. Keep the local inbox and real provider accounts isolated.

## Consequences

Source access and branch preflight passed. Open the feature PR, verify changes locally and record the tested head. Keep the app undeployed.

## Affected files

- [Private provider setup](runs/PRIVATE_RELEASE.md), [account policy](decisions/2026-12-26-account-sign-in.md), [acceptance](runs/ACCEPTANCE.md)
