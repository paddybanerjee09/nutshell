---
id: feature-product-history
date: "2026-11-27"
status: active
tags: [feature, history, entities, evidence]
---

## Context

Authorized indexed snapshots contain declared entities and change records. The Product Map shows the current entity relationships and indexed revision. The workspace retains accepted events and resolves private screenshot evidence through repository-owned assets.

## Decision

Follow [R-07 product map and history](../../../SPEC.md#10-r-07-product-map-memory-graph-and-history). Connect stable entities to changes, immutable source revisions, and truthful evidence; keep current context separate from historical product events.

When the worker supplies previously accepted records, projection compares their normalized payloads and retains their original references. New declarations resolve against their candidate revision. A correction or reversal in an established history targets a different accepted event.

The fixture worker commits accepted semantic events and the indexed projection together. Each accepted event retains its normalized payload, digest, observed source revision, and original entity labels. Setup can baseline an existing validated snapshot with a separate provenance label. A rejected rewrite or deletion preserves the last validated projection and its events.

History groups changes by stable entity or kind and identifies fixture observations and unknown deployment status. Original note links resolve the stored event's path at its observed source revision, even after the current file moves to the archive. The original-note route rechecks repository access and reports unavailable source when bytes are missing.

For [R-09 media](../../../SPEC.md#media-and-screenshots), writers upload single-frame PNG, JPEG, or WebP. The server checks the container, fully decodes and strips ancillary metadata, and stores the clean raster outside the web directory under `.local/media/`. Uploads and the output are limited to 8 MiB, each edge to 4,096 pixels, and the raster to 12 million pixels. Development and verification assets use separate directories and databases.

Every asset has a database-owned repository, opaque key, MIME type, dimensions, size, digest, and provenance. Reads recheck current repository access and verify private bytes before delivery. A referenced asset with absent or invalid bytes is unavailable.

The Details dock gives current writers an asset ID to reference in a Git change record. Values declared in Git remain declarations. The fixture capture label requires a controlled local browser run, matching stored capture metadata, a current indexed fixture source at capture time, and successful authorized image loading.

Connected agent captures extend the existing screenshot declaration. A capture binds one entity and one view to an implementation revision. Each change permits up to sixteen distinct views. A nonvisual explanation excludes image references. A separate metadata commit can reference a prior implementation commit without trying to name itself.

The [source digest](../../../packages/core/src/agent-source.ts) compares the sorted Git path, mode and object ID inventory outside the vault and `.nutshell/`. It survives metadata-only commits and unchanged trees after a squash or rebase. Changes anywhere else conservatively invalidate a match. A match confirms agreement with the agent's declared inventory. It cannot prove the browser ran that code or that it was deployed.

[Migration 0017](../../../packages/server/migrations/0017_agent_evidence.sql) stores sanitized connected images and their declarations together in PostgreSQL. Back up this database as private media. The [agent service](../../../packages/server/src/agent-evidence.ts) scopes each expiring upload credential to one repository, connection epoch and Owner identity. A database trigger withdraws earlier delegations on an ownership change. Credential revocation leaves accepted history intact. Owners can discard pending uploads explicitly. No timed deletion or external object store is configured.

Only an exact declaration in an accepted record exposes a connected asset to ordinary members. The worker stores the observed implementation digest separately from the normalized record when first accepting it. The original indexed revision remains the source for historical labels and notes.

The [history service](../../../packages/server/src/visual-history.ts) reads up to 100 accepted records per page, newest first, with optional entity filtering and an exclusive prior change ID cursor. It compares full server-owned evidence declarations on the current connection. Missing assets stay unavailable. A null index digest means unverified provenance. The service returns agent names only for matching private records. Each image read rechecks current access and verifies the sanitized bytes.

On each valid publication the worker also compares the Git object IDs, modes and names of files mapped to each entity. A changed set with no new record for that entity marks it for review. Unrelated changes and retries cannot clear a gap. Product Map withholds the preview and the count of matching states while History retains each recorded image. A later record can clear the warning, but its comparison stops at the intervening gap even across a nonvisual explanation.

This comparison covers declared source mappings at observed revisions. It cannot detect edits reverted between observations, an unmapped dependency or changes hidden by a misleading record. Mapping budget exhaustion or a pre-upgrade snapshot without an inventory leaves current previews unavailable. A subsequent indexed revision rebuilds the inventory. The capture itself still has to match the original full source digest.

Fresh user-visible records without evidence or a meaningful nonvisual explanation receive a warning. A placeholder explanation is invalid. Missing evidence does not prevent an otherwise valid proposal. The underlying coverage errors still block acceptance. CLI status reports local cache state and upload receipts. Only the default-branch worker can accept a change.

The [preview component](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/evidence-preview.tsx) requests a private WebP thumbnail on demand. Each request authorizes the current user and verifies the stored digest. The preview fits within 640 × 440 pixels with no enlargement. Opening the dialog fetches the original separately. Neither response permits caching. There is no public thumbnail directory or arbitrary transform endpoint.

The Owner can [compare an open pull request](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/visual-review.tsx) with the current index before publication. The server reads only an open same-repository proposal against the current default branch. It verifies exact revisions, rechecks the Owner and workspace after provider requests, validates the proposed records against accepted history and checks their declarations against private uploads. A matching capture describes the PR head's source inventory. It does not prove deployment or approve a merge. Closing or hiding the view clears the comparison. Compare again after new commits.

Review is bounded to 20 proposed records, 64 declared images and the latest 100 accepted changes. If the baseline falls outside that window, the comparison states the limit. A proposal cannot add an event, publish a Check or grant a teammate access to pending images. An unavailable or stale image never becomes the proposed screenshot.

Upload permits only the literal `https://nutshelldev.com` or an explicit TLS loopback origin. Browser capture remains local. The client verifies TLS, refuses redirects and bounds each image to 8 MiB. Set the upload environment only for a reviewed capture and revoke the scoped credential afterward.

## Consequences

Select a Product Map node on the canvas or keyboard list to inspect its latest change. Choose a state and open **View visual timeline** to compare the selected view with an earlier matching capture. The [visuals panel](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/workspace/workspace-visuals.tsx) distinguishes a first appearance, incomplete history, missing bytes, unverified evidence and stale images. An unavailable latest image leaves a gap. It never promotes an earlier capture. Enlarge either image or inspect the agent, source revision and original notes. The Memory Graph keeps its separate navigation and data.

Owners manage upload credentials on the repository overview. Store the one-time value privately. Revoke a credential to end uploads or discard a pending image to withdraw a preview. Never put secrets or personal data in a capture.

If the feature pull request is open, include its number with `nutshell change add --pr 23` alongside the other required fields. Repeat `--pr` for additional related proposals in this repository. History displays declared links. The worker still requires default-branch indexing for acceptance.

For abandoned proposals, use **Load more credentials and uploads** to inspect older items. Each page returns up to 30 of each. Discarding is explicit. A repeat request for the same absent image leaves other files alone, including any new upload. An exact accepted declaration protects its image from pending cleanup. If publication and cleanup overlap, a completed acceptance wins over a later discard. There is no age-based deletion.

Use an existing coding session to review impact and capture controlled visual states. Only an explicitly named local target is allowed. Agent credentials live outside Git in the upload process environment. A local name under the worktree Git directory identifies a queued capture and its receipt. Retry the same name after a transient upload failure. Use a new name for a new capture. A changed checkout, remote mismatch or damaged image cannot supply a fresh reference.

For initial setup, open **Map this repository with your coding agent** on the repository page. Review the repository ID and observed revision, then copy the request to your authorized coding session. The agent should survey tracked files, verify each candidate against source and active notes, and preview the mapping. The following example assumes an existing tracked file, verified route, active note and parent ID created by local init. Replace those values with the observed ones. Remove `--preview` from entity add only after review. No history is created by a survey or a mapping.

```sh
nutshell context --query "initial product map" --budget 4000 --json
nutshell map --json
nutshell entity add --id calendar --kind screen --title Calendar --summary "Weekly planning for the studio." --code calendar.html --memory nutshell-vault/features/nutshell-setup/CONTEXT.md --relation part_of:ent_nutshell_repository --route /calendar --preview --json
```

For a private calendar repository, from its root with the installed binary on PATH, use the following command shapes. Replace the repository identity and names with the matching connected project. Supply `NUTSHELL_ORIGIN` and `NUTSHELL_AGENT_TOKEN` to the upload process from private local settings. Never put a token in the command, working tree or a prompt.

```sh
nutshell evidence capture --ref week2 --repo-id 8123 --repo review-org/review-project --entity calendar --route /calendar --state Week --viewport 960x540 --environment controlled --target http://127.0.0.1:4173 --ready main --mask "[data-private]" --exclude /login --preview --json
nutshell evidence capture --ref week2 --repo-id 8123 --repo review-org/review-project --entity calendar --route /calendar --state Week --viewport 960x540 --environment controlled --target http://127.0.0.1:4173 --ready main --mask "[data-private]" --exclude /login --json
nutshell evidence upload --ref week2 --json
nutshell evidence status --ref week2 --json
nutshell evidence retry --ref week2 --json
nutshell change add --id calendar_columns --entity calendar --type changed --impact user_visible --summary "Group events by weekday." --rationale "Keep the week visible together." --technical-summary "Lay out weekday columns with CSS grid." --evidence week2 --json
```

Include only masks that exist on the page. Use `nutshell evidence import --ref scene2 --repo-id 8123 --repo review-org/review-project --entity calendar --route /scene/Calendar --state Week --viewport 960x540 --environment controlled --file ../private/scene.png --json` for an image generated outside the browser. Upload it and repeat `--evidence` for additional views. For a justified backend-only change use `--nonvisual "Only the reminder worker changed."` without image references. The generic import has no native engine integration.

Build the offline CLI from a checkout with installed workspace dependencies using `node scripts/pack-cli.ts`. Install `dist/nutshell-cli-0.3.0.tgz` in a separate private directory using `npm install --offline --no-audit --no-fund --ignore-scripts --prefix <directory> "file:<absolute archive path>"`. Run `<directory>/node_modules/.bin/nutshell --version` from the destination repository under Node 24. On Windows use the `.cmd` executable. The package includes Playwright libraries. It does not install browser executables.

Human review and deployment each require separate evidence. Product events come from repository change records. The [acceptance ledger](../../runs/ACCEPTANCE.md) records graph, history, and media evidence.

## Affected files

- [SPEC.md](../../../SPEC.md) — cited product requirements.
- [SYSTEM.md](../../architecture/SYSTEM.md) and [GITHUB_CONTRACT.md](../../architecture/GITHUB_CONTRACT.md) — data and event contracts.
- [Repository schemas and projection](../../../packages/core/src/repo-snapshot.ts).
- [Mapped source comparison](../../../packages/server/src/mapped-sources.ts), [current inventory](../../../packages/server/migrations/0027_mapped_sources.sql) and [comparison gaps](../../../packages/server/migrations/0028_history_gaps.sql).
- [Workspace relationship model](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/workspace/workspace-graph-model.ts).
- [Raster validation](../../../packages/server/src/raster.ts), [asset service](../../../packages/server/src/screenshot-assets.ts), and [asset migration](../../../packages/server/migrations/0007_screenshot_assets.sql).
- [Workspace evidence panel](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/workspace/workspace-screenshot-evidence.tsx) and [controlled capture verification](../../../scripts/fixture-screenshot-evidence.ts).
- [History storage](../../../packages/server/src/fixture-history-store.ts), [authorized reads](../../../packages/server/src/fixture-history.ts), and [history pane](../../../apps/web/src/app/app/repos/%5BrepositoryId%5D/workspace/workspace-history-panel.tsx).
