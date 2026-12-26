---
id: control-current-task
date: "2026-12-26"
status: active
tags: [control, task, pull-requests]
task_id: personal-data-downloads
task_state: in_progress
task_revision: 251
repository_id: 1467144605
branch: feature/personal-data-downloads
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

Give people a portable copy of their own profile, created tasks and notes, and their own messages in a selected conversation. Keep the app local. Avoid disclosing credentials, other participants' private records or former workspace content.

## Decision

Separate account and workspace authority. Recheck current sessions, GitHub access and conversation participation for each bounded read. Use explicit download fields and a versioned JSON format. Keep exports off server storage. The lead owns contracts, HTTP routes, account service and integration. Delegates own workspace queries, UI and controlled browser verification.

## Consequences

Verified PR #50 merge, guarded cleanup and idle revision 250. Confirmed authentication, push preflight and no open source PRs. Next verify the contract and open the draft. No bulk erasure, retention changes, external delivery or deployment.

## Affected files

- [Account controls](features/auth-permissions/CONTEXT.md), [tasks and notes](features/tasks-notes/CONTEXT.md), [conversation access](features/messaging/CONTEXT.md)
- [Private review](runs/PRIVATE_RELEASE.md) and [acceptance](runs/ACCEPTANCE.md)
