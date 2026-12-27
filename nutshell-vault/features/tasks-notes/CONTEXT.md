---
id: feature-tasks-notes
date: "2026-12-27"
status: active
tags: [feature, tasks, notes, collaboration]
---

## Context

Connected repositories and the isolated alpha store tasks and structured team notes in PostgreSQL. Tasks support a single assignee, calendar deadlines, blocker reasons and entity links. Both records carry optimistic versions. The reader and coordinator behavior below describes those fixtures only. Connected collaboration uses [fixed workspace roles](../../decisions/2026-12-26-account-sign-in.md).

## Decision

A [personal download](../../../packages/server/src/workspace-download.ts) returns current tasks or notes the signed-in user created in this connection. A task assigned to the user by another author is excluded. Task records indicate whether the creator is the current assignee. Omit other identities. Use immutable creation order for traversal and the [creator and message indexes](../../../packages/server/migrations/0029_personal_downloads.sql). Session-bound continuations are separate from interactive search.

In **Team tasks** or **Team notes**, press Enter or use **Search**. Filters apply across the connection. **Previous** and **Next** use the same local calendar date throughout a relative deadline search. Submit or clear pending search text before paging. Save or cancel edits before changing the result set. Successful changes refresh page one and keep applied filters. A conflict can move the record outside the search while its attempted edits remain available. Refresh after a changed page boundary.

[Search](../../../apps/web/src/app/api/team-request.ts) sends private terms in same-origin POST bodies to the tasks and notes search endpoints. Every page rechecks access. Connected pages also require the loaded workspace session. Task matching includes title, description and blocker. Note matching uses the title and visible text within each paragraph, heading or code block, including link labels. Hidden URLs and document structure are excluded. Matching uses literal substrings, with case folding from PostgreSQL. Queries can scan the authorized connection.

[Continuation tokens](../../../packages/server/src/team-page.ts) bind the viewer, connection, collection, filters and any linked task to a versioned boundary row. Changed or deleted boundaries require a refresh. A deep-linked task appears once, even when its ordinary position is past the first 200. Each page reflects committed changes at read time. Refresh to see records that moved to a newer page.

The [shared search contract](../../../packages/core/src/team-search.ts) limits a literal query to 128 characters. Relative deadline filters take the viewer's calendar date. Only unfiltered continuation pages accept a linked task ID. The connection and viewer come from access checks, never the filter body. The database schema mirrors the existing connection indexes in migration 0018, ordered by modification time descending then ID ascending.

[Migration 0020](../../../packages/server/migrations/0020_task_notifications.sql) separates notification history by connection and recipient. The same record tracks read state and email delivery independently. Resolve titles at read time. Store no email address or task text in the queue. A schedule revision changes on reassignment, deadline changes and reopening, keeping reminders stable through ordinary edits. Membership loss hides prior notices and cancels pending mail, including after a later rejoin.

[Migration 0018](../../../packages/server/migrations/0018_connected_work.sql) reserves epoch zero for existing fixture tasks and notes. Connected work belongs to the current positive connection epoch. Live task and note lists must match the session reference of the loaded workspace. Writes recheck the account, session, repository and connection under lock. A tab from a previous connection cannot create or edit a record in its replacement. Removing a contributor or reducing their role to Viewer releases unfinished assignments in that connection. The version increases and the deadline, blocker, creator and references survive. An invitation or promotion never restores a released assignment automatically. Completed records retain their assignee.

