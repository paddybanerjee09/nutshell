---
id: product-overview
date: "2026-12-26"
status: active
tags: [product, purpose, scope, brand]
---

## Context

**Nutshell — Your codebase. In a Nutshell.**

Nutshell helps technical and nontechnical teammates understand AI-assisted GitHub projects. The local alpha brings repository memory, product history, drafting, and collaboration into one workspace.

## Decision

Connect concise shared repository memory with product history, a workspace editor and graph, and lightweight tasks and notes. Agents update relevant knowledge alongside code, with source links and explicit uncertainty.

Use the local-first execution decision in [the finalized note](../decisions/2026-11-26-local-alpha-execution.md). [SPEC.md](../../SPEC.md) owns scope, stack, and acceptance. Follow [UI_GUIDE.md](../design/UI_GUIDE.md) exactly; preserve the supplied logo and exact name/slogan.

The signed-out account homepage uses the original logo, the exact slogan, a linked guide to the Vault, Memory Graph, Product Map and recorded changes, and an About section. The diagram links to public descriptions on the page. It reads no repository or session data. Get started opens signup when email is enabled. Sign in opens the existing login route. An email-only installation explains that GitHub connections are off.

The [Agents & CLI guide](../../apps/web/src/app/product-guide.tsx) follows an illustrative calendar change from the initial map and matching baseline to the reviewed pull request and indexed timeline. Link to `/#agents-and-cli` or `/#cli`. The guide describes agent sessions, CLI commands, repository access and personal downloads. Examples are plain text. The capture example uses `--preview` and the upload instructions are separate. Account download copy follows the configured email capability.

Only the isolated local alpha includes the Orbit Garden demo and its preview navigation. The preview reuses the read-only Markdown editor and Memory Graph with bundled synthetic notes.

## Consequences

The [acceptance ledger](../runs/ACCEPTANCE.md) has observed application, simulated-provider, live-provider, and source-PR results. Use source links and evidence to interpret product and architecture claims.

## Affected files

- [SPEC.md](../../SPEC.md) — requirements and completion gates.
- [UI_GUIDE.md](../design/UI_GUIDE.md) — visual contract.
- [Logo](../../assets/brand/nutshell-logo.png) — supplied original, unchanged.
- [Entry routing](../../apps/web/src/app/page.tsx), [account landing page](../../apps/web/src/app/landing-page.tsx), [layout](../../apps/web/src/app/landing.css) and [alpha dataset](../../apps/web/src/app/marketing-preview-data.ts).
- [_INDEX.md](../_INDEX.md), [CURRENT_TASK.md](../CURRENT_TASK.md), and relevant indexed feature notes.
