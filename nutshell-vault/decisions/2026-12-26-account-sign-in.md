---
id: decision-account-sign-in
date: "2026-12-26"
status: accepted
tags: [decision, accounts, github, permissions]
decision_key: accounts.workspace-eligibility
supersedes: nutshell-vault/archive/2026-12-25-account-and-workspace-access.md
---

## Context

People can choose email and password, Google or GitHub in Better Auth. Access to a connected repository always depends on GitHub.

## Decision

Verify email by link and return to password sign-in. Recovery also uses a link. Remove typed email codes entirely. Never combine identities by address alone. Require proof of the existing account and the new identity before linking. Preserve existing data without a separate migration for legacy sign-ins.

After signup, require GitHub connection as the first onboarding step. Show both identities before confirmation. App installation and selecting a repository remain separate.

Every workspace participant must have a linked GitHub identity with current read access to that repository. This includes task assignees and conversation participants. Require active Nutshell membership, permission for the action and resource, and an active installation covering the repository. GitHub write permission by itself confers no Nutshell administrative or conversation access.

Each new password or Google session needs fresh GitHub proof before repository access. Server-side identity checks must bind proof to that session.

For GitHub-first accounts, identify the user by the stable GitHub ID. Request no additional permission to read email. Verify an address independently before enabling email login or notifications. If the identity belongs to a different Nutshell account, stop and offer sign-in to the original account. Never transfer or merge accounts.

The first GitHub repository administrator who explicitly connects a workspace becomes its sole Owner. A transfer requires an existing member with current GitHub administrator access to accept. The previous Owner becomes a Manager. No one may promote themselves or remove the sole Owner.

Owners manage settings, credentials, access and disconnection. Managers can assign eligible teammates and manage shared work without GitHub write access. Members can edit their own work and update assigned tasks. Viewers may read shared content. Only participants can access private conversations. The [role policy](../../packages/core/src/workspace-access.ts) defines the approved action matrix.

An Owner invites one stable GitHub identity for seven days. Joining requires the matching identity and current repository access. Removal ends access. Rejoining requires a fresh invitation, and private groups need separate approval. An invitation never changes GitHub permissions.

## Consequences

An unlinked user may manage their account. An invited artist without GitHub read access cannot join the workspace, read shared tasks or converse there. Losing read access must also prevent disclosure through notifications, existing connections and asset links. Real accounts must never see or authenticate as test personas.

The [acceptance ledger](../runs/ACCEPTANCE.md) distinguishes local testing and genuine provider verification.

## Affected files

- [Account requirements](../../SPEC.md#11-r-08-accounts-access-and-github-integration)
- [GitHub authority](../architecture/GITHUB_CONTRACT.md#github-identities-and-access)
- [Account implementation context](../features/auth-permissions/CONTEXT.md)
