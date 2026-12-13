---
name: site-screenshots
description: >-
  Automatically captures fresh, localized WebP & PNG app screenshots from the latest
  MiBand Pulse Demo build across every supported language (zh-TW, zh-CN, en, and any
  future locales registered in SUPPORTED_LANGUAGES) using headless Chrome CDP. Use
  whenever the user asks to refresh or regenerate landing page / AltStore screenshots,
  sync preview images with UI changes, or add screenshots for a newly added language.
---

# MiBand Pulse Localized Screenshot Generator

Automates capturing up-to-date landing page & AltStore screenshots directly from the latest `@miband-pulse/web` Demo build so every supported language shows authentic, current UI screens instead of stale English-only captures.

## 1. Run the Capture Script

From the repository root, run:

```bash
node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs
```

What this does automatically (zero external npm packages required — uses Node 22 built-in HTTP + WebSocket CDP, system Chrome/Chromium, and `cwebp`/`ffmpeg`):

1. Builds `@miband-pulse/core` and the latest Demo bundle (`packages/web/dist`).
2. Auto-discovers every locale registered in `SUPPORTED_LANGUAGES` inside `packages/web/src/lib/i18n.ts` (`zh-TW`, `zh-CN`, `en`, plus any future locales).
3. Serves the built Demo on an ephemeral `127.0.0.1` port and drives Headless Chrome via CDP with exact viewports, DPR, locale override, and dark/light theme:
   - `desktop-today.webp` — `1280×804 @ 1.5x` (`1920×1206`, dark theme, `?tab=today`)
   - `today.webp` — `414×860 @ 2x` (`828×1720`, dark theme, `?tab=today`)
   - `trends.webp` — `414×860 @ 2x` (`828×1720`, light theme, `?tab=trends`)
   - `activity.webp` — `414×860 @ 2x` (`828×1720`, dark theme, `?tab=activity`)
   - `settings.webp` — `414×860 @ 2x` (`828×1720`, dark theme, `?tab=settings`)
4. Encodes optimized WebP files into `site/screenshots/<lang>/<shot>.webp`.
5. Syncs the fresh English PNGs to `docs/screenshots/<shot>.png` (including `desktop-trends.png`) so AltStore (`altstore-source.json`) and `<img onerror>` fallbacks stay current.
6. Composes fresh framed README showcase mockups (`readme-hero.png`, `readme-mobile.png`, `readme-trends.png`) for both `README.md` (`docs/screenshots/readme-*.png`) and `README.zh-TW.md` (`docs/screenshots/zh-TW/readme-*.png`) directly in Headless Chrome.

### Useful CLI Options

- `--langs zh-TW,zh-CN`: capture only specific locales.
- `--shots today,trends`: capture only specific views (skips README composites).
- `--readme-langs en,zh-TW`: specify which locales get framed README composite mockups (default `en,zh-TW`).
- `--no-readme`: skip regenerating README composite mockups.
- `--skip-build`: reuse an existing `packages/web/dist` Demo build for faster iteration.
- `--no-sync-docs`: update `site/screenshots/<lang>/*.webp` only without modifying `docs/screenshots/*.png`.
- `--chrome /path/to/chrome`: explicitly specify the Chrome/Chromium executable (or set `CHROME_PATH`).
- `--quality 84`: tune WebP encoding quality (`50`–`100`, default `84`).
- `--dry-run`: verify Chrome & WebP encoder availability and print the capture plan without writing files.

## 2. Visual Verification Checklist (Required!)

After running the script, **always inspect at least one desktop screenshot and one mobile screenshot per changed locale using `read_file`** to confirm:

1. **Localized copy**: headers, metric labels, recovery status pills, and navigation tabs match the target language (no missing translations or wrong locale).
2. **Fonts & wrapping**: CJK text (`zh-TW` / `zh-CN`) renders crisply without clipped badges, overflow, or awkward line breaks.
3. **Complete render**: SVG recovery/strain/sleep rings, Recharts bar/line trend charts, and Settings cards have finished animating (zero loading skeletons or blank cards).
4. **Theme contrast**: `desktop-today`, `today`, `activity`, and `settings` are in dark theme; `trends` is in light theme.

## 3. Adding a New Language in the Future

When a new locale (e.g. `ja`) is added to `SUPPORTED_LANGUAGES` in `packages/web/src/lib/i18n.ts`:

1. Run `node .agents/skills/i18n-ui-audit/scripts/audit-i18n-layout.mjs` (see `i18n-ui-audit` skill) to verify zero overflow, badge/header wrapping, or height drift across the new locale.
2. Run `node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --langs ja` to generate `site/screenshots/ja/*.webp`.
3. Add the locale entry to `LANG_META` (and `SHOT_ALTS`) in `site/index.html` and add its `<button data-lang-option="ja">` in `#langMenu`.
4. Update `scripts/site-i18n.test.mjs` and run `npm test && npm run build:pages` to confirm every localized screenshot file exists and passes verification.
