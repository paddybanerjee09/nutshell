---
id: decision-private-provider-owners
date: "2026-12-26"
status: accepted
tags: [decision, integration, github, email, privacy]
decision_key: integration.private-review
supersedes: nutshell-vault/archive/2026-12-26-private-providers.md
---

# Private GitHub and mail providers

## Context

The owner requested genuine GitHub integration and external delivery after the local release review. The application remains private and undeployed. A local mail viewer can display mail addressed to any local account. It cannot establish mailbox ownership.

## Decision

Retain the ordinary account review and its local viewer. A separate explicit provider launch uses a private GitHub App registered to the repository’s personal or organization account, expiring user tokens, manual reconciliation and authenticated SMTP with a private recipient list. Create an independent PostgreSQL cluster, session secret and credentials for that mode. Never import local review verifications or pending mail. Use separate registration and OAuth callbacks on trusted loopback HTTPS. No tunnel or public webhook listener.

For a new registration, bind the selected account type and organization login to the browser session. Verify the returned owner and pin its numeric ID. Reject a transferred App on the next validation. An existing registration without an owner ID keeps its prior checks. Each provider database uses one private App with one owner. See [GitHub App visibility](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private).

The GitHub owner confirms registration on GitHub and chooses repositories during installation. Use current GitHub read access and Nutshell membership for every participant. Repository writes still require the normal proposal review. No email address grant is needed. Verify a new email address by link as specified in the account decision.

## Consequences

Setup requires a separate local key, a GitHub session and working SMTP credentials. Only listed addresses can receive messages. Activation rechecks the app and authenticates to SMTP without sending a message. Provider acceptance and receipt need independent evidence. Registration, installation, actual access, real mail and public ingress have separate verification states.

## Affected files

- [Private setup](../runs/PRIVATE_RELEASE.md), [access policy](2026-12-26-account-sign-in.md), [GitHub contract](../architecture/GITHUB_CONTRACT.md)
- [Registration](../../scripts/github-registration.ts), [setup](../../scripts/provider-setup.ts), [launcher](../../scripts/review.ts) and [SMTP](../../packages/server/src/smtp.ts)
