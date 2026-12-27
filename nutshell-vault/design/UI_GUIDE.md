---
id: design-ui-guide
status: active
date: 2026-12-26
tags: [design, ui, source-spec]
source_spec: true
---

# Nutshell UI Guide

## Context

The owner updated the original dark brief on 26 December 2026. Keep charcoal and violet as the primary colors, lighten the interface and use transparent PNG branding. Preserve the document-centered interaction model. See [BRAND.md](BRAND.md) and [SPEC.md](../../SPEC.md).

## Decision

- Apply [TOKENS.css](TOKENS.css) directly. Use white documents, pale recessed surfaces (#f5f5f9 and #f9f9fc), charcoal ink (#1e1e27), a charcoal ribbon (#20202b) and violet (#6242ce) actions, selections, links and focus indicators. Keep a white label on solid violet. Use the brighter violet family for dark surfaces.
- Use a single hairline between regions. Reserve a stronger border for interactive fields. Preserve the 4px button, input and tag radii, 6px menus and cards, 8–12px dialogs and previews, and the 15% violet tint for tags. Avoid gradient UI fills, glows, heavy shadows, capsule navigation and decorative card grids.
- Lead the public page with a single-row navigation, the exact slogan **Your codebase. In a Nutshell.** at 48–64px on desktop, one primary action and a navigable explanation of the product. Keep all example repository content confined to the explicit test harness. Present the agent workflow and CLI as a readable reference. Give account forms a clear path back and explain GitHub access at signup.
- Use system sans-serif at 12–13px in dense trees and chrome, 16px with 1.6 line height and a 700px measure for documents. Use locally available monospace faces for paths, commands and source.
- Preserve the 40px icon ribbon, collapsible docked sidebars, recursive central panes with tabs and 24px status bar with 11px metadata. Use 16–18px Lucide outline icons with 1.5px stroke and accessible names.
- Keep live Markdown syntax on the cursor line and preserve source bytes. Provide the 560px keyboard command palette with fuzzy search, shortcut hints and clear focus restoration.
- Show note links and documented product relationships separately. Use 1px vector edges, round nodes, violet highlights, 20% opacity for unrelated nodes and accessible navigation with pan and zoom. Respect reduced motion.

### Retrieve the relevant supplement

- For marketing, panes, editor behavior, graph semantics, commands, or status, read the relevant section of [UI_IMPLEMENTATION.md](UI_IMPLEMENTATION.md).
- For contrast observations, test criteria, or screenshot evidence, read the relevant section of [UI_ACCEPTANCE.md](UI_ACCEPTANCE.md).
- [TOKENS.css](TOKENS.css) is imported by the web app.

## Consequences

Verify the responsive layout, focus order, rendered contrast, truthful statuses and access boundaries on the actual build. Record observations in the acceptance ledger.

## Affected files

- `nutshell-vault/design/UI_GUIDE.md` — canonical user requirements and interpretation.
- `nutshell-vault/design/UI_IMPLEMENTATION.md` — scoped interaction guidance.
- `nutshell-vault/design/UI_ACCEPTANCE.md` — contrast notes and future verification.
- `nutshell-vault/design/BRAND.md` and `nutshell-vault/design/TOKENS.css` — brand and reference tokens.
- `SPEC.md` and `apps/web/` implement this contract.
