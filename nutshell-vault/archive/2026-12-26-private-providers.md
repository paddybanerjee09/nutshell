---
id: decision-private-providers
date: "2026-12-26"
status: superseded
superseded_by: nutshell-vault/decisions/2026-12-26-private-provider-owners.md
tags: [decision, integration, github, email, privacy]
decision_key: integration.private-review
supersedes: nutshell-vault/archive/2026-12-25-private-integration-review.md
---

# Private GitHub and mail providers

## Context

The owner requested genuine GitHub integration and external delivery after the local release review. The application remains private and undeployed. A local mail viewer can display a code addressed to anyone. It cannot establish mailbox ownership.

## Decision

Retain the ordinary account review and its local viewer. A separate explicit provider launch uses a private personal GitHub App, expiring user tokens, manual reconciliation and authenticated SMTP with a private recipient list. Create an independent PostgreSQL cluster, session secret and credentials for that mode. Never import local review verifications or pending mail. Use separate registration and OAuth callbacks on trusted loopback HTTPS. No tunnel or public webhook listener.

The GitHub owner confirms registration on GitHub and chooses repositories during installation. Use current GitHub read access and Nutshell membership for every participant. Repository writes still require the normal proposal review. No email address grant is needed. Use a verified one-time code to add email.

## Consequences

Setup requires a separate local key, a GitHub session and working SMTP credentials. Only listed addresses can receive messages. Activation rechecks the app and authenticates to SMTP without sending a message. Provider acceptance and receipt need independent evidence. Registration, installation, actual access, real mail and public ingress have separate verification states.

## Affected files

- [Private setup](../runs/PRIVATE_RELEASE.md), [access policy](../decisions/2026-12-25-account-and-workspace-access.md), [GitHub contract](../architecture/GITHUB_CONTRACT.md)
- [Registration](../../scripts/github-registration.ts), [setup](../../scripts/provider-setup.ts), [launcher](../../scripts/review.ts) and [SMTP](../../packages/server/src/smtp.ts)
