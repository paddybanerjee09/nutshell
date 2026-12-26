---
id: design-ui-acceptance
status: active
date: 2026-12-26
tags: [design, ui, qa, contrast, accessibility]
---

# Nutshell UI Acceptance Guidance

## Context

This active guidance supports the canonical [UI_GUIDE.md](UI_GUIDE.md) and scoped [UI_IMPLEMENTATION.md](UI_IMPLEMENTATION.md). It records calculated contrast values and criteria for reviewing the current interface. See the [acceptance ledger](../runs/ACCEPTANCE.md) for product checks.

## Decision

### Contrast on the lighter surfaces

The following ratios use the relative luminance of the two solid sRGB colors, without compositing. Check the rendered state as well, including hover, disabled, invalid and keyboard focus.

| Use | Foreground | Background | Ratio |
| --- | --- | --- | --- |
| Body | `#30303b` | `#ffffff` | 13.03:1 |
| Muted chrome | `#616172` | `#f5f5f9` | 5.58:1 |
| Primary action | `#ffffff` | `#6242ce` | 6.58:1 |
| Toolbar icons | `#c3c3d2` | `#20202b` | 9.25:1 |
| Field border | `#9393a4` | `#ffffff` | 3.02:1 |

Keyboard operation, visible focus, useful names, readable errors, and reduced-motion support are baseline implementation requirements independent of any visual-conformance claim. Retain decorative hairlines while giving essential controls sufficient identifying content and clear focus. Audit actual controls rather than declaring the whole palette “accessible.”

Primary references: [W3C text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [W3C non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html), and [W3C target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html). Ratios are calculations from the supplied colors, not measurements of an already built application.

### Implementation acceptance checklist

Record pass/fail and concrete evidence after implementation. These are future checks; no box is pre-completed in this starter.

#### Visual fidelity

- [ ] Main canvas, chrome, hover, selected/input, accent/tint, border, graph-edge, palette-row, subtitle, and icon values match the authoritative user brief in `UI_GUIDE.md` exactly in the baseline.
- [ ] The ribbon measures `40px`; the status bar `24px`; the desktop palette `560px`; text sizes, line-height, readable width, icon stroke/size, and radii match the brief.
- [ ] No generic dashboard card grid, capsule navigation, gradient UI, glow, thick borders, or heavy shadows have replaced the requested workspace language.
- [ ] Tinted tags retain `15%` violet alpha and `4px` corners. Where a card is needed, it uses the permitted `6px` radius without redefining the layout.
- [ ] Marketing has a single-row navigation, exact slogan, solid violet CTA and a keyboard-accessible illustrated index.
- [ ] The supplied logo source is unchanged. Transparent PNG derivatives appear in the product and as its favicon.

#### Layout and real interactions

- [ ] Both sidebars collapse and dock; recursive splits work horizontally and vertically beyond a fixed two-pane layout when the viewport can fit them.
- [ ] Splitting below the minimum usable size leaves the document available as a tab and explains the limit; resizing/restoring never loses work or places controls offscreen.
- [ ] Tab activation, closing, moving, and focus restoration work with keyboard and pointer. Unsaved buffers survive layout changes.
- [ ] The command palette searches, invokes real commands, shows right-aligned shortcut badges, uses `#ece9fc` row highlights, and closes with focus restoration.
- [ ] Memory Graph and Product Map identify their data sources and relationship meanings; no layout proximity or note link is presented as an inferred code dependency.
- [ ] Graph nodes are circular; default edges are `1px #3a3a3a`; hover highlights use `#6242ce`; unrelated nodes become exactly `20%` opaque in the baseline.
- [ ] Pan/zoom, fit/reset, pause, keyboard/list navigation, and touch inspection work; reduced motion produces a stable, non-animated view.
- [ ] Marketing-preview interactions are real and fixture data is labeled. Preview actions cannot modify a real repository.

#### Editor and data integrity

- [ ] Live preview hides only presentation tokens on non-cursor lines and reveals them on the exact cursor line; Source and Read modes remain available.
- [ ] Selection across decorated syntax, multiple cursors, clipboard operations, undo/redo, IME composition, combining marks, and emoji preserve the actual source.
- [ ] Opening, scrolling, and moving the cursor do not rewrite Markdown or create undo history. Frontmatter, fences, escaped tokens, incomplete syntax, and whitespace survive.
- [ ] Raw HTML/MDX, unsafe URLs, malicious labels, and unauthorized image references cannot execute or silently fetch arbitrary content.
- [ ] Save, conflict, offline, PR, indexing, and demo states are truthful; counters derive from content rather than seeded numbers.

#### Screenshots and access checks

- [ ] Capture desktop marketing and workspace views at `1440×900` and `1280×800`, including editor-plus-graph, open docks, and a recursive split.
- [ ] Capture tablet behavior at `1024×768` and `768×1024`, including dock overlays and the palette.
- [ ] Capture mobile behavior at `390×844` and `320×740`, including source editing, graph navigation, and the open menu/palette. The functional app has no accidental horizontal page overflow.
- [ ] Capture hover, active selection, focus, empty, loading, error/offline, and selected-graph-node states; record intentional marketing-edge cropping separately.
- [ ] Complete a keyboard-only path through navigation, a note, the palette, a split, the graph/list mode, and a dialog; no focus trap or pointer-only dependency remains.
- [ ] Check zoom/reflow, screen-reader labels and status announcements, and reduced-motion behavior. Glyph size is not mistaken for click-target size.
- [ ] Record contrast findings from the real rendered UI without claiming baseline AA compliance. If an optional high-contrast mode exists, test and label it separately.

Keep screenshots and implementation evidence in the destination prescribed by `SPEC.md`. Do not fabricate screenshots or mark behavior complete before the running application demonstrates it.

### Earlier Windows browser evidence

Firefox checked six viewport sizes including narrow layouts and the 720×450 reflow viewport. After Windows paging recovery, native Chrome 200% zoom reached the actual landing page and workspace at a 711px CSS viewport and device pixel ratio 2. The landing page and workspace document scroll widths matched their respective content widths of 703px and 711px. The workspace command palette opened a managed Markdown note. Chrome DevTools composition in CodeMirror preserved Japanese text, a combining mark, and emoji in an exactly saved private draft. The API confirmed canonical source stayed unchanged. Screenshots are in the local verification directory. Chrome shut down gracefully. OS keyboard IME remains unverified. [Acceptance ledger](../runs/ACCEPTANCE.md) and [DevTools input protocol](https://chromedevtools.github.io/devtools-protocol/tot/Input/).

## Consequences

The owner requested the lighter palette. Earlier screenshots describe the previous appearance. Report failed, blocked, and unrun checks honestly. A screenshot baseline or an automated score alone does not prove visual fidelity, correct editing behavior, or accessibility.

## Affected files

- `nutshell-vault/design/UI_GUIDE.md` — canonical values and behaviors checked here.
- `nutshell-vault/design/UI_IMPLEMENTATION.md` — interaction rules checked here.
- `nutshell-vault/design/UI_ACCEPTANCE.md` — this verification guidance.
- `nutshell-vault/design/BRAND.md` and `nutshell-vault/design/TOKENS.css` — related design references; root `SPEC.md` owns delivery requirements.
- Future UI tests and screenshot evidence — use the destinations prescribed by `SPEC.md`; no evidence is fabricated here.
