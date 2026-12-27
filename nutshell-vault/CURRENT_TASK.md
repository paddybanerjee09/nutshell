---
id: control-current-task
date: "2026-12-27"
status: active
tags: [control, task, pull-requests]
task_id: hosted-deployment
task_state: pr_open
task_revision: 276
repository_id: 1467144605
branch: feature/hosted-deployment
base_branch: main
pr_number: 56
pr_url: https://github.com/paddybanerjee09/nutshell/pull/56
last_verified_head: null
lead_agent: codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Prepare and test a private deployment kit for Nutshell and close hosted access, mail and upload gaps. Preserve local review. No provisioning, production connections, real delivery, DNS changes or launch.

## Decision

The lead owns integration, CLI, release packaging, recovery, shared notes and verification. Delegates own enrollment, delivery and Linux host management in this checkout. Keep runtime credentials off the build host environment and launch separate from staging.

## Consequences

Draft #56 contains upload, worker, enrollment and mail changes. Disposable migration and binary restore, 208 scoped integration tests, Caddy validation and local kit checks passed. Next verify the clean hosted archive, release build, access boundaries and operator handoff. No VM, live accounts or off-site storage used.

## Affected files

- Hosted server, worker, web and CLI paths and tests
- Deployment scripts, configuration and operations documentation
- [Acceptance ledger](runs/ACCEPTANCE.md) and [source workflow](workflows/GIT_WORKFLOW.md)
