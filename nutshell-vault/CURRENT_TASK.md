---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: account-sign-in
task_state: pr_open
task_revision: 259
repository_id: 1467144605
branch: feature/account-sign-in
base_branch: main
pr_number: 52
pr_url: https://github.com/paddybanerjee09/nutshell/pull/52
last_verified_head: null
lead_agent: Codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Replace typed email codes with Better Auth email and password, Google and GitHub. Verify addresses and reset passwords by link. Keep GitHub repository proof separate and require proof of both identities for linking.

## Decision

The lead integrates configuration, sessions, mail, browser tests and shared decisions. Delegates own Better Auth boundaries, account email and sign-in UI. Preserve account and repository data. Remove all active email code paths.

## Consequences

Source access and branch preflight passed. PR #52 is open. Verify changes locally and record the tested head. Keep the app undeployed.

## Affected files

- [Account permissions](features/auth-permissions/CONTEXT.md), [private review](runs/PRIVATE_RELEASE.md) and [acceptance](runs/ACCEPTANCE.md)