Follow [R-10 tasks and notes](../../../SPEC.md#13-r-10-tasks-and-team-notes). The specification owns editor and storage choices. Database collaboration records are distinct from CURRENT_TASK and from committed agent knowledge.

In the isolated alpha, tasks use the stable repository identity and require the current installation, local membership, and repository grant on each operation. A reader may create and self-assign a task. The creator can edit or delete its details. Its assignee can change status and blocker, and a verified repository writer can manage other records or assign eligible members. Deadlines are stored as SQL dates. Conflicts return the current task and the submitted changes.

The Team tasks tab shows a filterable list and a detail editor. Conflict recovery keeps locally changed fields and adopts concurrent changes to untouched fields. A copied brief includes the authorized workspace URL and the indexed source revision.

The team-note schema supports separate Tiptap content with paragraphs, headings, lists, checklists, code blocks, and safe links. The server validates the versioned document against a strict schema and bounds its byte size, depth, and entry count. In the isolated alpha, current readers can create a note. Current creators and repository coordinators can edit or delete it. A stale write returns the attempted fields and the current saved version for reconciliation.

The Team notes tab exposes the structured editor through a compact keyboard-accessible block menu. It shows the current saved version after a conflict and lets the user keep their changed fields for a fresh save or load the saved note. Successful persistence drives the saved indicator.

For connected work the [access service](../../../packages/server/src/team-access.ts) rechecks the GitHub session, membership and repository. The server uses the role on the locked membership row. Owners and Managers can manage tasks and notes without GitHub write access. Members may create work, edit their own details and notes, delete their unassigned tasks and claim their own unassigned work. A Member must already be assigned to change status. Viewers have read access only.

An omitted assignee defaults to the creator. Explicit null leaves a connected task unassigned. The roster shows numeric GitHub identities. A different assignee must be an active contributor with verified current GitHub read access. The service checks the recipient's grant before the transaction and locks the qualifying membership and account again when saving.

The [request guard](../../../apps/web/src/app/api/team-request.ts) accepts private same-origin JSON mutations up to 64 KiB. An optional single `?task=<UUID>` on the collection includes the specified task in the 200-row list even when it is older. Foreign, inaccessible and deleted tasks never resolve as another record. Stale versions return HTTP 409.

A signed-out [task return](../../../apps/web/src/app/login/task-return.ts) starts only after clicking the sign-in link in linked review. The tab may remember a numeric repository ID and task UUID for ten minutes. It consumes the pair after GitHub confirmation and constructs the internal path again. Never take a redirect URL from a query string. A failed or cancelled sign-in, sign-out, invalid target or expired return falls back to normal entry. Repository and task access checks still apply.

The [notification centre](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/notifications/page.tsx) opens from the repository overview. Counts and visible inboxes refresh every 30 seconds, on focus and on return from browser history. A lost grant or changed session clears private results. A failed mail attempt can be retried after verification. The notification list shows the current title, omits deleted destinations and keeps the exact task link.

The [private inbox](../../../packages/server/src/task-notifications.ts) verifies GitHub and the active session on every read, count and command. Pages contain 30 events. Cursors must be in the same account and connection. Only this recipient can mark a notice read, update repository preferences or retry a failed or previously unverified delivery. Email opt-out preserves the inbox. Reminder opt-out prevents new scheduled alerts in both channels.

The [delivery worker](../../../packages/server/src/task-delivery.ts) checks the current GitHub grant outside the delivery transaction, then locks the exact local account, repository association, membership and task before a bounded send. Changed permissions, deleted tasks and stale schedules cancel pending jobs. Temporary failures retry after 5, 30, 120 and 600 seconds. A fifth failure remains visible. Only a verified address receives mail. Bind a first address in Account settings before retrying unverified mail.

The [transactional adapter](../../../packages/server/src/task-mail.ts) delivers text and HTML over certificate-verified loopback HTTPS. Subjects omit task and repository details. The viewer accepts the expected template and acknowledges matching repeats using the latest 512 event IDs in memory. Reload after viewer restart or eviction can lose this deduplication window. A committed capture is never requeued on restart. Capture means local acknowledgement only. Private [SMTP review](../../../packages/server/src/smtp.ts) requires 1–50 listed recipients and uses the same loopback template. Hosted SMTP uses the configured canonical HTTPS origin. Closing enrollment preserves tasks and resets for verified accounts. First-address and verification links require an explicitly listed recipient unless enrollment is public.

[Migration 0031](../../../packages/server/migrations/0031_hosted_mail.sql) records a [reservation](../../../packages/server/src/mail-budget.ts) before every hosted SMTP attempt. The web and worker processes share rolling limits of 100 attempts per 24 hours and 3,000 per 31 days, including failed and uncertain attempts. Tasks can use up to 80 and 2,400 respectively. A recipient can receive up to ten task attempts and four account attempts per hour. Rotating the SMTP credential changes recipient fingerprints. The shared ceilings remain. Delayed tasks retain the unread event and recheck permissions at the next eligible time. Auth mail retries a transient SMTP rejection once.

The event ID fixes the task Message-ID across retries. Accepted delivery keys suppress repeats in PostgreSQL. Resend [supports an SMTP idempotency header for 24 hours](https://resend.com/docs/dashboard/emails/idempotency-keys). A disconnect after acceptance with a retry outside that window can still duplicate delivery. The [free plan](https://resend.com/pricing?product=transactional) shares usage across the team. Reserve a dedicated sending team, keep overages off and check the provider dashboard before launch and after restoring a backup.

## Consequences

A connected task mutation and its [notification events](../../../packages/server/src/task-events.ts) commit together. No event grants access. Fixture assignments do not notify. Links do not synchronize records or send agents database notes.

| Event | Recipients | Timing |
| --- | --- | --- |
| Assigned or reassigned | New assignee including self | On assignment |
| Assignment ended | Previous assignee except the actor | On removal or reassignment |
| Deadline, blocker, status, completion or deletion | Creator and current assignee except the actor, once per event and person | On change |
| Due soon | Current assignee | Once at or after 09:00 on the preceding local day |
| Overdue | Current assignee | Once from 09:00 on the next local day, with catch-up |

Both channels default on. Use the account time zone or UTC. Poll in batches of 100 and skip locked rows. Do not generate missed due-soon alerts after that day. Active contributors can receive notices. A deleted task leaves no title or link. The [acceptance ledger](../../runs/ACCEPTANCE.md) records which collaboration paths have been verified.

[Migration 0026](../../../packages/server/migrations/0026_mail_acceptance.sql) distinguishes a local capture from an external server accepting a message. Both outcomes finish the delivery job without changing the inbox read position. A provider acknowledgement cannot establish delivery to the inbox.

## Affected files

- [SPEC.md](../../../SPEC.md) and [SYSTEM.md](../../architecture/SYSTEM.md).
- [Permissions context](../auth-permissions/CONTEXT.md) when relevant to the current task.
- [Hosted mail tests](../../../packages/server/src/hosted-mail.test.ts) and [worker tests](../../../packages/server/src/task-delivery.test.ts).
- [Workspace task panel](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/workspace/workspace-task-panel.tsx) and [browser verification](../../../scripts/local-browser.ts).
- [Task service](../../../packages/server/src/team-tasks.ts), [migration](../../../packages/server/migrations/0005_team_tasks.sql), and [PostgreSQL tests](../../../packages/server/src/team-tasks.test.ts).
- [Team note schema](../../../packages/core/src/team-note-content.ts), [service](../../../packages/server/src/team-notes.ts), and [migration](../../../packages/server/migrations/0006_team_notes.sql).
- [Workspace notes panel](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/workspace/workspace-team-note-panel.tsx) and [structured editor](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/workspace/workspace-team-note-editor.tsx).
