---
name: umami-triage
description: >-
  Queries MiBand Pulse Umami Cloud analytics via the official REST API to triage
  login failures, OTP/captcha loops, sync errors, adoption funnels, and device/version
  distributions, then maps anomalies back to the codebase. Use whenever the user asks
  to inspect Umami logs, analyze login/OTP/sync error rates, check adoption or device
  models, or investigate a user bug report against production telemetry.
---

# MiBand Pulse Umami Triage

API-first telemetry triage workflow for MiBand Pulse (`ce747077-7657-4d7a-bb01-34db0f8cce28`).
**Never open a browser to scrape Umami** — always use the official Umami Cloud REST API via [scripts/query-umami.mjs](./scripts/query-umami.mjs).

## 1. Run the Triage Query Script

From the repository root, run:

```bash
node .agents/skills/umami-triage/scripts/query-umami.mjs
```

Useful options:
- `--days 7` / `--hours 24`: query a single custom window (default queries both 24h and 7d side by side).
- `--sessions 8`: inspect more recent failing sessions (default: 5).
- `--json`: emit structured JSON instead of Markdown.
- `--check-config`: verify API key discovery without making network calls.

### Credential Resolution & Fail-Fast Behavior

The script searches for `UMAMI_API_KEY` in this order (never committed to git — `.env.*` is gitignored):
1. `process.env.UMAMI_API_KEY`
2. `<repo-root>/.env.local`
3. `~/.config/miband-pulse/umami.env`

If no key is configured, the script exits with code `2` and prints the exact 2-step setup command. **Stop and relay those setup instructions to the user** — do not launch a browser subagent.

Optional overrides:
- `UMAMI_WEBSITE_ID` (defaults to `ce747077-7657-4d7a-bb01-34db0f8cce28`)
- `UMAMI_API_ENDPOINT` (defaults to `https://api.umami.is/v1`)

## 2. Triage Analysis SOP

After running the script, analyze the output in this exact order:

1. **Funnel & Health Snapshot (24h vs 7d)**
   - Compare `install` → `mi_login_result (status=success)` conversion and `daily_active` / `app_updated` volume.
   - Flag any sudden spike in `mi_login_result (status=error)` or `sync_error`.
2. **De-noise: Unique Sessions vs Raw Events**
   - Always distinguish **unique failing sessions** from **raw error count** (a single stuck user tapping Submit 30 times inflates raw counts dramatically).
   - Prioritize bugs trapping multiple independent new installs (`0 success` across repeated retries).
3. **Slice & Contrast (Failing vs Succeeding Sessions)**
   - Break down failures by `step` (`password` / `otp` / `captcha`), `error_code`, `version`, `platform` (`android` / `ios` / `web`), `region`, and `country` / `language`.
   - Check whether errors occur only on old versions (fixed in a newer release) or still appear on the latest release.
4. **Map Anomalies Back to the Codebase**
   - **`error_code=other` > 25%**: inspect `classifyErrorMessage()` in `packages/web/src/lib/analytics/errorClassifier.ts` — new upstream/localized error strings are probably falling through unclassified.
   - **`mi_login_result` (`step=otp` / `captcha` / `password`)**: inspect `packages/core/src/miclient/auth/{passport,otp,sts}.ts`, `packages/web/src/components/settings/MiAccountCard.tsx`, and `packages/mobile/src/native/mobileBackend.ts`.
   - **`sync_error`**: inspect `packages/core/src/miclient/client.ts`, `packages/mobile/src/native/mobileSync.ts`, and `packages/server/src/sync/scheduler.ts`.
   - **Device model `unknown` or raw slug**: inspect `packages/core/src/miclient/deviceModels.ts` and `sanitizeAnalyticsDeviceModel()` in `packages/web/src/lib/analytics/errorClassifier.ts`.
   - **Version / upgrade anomalies (`app_updated`)**: inspect `packages/web/src/lib/appUpdate.ts` and `packages/web/src/lib/analytics/heartbeat.ts`.

## 3. Output Report Format

Present findings concisely in this structure:
1. **Funnel Summary Table** (24h vs 7d: installs, login attempts/success/error, unique failing sessions, sync errors).
2. **Top Error Clusters** ranked by severity (**P0** = blocking login/onboarding across multiple users on latest version; **P1** = degraded sync/feature or single-platform regression; **P2** = old-version tail or telemetry classification gap).
3. **Suspected Root Cause & Code Pointers** (clickable file paths + exact line ranges).
4. **Recommended Next Action** (code fix, classification update, or release follow-up).
