---
id: control-current-task
date: "2026-12-27"
status: active
tags: [control, task, pull-requests]
task_id: hosted-deployment
task_state: ready_for_review
task_revision: 279
repository_id: 1467144605
branch: feature/hosted-deployment
base_branch: main
pr_number: 56
pr_url: https://github.com/paddybanerjee09/nutshell/pull/56
last_verified_head: 897f10863cba78e7a73df9f66688365c1e6d5a75
lead_agent: codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Prepare and test a private deployment kit for Nutshell and close hosted access, mail and upload gaps. Preserve local review. No provisioning, production connections, real delivery, DNS changes or launch.

## Decision

Keep enrollment closed by default. Require a matching release and database before enrollment changes. Require a verified off-site archive pair, restricted HTTPS and a separate operator decision before public launch.

## Consequences

Draft #56 passed on 897f108, including source checks after the archive follow-up. The new enrollment guard passed 12 deployment tests. Eleven source task tests, lint and TypeScript passed. Verify the final bundle and PR checks, merge the authorized head, then confirm the matching one-file cleanup. ARM systemd, off-site recovery and live providers still need owner setup.

## Affected files

- Hosted server, worker, web and CLI paths and tests
- Deployment scripts, configuration and operations documentation
- [Acceptance ledger](runs/ACCEPTANCE.md) and [source workflow](workflows/GIT_WORKFLOW.md)
