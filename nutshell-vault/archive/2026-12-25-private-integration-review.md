---
id: decision-private-integration-review
date: "2026-12-25"
status: superseded
superseded_by: nutshell-vault/decisions/2026-12-26-private-providers.md
tags: [decision, integration, github, email, privacy]
decision_key: integration.private-review
---

## Context

Nutshell needs repeatable account and repository review on one private machine. Production services and public access are outside this release candidate.

## Decision

The owner chose a loopback HTTPS callback, explicit local reconciliation and signed local webhook replays. No tunnel or public listener. Genuine GitHub testing requires a separately approved repository and operations, with App credentials independent of source development.

Use a separate loopback mail viewer protected by a local access key for one-time codes and rendered email. Keep the key and captured messages out of Git, request logs, screenshots and CLI arguments. No external delivery, including test mail, without separate approval.

## Consequences

The owner deferred genuine GitHub access and requested controlled local testing. A replay cannot establish live delivery. Local mail capture cannot establish provider acceptance or receipt at an external address. Possession of the mail viewer key gives access to sign-in codes. Keep the viewer isolated and require fresh GitHub sign-in for workspace access after each email login. The [acceptance ledger](../runs/ACCEPTANCE.md) records which paths have run.

## Affected files

- [Approved account flow](2026-12-25-account-and-workspace-access.md)
- [Local setup](../workflows/LOCAL_SETUP.md)
- [GitHub contract](../architecture/GITHUB_CONTRACT.md)
- [Acceptance evidence](../runs/ACCEPTANCE.md)
