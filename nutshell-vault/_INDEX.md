---
id: control-vault-index
date: "2026-12-27"
status: active
tags: [control, index, routing, retrieval]
---
# Active memory index

## Context

Read this file first after applicable agent instructions, then [CURRENT_TASK.md](CURRENT_TASK.md). Use paths, descriptions, and tags below to select only the context relevant to the task. The [acceptance ledger](runs/ACCEPTANCE.md) records observed implementation and verification.

## Decision

This is the sole router. Every active managed Markdown file has exactly one row, including these control files, templates, and the root handoff documents. Finalized decisions are loaded only for relevant subsystems. Archive contents are deliberately absent.

| Path | Description | Status | Tags |
| --- | --- | --- | --- |
| [AGENTS.md](../AGENTS.md) | Agent reading order, sole task writer, feature PRs, small commits, and note upkeep. | active | instructions, workflow, memory |
| [SPEC.md](../SPEC.md) | Complete local-alpha requirements, stack, revised memory system, milestones, and acceptance gates. | active | handoff, requirements, alpha |
| [README.md](../README.md) | Local startup, source PR prerequisites, workspace contents, and first-run prompt. | active | onboarding, setup, handoff |
| [nutshell-vault/_INDEX.md](_INDEX.md) | Sole routing catalog of all active managed Markdown files. | active | control, index, routing, retrieval |
| [nutshell-vault/CURRENT_TASK.md](CURRENT_TASK.md) | One current feature brief and observed PR state; initially idle. | active | control, task, pull-requests |
| [nutshell-vault/architecture/GITHUB_CONTRACT.md](architecture/GITHUB_CONTRACT.md) | Repository record schemas, provenance, GitHub authority, checks, and synchronization semantics. | active | architecture, github, repository-format, provenance |
| [nutshell-vault/architecture/SOURCES.md](architecture/SOURCES.md) | Primary GitHub references for permissions, events, checks, merge status, and rulesets. | active | architecture, sources, github, authentication |
| [nutshell-vault/architecture/STACK_SOURCES.md](architecture/STACK_SOURCES.md) | Primary references for the selected implementation stack and runtime tooling. | active | architecture, sources, stack, runtime |
| [nutshell-vault/architecture/SYSTEM.md](architecture/SYSTEM.md) | Runtime boundaries, storage ownership, access checks, and durable synchronization. | active | architecture, runtime, storage, authorization |
| [nutshell-vault/decisions/2026-11-26-local-alpha-execution.md](decisions/2026-11-26-local-alpha-execution.md) | Finalized local execution scope and separation of source PRs from product credentials. | accepted | decision, architecture, local-alpha, integration |
| [nutshell-vault/decisions/2026-11-26-single-index-active-task.md](decisions/2026-11-26-single-index-active-task.md) | Finalized single-router, single-task, relevant-decision, and archive workflow. | accepted | decision, workflow, memory, retrieval |
| [nutshell-vault/decisions/2026-11-26-fixture-receipt-outbox.md](decisions/2026-11-26-fixture-receipt-outbox.md) | Transactional fixture receipts, immutable projections, and publication guards. | accepted | decision, fixture, synchronization |
| [nutshell-vault/decisions/2026-11-26-fixture-setup-proposals.md](decisions/2026-11-26-fixture-setup-proposals.md) | Revision-bound fixture setup proposals, configuration grants, and signed delivery recovery. | accepted | decision, fixture, onboarding, authorization |
| [nutshell-vault/decisions/2026-11-27-workspace-layout-preferences.md](decisions/2026-11-27-workspace-layout-preferences.md) | Versioned recursive pane state, account and repository scope, and responsive fitting. | accepted | decision, workspace, panes, preferences |
| [nutshell-vault/decisions/2026-11-27-vault-context-budget.md](decisions/2026-11-27-vault-context-budget.md) | Revision selection, mandatory estimated token budget, and historical lookup boundaries. | accepted | decision, memory, retrieval, budget |
| [nutshell-vault/decisions/2026-12-26-account-sign-in.md](decisions/2026-12-26-account-sign-in.md) | Independent account creation and the GitHub read requirement for every workspace participant. | accepted | decision, accounts, github, permissions |
| [nutshell-vault/decisions/2026-12-26-private-provider-owners.md](decisions/2026-12-26-private-provider-owners.md) | Personal and organization GitHub App registration, isolated SMTP, local capture and manual sync. | accepted | decision, integration, github, email, privacy |
| [nutshell-vault/decisions/2026-12-25-source-check-policy.md](decisions/2026-12-25-source-check-policy.md) | Owner-only trigger for the trusted GitHub source validator. | accepted | decision, workflow, github, checks |
| [nutshell-vault/decisions/2026-12-27-hosted-deployment.md](decisions/2026-12-27-hosted-deployment.md) | Private release stages, enrollment, compatible rollback and recovery gates. | accepted | decision, operations, hosting, recovery |
| [nutshell-vault/design/BRAND.md](design/BRAND.md) | Exact product name, slogan, supplied logo, and asset placement. | active | design, brand, assets |
| [nutshell-vault/design/UI_ACCEPTANCE.md](design/UI_ACCEPTANCE.md) | Visual review, viewport, keyboard, contrast, and accessibility verification requirements. | active | design, ui, qa, contrast, accessibility |
| [nutshell-vault/design/UI_GUIDE.md](design/UI_GUIDE.md) | The fifteen exact visual and interaction requirements supplied by the user. | active | design, ui, source-spec |
| [nutshell-vault/design/UI_IMPLEMENTATION.md](design/UI_IMPLEMENTATION.md) | Implementation details for panes, editor, graph, typography, and responsive behavior. | active | design, ui, interaction, markdown, accessibility |
| [nutshell-vault/features/auth-permissions/CONTEXT.md](features/auth-permissions/CONTEXT.md) | Sessions, GitHub App OAuth and rotation, repository access, workspace roles and invitations. | active | feature, auth, permissions, isolation |
| [nutshell-vault/features/github-sync/CONTEXT.md](features/github-sync/CONTEXT.md) | Signed fixture publication, immutable GitHub comparisons, setup, and Checks. | active | feature, github, synchronization, provider |
| [nutshell-vault/features/memory-vault/CONTEXT.md](features/memory-vault/CONTEXT.md) | Vault validation, revision-aware retrieval, changed-path analysis, and source task checks. | active | feature, memory, retrieval, index |
| [nutshell-vault/features/messaging/CONTEXT.md](features/messaging/CONTEXT.md) | Shared conversations, direct messages, private groups and history access. | active | feature, messaging, access, collaboration |
| [nutshell-vault/features/product-history/CONTEXT.md](features/product-history/CONTEXT.md) | Indexed product relationships, retained semantic history, original revision links, and private screenshot evidence. | active | feature, history, entities, evidence |
| [nutshell-vault/features/tasks-notes/CONTEXT.md](features/tasks-notes/CONTEXT.md) | Repository tasks, date-only deadlines, structured notes, collaboration permissions, and save conflicts. | active | feature, tasks, notes, collaboration |
| [nutshell-vault/features/workspace-editor/CONTEXT.md](features/workspace-editor/CONTEXT.md) | Indexed workspace, pane layout, Markdown editor, private drafts, simulated proposals, and graphs. | active | feature, ui, editor, codemirror, graph |
| [nutshell-vault/product/OVERVIEW.md](product/OVERVIEW.md) | Product purpose, account landing page and isolated alpha preview. | active | product, purpose, scope, brand |
| [nutshell-vault/runs/ACCEPTANCE.md](runs/ACCEPTANCE.md) | Local setup, application, provider, and source PR verification evidence. | active | verification, acceptance, evidence |
| [nutshell-vault/runs/HOSTED_RELEASE.md](runs/HOSTED_RELEASE.md) | PowerShell operator commands, private rehearsal, provider settings, off-site recovery and separate launch. | active | operations, hosting, release, recovery |
| [nutshell-vault/runs/PRIVATE_RELEASE.md](runs/PRIVATE_RELEASE.md) | Real-account startup, agent walkthrough, health, data protection, recovery and external limits. | active | verification, operations, recovery, release |
| [nutshell-vault/templates/NOTE.md](templates/NOTE.md) | Required metadata and four-section shape for concise durable notes. | active | template, note, decision |
| [nutshell-vault/templates/TASK.md](templates/TASK.md) | Current-task fields, lead ownership, overwrite rules, and reset semantics. | active | template, task, control |
| [nutshell-vault/workflows/GIT_WORKFLOW.md](workflows/GIT_WORKFLOW.md) | Real source feature PR lifecycle, small commits, and guarded merge cleanup. | active | workflow, git, pull-requests, task-lifecycle |
| [nutshell-vault/workflows/LOCAL_SETUP.md](workflows/LOCAL_SETUP.md) | Local environment and source PR preflight, commands, and operational requirements. | active | workflow, setup, preflight, local-alpha, pull-requests |
| [nutshell-vault/workflows/MEMORY_PROTOCOL.md](workflows/MEMORY_PROTOCOL.md) | Reading order, selective context, note hygiene, supersession, and archive upkeep. | active | workflow, memory, retrieval, task |

## Consequences

Add, rename, supersede, or archive a note together with its row update. Never list archived or inactive notes here, and never omit active files to hit a size target. Default reads and link expansion exclude archive; historical research requires explicit scope. Validation may enumerate paths and metadata without loading all bodies into an agent session.

## Affected files

The table is the complete active managed Markdown scope. Root handoff documents are exempt from the vault note format/length target. Non-Markdown assets and code are referenced by the relevant notes rather than duplicated in this catalog.
