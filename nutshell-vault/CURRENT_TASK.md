---
id: control-current-task
date: "2026-12-25"
status: active
tags: [control, task, pull-requests]
task_id: account-controls
task_state: in_progress
task_revision: 202
repository_id: 1467144605
branch: feature/account-controls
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

Give real-account users a profile, a verified address, control of active sessions and a safe way to unlink GitHub. Keep independent sign-in and workspace authorization separate.

## Decision

Use the local mail viewer for verification. Require current GitHub proof before linked identity changes. Protect the last login and workspace ownership, prevent account merging and recheck session ownership for every action. No external email or GitHub installation changes. The lead owns integration, contracts, migrations, acceptance evidence and the sole source task.

## Consequences

Confirmed the verified main branch, idle revision 201 and source authority. Build and exercise controls in the email and linked review journeys. Check conflicting identities, replay, session expiry and ownership before review.

## Affected files

- [Account settings](features/auth-permissions/CONTEXT.md) and [GitHub contract](architecture/GITHUB_CONTRACT.md)
- [Server runtime](../packages/server/src/runtime.ts) and [acceptance ledger](runs/ACCEPTANCE.md)
