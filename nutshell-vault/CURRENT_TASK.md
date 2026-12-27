---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: provider-onboarding
task_state: ready_for_review
task_revision: 268
repository_id: 1467144605
branch: feature/provider-onboarding
base_branch: main
pr_number: 54
pr_url: https://github.com/paddybanerjee09/nutshell/pull/54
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

PR #54 adds protected Google client setup alongside GitHub and SMTP. All 70 focused tests passed. Trusted Edge HTTPS and synthetic Edge and Firefox journeys passed. Provider selection, live authorization and real inbox delivery await owner action. Verify the final PR head and trusted checks before merging. After confirmation perform the guarded cleanup. No deployment.

## Affected files

- [Private provider setup](runs/PRIVATE_RELEASE.md), [account policy](decisions/2026-12-26-account-sign-in.md), [acceptance](runs/ACCEPTANCE.md)
