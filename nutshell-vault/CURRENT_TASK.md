---
id: control-current-task
date: "2026-12-27"
status: active
tags: [control, task, pull-requests]
task_id: hosted-deployment
task_state: ready_for_review
task_revision: 278
repository_id: 1467144605
branch: feature/hosted-deployment
base_branch: main
pr_number: 56
pr_url: https://github.com/paddybanerjee09/nutshell/pull/56
last_verified_head: 6ff5e555e0e9ee8c45564b66b30ee7b587396f17
lead_agent: codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Prepare and test a private deployment kit for Nutshell and close hosted access, mail and upload gaps. Preserve local review. No provisioning, production connections, real delivery, DNS changes or launch.

## Decision

Release and recovery code ships in a clean source bundle. Enrollment defaults closed. Restricted HTTPS and public launch require distinct owner operations. Only a matching off-site archive pair may produce a recovery proof.

## Consequences

Draft #56 passed the source check on 6ff5e55. The LF archive passed the local production rehearsal and 232 scoped tests passed. The recovery follow-up passed three archive tests, ten deployment tests and an encrypted local PostgreSQL round trip. Confirm the updated archive and PR status. Keep the task active through authorized merge and confirmed cleanup. ARM VM, independent off-site recovery and live provider checks remain unrun.

## Affected files

- Hosted server, worker, web and CLI paths and tests
- Deployment scripts, configuration and operations documentation
- [Acceptance ledger](runs/ACCEPTANCE.md) and [source workflow](workflows/GIT_WORKFLOW.md)
