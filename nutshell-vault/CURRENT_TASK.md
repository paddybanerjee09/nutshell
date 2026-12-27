---
id: control-current-task
date: "2026-12-27"
status: active
tags: [control, task, pull-requests]
task_id: hosted-deployment
task_state: in_progress
task_revision: 274
repository_id: 1467144605
branch: feature/hosted-deployment
base_branch: main
pr_number: null
pr_url: null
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

Verified clean source main c4283c1, owner push and PR access, no open PRs or applicable main rules, and dry-run push. Next open the source draft, implement and test with disposable data. External stages remain unrun.

## Affected files

- Hosted server, worker, web and CLI paths and tests
- Deployment scripts, configuration and operations documentation
- [Acceptance ledger](runs/ACCEPTANCE.md) and [source workflow](workflows/GIT_WORKFLOW.md)
