---
id: decision-account-and-workspace-access
date: "2026-12-25"
status: superseded
superseded_by: nutshell-vault/decisions/2026-12-26-account-sign-in.md
tags: [decision, accounts, github, permissions]
decision_key: accounts.workspace-eligibility
---

## Context

The owner selected independent email signup alongside GitHub sign-in for the private release candidate. The alpha couples GitHub identity to all live sign-ins and uses local personas during fixture testing.

## Decision

An email user can create a Nutshell account without linking GitHub. GitHub sign-in remains available. Linking an identity, installing the App and connecting a repository are distinct actions.

The owner approved the offline entry and connection prototype on December 25. Offer **Get started** and **Sign in**, with email or GitHub on each path. Verify a one-time email code for signup and returning email sign-in. Start new users with no repositories. Show both identities for confirmation before linking, then discover installations and confirm the selected repository. Distinguish expired codes, linked identities already in use, cancelled authorization, pending administrator approval and lost access. Review mail stays local.

Every workspace participant must have a linked GitHub identity with current read access to that repository. This includes task assignees and conversation participants. Require active Nutshell membership, permission for the action and resource, and an active installation covering the repository. GitHub write permission by itself confers no Nutshell administrative or conversation access.

In private review each new email session requires fresh GitHub sign-in before accessing any repository, even if an identity was linked previously. A captured code only authenticates the local account. An existing provider token or matching email is insufficient.

For GitHub-first accounts, identify the user by the stable GitHub ID. Request no additional permission to read email. Verify an address independently before enabling email login or notifications. If the identity belongs to a different Nutshell account, stop and offer sign-in to the original account. Never transfer or merge accounts.

The first GitHub repository administrator who explicitly connects a workspace becomes its sole Owner. A transfer requires an existing member with current GitHub administrator access to accept. The previous Owner becomes a Manager. No one may promote themselves or remove the sole Owner.

Owners manage settings, credentials, access and disconnection. Managers can assign eligible teammates and manage shared work without GitHub write access. Members can edit their own work and update assigned tasks. Viewers may read shared content. Only participants can access private conversations. The [role policy](../../packages/core/src/workspace-access.ts) defines the approved action matrix.

An Owner invites one stable GitHub identity for seven days. Joining requires the matching identity and current repository access. Removal ends access. Rejoining requires a fresh invitation, and private groups need separate approval. An invitation never changes GitHub permissions.

## Consequences

An unlinked user may manage their account. An invited artist without GitHub read access cannot join the workspace, read shared tasks or converse there. Losing read access must also prevent disclosure through notifications, existing connections and asset links. Real accounts must never see or authenticate as test personas.

Email authentication and explicit linking are available for controlled local review. The [acceptance ledger](../runs/ACCEPTANCE.md) distinguishes role checks from exercised services. Genuine provider verification is deferred. Fixture access remains limited to isolated local testing.

## Affected files

- [Account requirements](../../SPEC.md#11-r-08-accounts-access-and-github-integration)
- [GitHub authority](../architecture/GITHUB_CONTRACT.md#github-identities-and-access)
- [Account implementation context](../features/auth-permissions/CONTEXT.md)
