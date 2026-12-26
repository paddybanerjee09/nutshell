---
id: design-brand
status: active
date: 2026-12-26
tags: [design, brand, assets]
---

# Nutshell Brand Reference

## Context

This active brand guidance preserves the supplied identity for the Nutshell starter and its future application. It is a usage contract, not a claim that application branding has been implemented. The user's original image is the source of truth; [UI_GUIDE.md](UI_GUIDE.md) owns the surrounding visual system.

## Decision

### Name and slogan

- **Product name:** Nutshell
- **Exact slogan:** Your codebase. In a Nutshell.

Keep the slogan's words, capitalization, and both periods. It may wrap visually, but do not rewrite it as “Your code, in a nutshell,” change the casing, or replace it with a generic AI productivity promise. Use **Nutshell** consistently in navigation, authentication, repository pages, document titles, and accessible names.

Nutshell helps people understand and collaborate on AI-assisted GitHub projects through shared repository knowledge, product history, and related team work. Describe those functions concretely. Avoid claims that a generated map is complete, that a repository is secure because it is documented, or that users understand the architecture merely because a graph exists.

### Supplied artwork is the source of truth

The canonical supplied asset in this starter is:

`assets/brand/nutshell-logo.png`

Keep this 567 × 523 opaque original unchanged. The owner requested a transparent PNG for every product placement. The approved design remains the shell, cloud, code window and linked nodes in charcoal and violet. Use the background-removed derivative in `assets/brand/nutshell-transparent.png` for product imagery and its 64px PNG export in `apps/web/src/app/icon.png` for browser tabs. Preserve proportions, internal highlights and transparent margins. Use no white tile, CSS filter, mask or blend mode.

### Accessible use

When the image is the only content of a home link, give the link a name such as **Nutshell home**. When adjacent visible text already names the brand and link, treat the image as decorative for assistive technology to avoid repeating the same name. Do not pack the slogan into alt text for a logo button.

The transparent artwork may be used in marketing and authentication at a larger scale. All interactive controls around it still need visible focus and readable labels. Do not assume the image's decorative colors satisfy the contrast requirements of neighboring text or controls.

### Visual language around the brand

Apply the authoritative palette and dimensions in `UI_GUIDE.md`:

- White documents, charcoal navigation and headings, pale recessed areas and violet actions from the shared tokens.
- Hairline dividers, small radii, quiet typography, and monochrome Lucide controls.
- No decorative gradient surfaces, glow, oversized pill controls, or generic dashboard-card composition.

The allowed tinted tag treatment remains `rgba(127, 109, 242, 0.15)` with a `4px` radius. Preserve that specific exception rather than applying a blanket ban to every object described as a “pill.”

### Copy and truthful states

Use short, concrete labels: **Vault**, **Memory Graph**, **Product Map**, **History**, **Tasks**, and **Team notes** where those features are present. A Memory Graph shows note relationships; a Product Map shows declared product entities and relationships. Neither label implies a complete dependency graph of the code.

Separate **Saved locally**, **PR pending**, **Indexed**, and deployment states. Label example content **Demo**. Avoid “All synced,” “Up to date,” or success badges without evidence from the actual data flow. Do not use fictional activity, people, repository access, or history to make an empty workspace look established.

### Brand acceptance

- [ ] The asset at `assets/brand/nutshell-logo.png` matches the supplied original byte-for-byte.
- [ ] PNGs keep the complete artwork visible and have transparent corners.
- [ ] Small-size uses are legible or use the documented text/navigation fallback.
- [ ] Product name and exact slogan are correct.
- [ ] The logo’s internal shading has not spread into gradient UI decoration.
- [ ] Accessible names are useful without duplicate brand announcements.

## Consequences

Keep source and web exports distinct. Confirm the PNG favicon is served and the logo is legible against both light and charcoal surfaces.

## Affected files

- `assets/brand/nutshell-logo.png` — supplied original, copied unchanged.
- `nutshell-vault/design/BRAND.md` — this brand guidance.
- `nutshell-vault/design/UI_GUIDE.md`, `UI_IMPLEMENTATION.md`, and `UI_ACCEPTANCE.md` — related notes in this directory.
- `assets/brand/nutshell-transparent.png`, `apps/web/src/app/icon.png` and `apps/web/src/app/brand.tsx` — web exports and shared placement.
