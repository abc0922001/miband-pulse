---
name: i18n-ui-audit
description: >-
  Audits visual & layout consistency across all supported MiBand Pulse languages
  (zh-TW, zh-CN, en, and any future locales) using both static copy-width/placeholder
  unit tests and real Headless Chrome DOM geometry checks (overflow, badge wrapping,
  card header wrapping, button wrapping, and cross-locale card height parity). Use
  whenever adding a new language, editing i18n strings or landing-page copy, or
  changing responsive CSS layouts.
---

# MiBand Pulse Cross-Locale UI Consistency Audit

Ensures every supported language (`zh-TW`, `zh-CN`, `en`, and future locales registered in `SUPPORTED_LANGUAGES`) stays equally crisp, single-line, and visually balanced on both narrow phones (`390px`) and desktop (`1280px`).

## 1. Two-Layer Verification Workflow

### Layer 1 — Fast Static Copy Budgets & Placeholder Parity (Runs in CI)

```bash
npx vitest run packages/web/src/__tests__/i18n.test.ts scripts/site-i18n.test.mjs
```

Automatically enforces:
- **100% key parity** across `SUPPORTED_LANGUAGES` and zero blank translations.
- **Exact `{placeholder}` parity** (`{n}`, `{days}`, `{version}`, `{val}`, `{pts}`, etc.) so no locale drops or misspells an interpolation variable.
- **Weighted display-width budgets** (`CJK ≈ 1.7`, `Latin = 1.0`) for:
  - Compact status badges/pills (`≤ 21`)
  - Card header titles (`≤ 24`)
  - Compact 2-column form labels & buttons (`≤ 22`)
  - Paired single-row `title + badge/button` headers on `390px` mobile (`≤ 34`–`36`)
- **Landing page parity**: exact element counts across locales, zero legacy `lang="zh"`, and localized screenshot presence.

### Layer 2 — Real Headless Chrome DOM Geometry Audit

```bash
node .agents/skills/i18n-ui-audit/scripts/audit-i18n-layout.mjs
```

Useful options:
- `--skip-build`: reuse an existing `_site/` build for fast iteration.
- `--langs zh-TW,en`: audit a specific subset of locales.
- `--strict`: fail with exit code `1` on cross-locale card height drift warnings too.
- `--max-height-drift 36`: customize the allowed height spread across locales (default `42px`).
- `--json`: emit machine-readable JSON output.

What the DOM auditor checks automatically across `today`, `trends`, `activity`, `settings` (mobile `390px` + desktop `1280px`) and the landing page (`390px` + `1280px`):
1. **Horizontal overflow**: `documentElement.scrollWidth <= window.innerWidth`.
2. **Badge / pill single-line integrity**: uses `Range.getClientRects()` on every `span.rounded-full`, `.ver-pill`, `.nightly-pill`, `.selfhost-pill`, and `.pill` to ensure zero multi-line text wraps.
3. **Action button wrapping**: verifies compact `<button>` / `.btn` elements stay single-line without awkward text wraps.
4. **Cross-locale header wrap parity**: compares every flex card header (`title` + `badge/button`) across all locales and fails if one locale wraps onto two rows while another stays single-row.
5. **Cross-locale card height parity**: flags cards whose rendered height diverges across locales beyond the threshold so verbose translations are caught early.

## 2. Standard Remediation Playbook

When either layer flags an issue:

1. **Tighten the copy first** (prefer crisp native idioms over literal word-for-word translations — e.g., `Weekly Load` + `Productive` instead of `Weekly Activity Balance` + `Productive · Building Fitness`; `Connected` instead of `Connected to Mi Cloud`; `Good: 40.1–45.6` instead of `Age norm (Good): 40.1–45.6`).
2. **Fix layout primitives only if copy is already minimal** (e.g. `whitespace-nowrap`, `shrink-0`, symmetric `flex: 1 1 auto` buttons on mobile).
3. **Re-run both layers** until zero hard failures remain.
4. **Refresh localized screenshots** using the companion `site-screenshots` skill:
   ```bash
   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs
   ```
   and visually verify the updated screenshots with `read_file`.
