---
id: feature-repository-messaging
date: "2026-12-26"
status: active
tags: [feature, messaging, access, collaboration]
---

## Context

Every connected repository needs a shared conversation, direct messages and invitation-only groups. The [workspace policy](../../decisions/2026-12-25-account-and-workspace-access.md) requires an active membership and current GitHub read access, including for messages and counts.

## Decision

[Personal message downloads](../../../packages/server/src/workspace-download.ts) use the same selected room, active pair, membership and join boundary as [reading a conversation](../../../packages/server/src/message-reads.ts). Return the requester's current non-deleted bodies, versions and timestamps only. A group request also needs the current participation ID. Leaving, rejoining or changing the room invalidates the old selection. Downloading never advances read markers or includes the roster.

Use chronological plain-text conversations. Allow tabs and newlines. Reject other control characters and bidirectional overrides in message text. Shared board history is available to current readers. Viewers can read the board. Contributors can post and contact active contributors. An Owner or Manager can remove a board post. Private conversations require participation regardless of role.

[Migration 0021](../../../packages/server/migrations/0021_repository_messaging.sql) provisions one board per connected repository epoch, including existing connections. A pair can have only one open direct conversation in that scope. Each room has a sequence counter, author-scoped send IDs for retries and versioned messages. Keep read progress separate from message edits.

A group invitation requires acceptance. The group shares subsequent messages with that participant. A departing lead passes leadership to the earliest remaining member and pending invitations expire. An empty group closes. A downgrade to Viewer or removal withdraws private participation. Closing either side of a direct conversation retires that conversation for both people. A new direct chat starts fresh.

Check the current session on each write, including retries. Check GitHub access for the other party when opening a direct chat, sending or editing a direct message, or inviting someone. Read markers never move backwards. Authors may edit their own visible text or replace it with a deletion marker. A send ID can only repeat the same author's unchanged message in that room. An [author and time index](../../../packages/server/migrations/0022_chat_author_recent.sql) supports a limit of 60 new messages per minute across rooms per account. A retry confirming a saved send does not consume another slot.

The messages and notification routes share an origin, provider and repository guard. Message reads do not acknowledge receipt. Return a generic private failure on denied reads and reject duplicate or unknown query fields. Actions require a session token and a bounded JSON body.

[Migration 0023](../../../packages/server/migrations/0023_chat_participation.sql) identifies each period of group participation. A send must match the current participation. Revoking a pending invitation cannot remove someone who already accepted it. A current contributor is suggested from the local roster and verified against GitHub on contact. An unavailable recipient can therefore appear until the roster or tokens change. A failed recipient check blocks delivery without invalidating the sender's session.

The [Messages screen](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/messages/page.tsx) opens the shared board. Keep room selection out of the address bar and refresh visible conversations every six seconds, on focus and after reconnect. Unload the private view on history suspension or denial. Load 50 messages at a time with pinned pages for earlier history. The room and contact limits are 200. Marking as read is explicit.

Preserve an unconfirmed send or group creation and its request ID in memory until confirmed or discarded. A hard reload clears unsent text and requests. Review the current conversation and group list before starting a new attempt after a reload.

## Consequences

No external delivery, cross-repository chat, attachments or automated deletion. Local database backups may contain previous message contents. Only isolated synthetic accounts are used in verification. See the [acceptance ledger](../../runs/ACCEPTANCE.md).

## Affected files

- [Command and view contracts](../../../packages/core/src/messaging.ts) and [role checks](../../../packages/core/src/workspace-access.ts).
- [Room queries](../../../packages/server/src/message-reads.ts) and [message service](../../../packages/server/src/messaging.ts).
- [Messages endpoint](../../../apps/web/src/app/api/repos/%5BrepositoryId%5D/messages/route.ts) and [shared response checks](../../../apps/web/src/app/api/visual-response.ts).
- [Storage](../../../packages/server/src/schema.ts) and [verified workspace targets](../../../packages/server/src/runtime.ts).
