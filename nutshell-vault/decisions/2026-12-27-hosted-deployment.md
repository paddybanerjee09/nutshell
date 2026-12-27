---
id: decision-hosted-deployment
date: "2026-12-27"
status: accepted
tags: [decision, operations, hosting, recovery]
decision_key: operations.hosted-release
---

## Context

The owner requested deployment preparation for the apex domain, with no provider changes, deployment or launch during preparation. The [private review](2026-12-26-private-provider-owners.md) remains a separate loopback installation.

## Decision

Use an explicitly hosted live build on one dedicated Ubuntu ARM64 VM, with loopback Next.js and PostgreSQL, supervised worker and a Caddy edge. Select releases by a clean approved Git commit. Build under a separate identity, compare migration hashes, take an encrypted snapshot before migration and switch a sealed release atomically. A previous build can restart only against its matching schema.

Enrollment defaults to closed. Only a specifically configured numeric GitHub identity can create the first account in that mode. Invited email identities verify before linking. Public registration requires an explicit change. Preserve access checks for existing users. Reserve durable sending capacity for identity mail separately from task notices.

Keep decryption keys on independent owner equipment. Require both verified off-site storage and actual isolated restoration before the operator can open public access. Public access and enrollment are separate operations.

## Consequences

A single host has downtime during upgrades and no failover. Interrupted migrations can require forward repair. Backups contain sensitive application state and separately encrypted credentials. Loss of keys can make recovery impossible. External accounts, terms, capacity, network paths and recovery still need owner verification.

## Affected files

- [Operator entry point](../../deploy/Operate.ps1) and [host settings](../../deploy/host/hosted.env.example)
- [Release](../../deploy/release.mjs), [backup](../../deploy/recovery.sh) and [isolated restore](../../deploy/restore.sh)
- [Hosted policy](../../packages/server/src/hosted-policy.ts), [mail budget](../../packages/server/src/mail-budget.ts) and [verification](../runs/ACCEPTANCE.md)
