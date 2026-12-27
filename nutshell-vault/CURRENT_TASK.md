---
id: control-current-task
date: "2026-12-27"
status: active
tags: [control, task, pull-requests]
task_id: hosted-deployment
task_state: ready_for_review
task_revision: 277
repository_id: 1467144605
branch: feature/hosted-deployment
base_branch: main
pr_number: 56
pr_url: https://github.com/paddybanerjee09/nutshell/pull/56
last_verified_head: 53a5292c9efad498aead735970d3a2324833964f
lead_agent: codex
integration_checkout: 'C:\Users\paddy\dev\nutshell'
cleanup_pr_url: null
---
# Current task

## Context

Prepare and test a private deployment kit for Nutshell and close hosted access, mail and upload gaps. Preserve local review. No provisioning, production connections, real delivery, DNS changes or launch.

## Decision

Release and recovery code is staged through a clean source bundle. Enrollment defaults closed, with restricted HTTPS and public launch requiring distinct owner operations. Preserve private review and credentials.

## Consequences

Source draft #56 has a passing check on 53a5292. Frozen install, production build, disposable migration, isolated PostgreSQL restore, loopback app and worker restart, local Caddy and scoped integration checks passed. Verify the LF-normalized final archive and final PR status. No operator VM, provider or off-site checks run. Keep active until authorized merge and confirmed cleanup.

## Affected files

- Hosted server, worker, web and CLI paths and tests
- Deployment scripts, configuration and operations documentation
- [Acceptance ledger](runs/ACCEPTANCE.md) and [source workflow](workflows/GIT_WORKFLOW.md)
