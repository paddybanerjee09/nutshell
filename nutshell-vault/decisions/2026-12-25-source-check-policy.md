---
id: decision-source-check-policy
date: "2026-12-25"
status: accepted
tags: [decision, workflow, github, checks]
decision_key: workflow.source-check.event-policy
---

## Context

The owner permits public source PRs while the product stays undeployed. GitHub blocked the existing validator before jobs started on [PR #33](https://github.com/paddybanerjee09/nutshell/pull/33). See [GitHub's event policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target).

## Decision

The owner approved a repository policy allowing only the owner account to trigger `pull_request_target` for `.github/workflows/source-task.yml`. Keep validation on the trusted base, handle proposed Git objects as data, and publish the result on the verified PR head. Do not run candidate code in this workflow.

## Consequences

GitHub reported policy 41045 active with the exact workflow path, event and owner actor. A different actor may be blocked. Recheck current policy and the exact head status on GitHub before integration. Policy configuration alone supplies no passing status, branch protection or merge authority.

## Affected files

- [Source validator](../../.github/workflows/source-task.yml)
- [Source lifecycle](../workflows/GIT_WORKFLOW.md)
- [Verification](../runs/ACCEPTANCE.md)
