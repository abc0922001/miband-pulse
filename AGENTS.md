# AGENTS.md — MiBand Pulse Engineering & Release Guide

## Repository Architecture
Monorepo using npm workspaces (`Node >= 22.13.0`, TypeScript, Vitest, Vite, Capacitor):
- `packages/core` (`@miband-pulse/core`) — Pure physiology/analytics engine (Recovery, Strain, Sleep, Stress, Training Load, VO₂ Max, Energy, Health Monitor, Period Comparison, Travel/Timezone attribution), Xiaomi Mi Fitness auth/crypto/data client (`MiDataClient`), unified SQLite DDL/codec (`src/storage/schema.ts`, `sqlCodec.ts`), parsers, and shared sync engine. Zero Node-only runtime dependencies so it runs identically on Server and Mobile WebView.
- `packages/server` (`@miband-pulse/server`) — Self-hosted Hono HTTP server, multi-user SQLite storage (`node:sqlite`), AES-256-GCM credential encryption, scheduled background sync, and server-side telemetry claim/ack deduplication.
- `packages/web` (`@miband-pulse/web`) — Shared React 19 + Tailwind CSS v4 frontend used by Docker/Server PWA, GitHub Pages Demo, and Capacitor Mobile apps, including cookieless Umami telemetry (`src/lib/analytics/{identity,errorClassifier,umamiTransport,heartbeat}.ts` via `src/lib/analytics.ts`).
- `packages/mobile` (`@miband-pulse/mobile`) — Standalone Capacitor Android/iOS app using on-device SQLite, native Keystore/Keychain credentials, and direct native HTTPS (`MiHttpPlugin`) to Xiaomi endpoints.
- `site/` & `scripts/` — Static landing page (`cmwang.dev/miband-pulse`), AltStore source generator, version sync, architecture boundary checker (`lint:arch`), and Umami telemetry verification script.

## Safety & Local Workspace Rules
- **Never mutate or commit `data/`**: `data/miband-pulse.db` and `data/.secret` hold local user data. For read-only diagnostics against real data, always copy to a temporary scratch folder outside the repo and delete the scratch copy when done.
- **Never commit local Xcode signing team**: Keep `DEVELOPMENT_TEAM = ...` in `packages/mobile/ios/App/App.xcodeproj/project.pbxproj` (and generated `Podfile.lock` / `contents.xcworkspacedata`) uncommitted locally so CI unsigned IPA builds stay clean.
- **Never log or transmit PII**: Never print or send Xiaomi tokens, passwords, emails, `userId`, `did`, `sn`, `mac`, or user-editable device aliases. Telemetry device models must always pass strict public model validation (`sanitizeDeviceModel` / `sanitizeAnalyticsDeviceModel`), sending either a curated marketing name (e.g. `Xiaomi Smart Band 11 NFC`) or a whitelisted public slug (`miwear.watch.*`).
- **Keep version numbers synchronized**: Never edit versions manually in only one file. Use `scripts/sync-version.mjs` and always verify with `npm run version:check`.
- **Android SQLite `execSQL` restriction (`@capacitor-community/sqlite` + `sqlcipher-android`)**: NEVER run row-returning `PRAGMA` statements (e.g. `PRAGMA journal_mode = WAL;`, `PRAGMA busy_timeout = 5000;`) via `conn.execute()`, and NEVER join statements with `"; "` instead of `";\n"` — Android `sqlcipher-android` throws `Queries can be performed using SQLiteDatabase query or rawQuery methods only.` and bricks startup. Always call `conn.query(...)` wrapped in non-fatal `try/catch`, keep `SCHEMA_VERSION` in `packages/core/src/storage/schema.ts` aligned with SQLite schema migrations (`scripts/android-smoke-test.sh` reads it dynamically), and keep the Android SQLite contract test in `packages/mobile/src/__tests__/sqliteStore.test.ts` green.
- **Keep privacy docs aligned**: Whenever Umami telemetry events, endpoints, or properties change in `packages/web/src/lib/analytics/`, update `packages/web/src/lib/locales/{en,zh-TW,zh-CN}.ts`, `site/index.html`, `README.md`, `README.zh-TW.md`, and `scripts/verify-umami.mjs` in the same change.

## Standard Verification Commands
```bash
npm run version:check
npm run lint:arch
npm run typecheck
npm test
npm run telemetry:verify
npm run build
npm run build:mobile
```

## Pre-Release Testing Checklist (Release 前必檢清單)
Before bumping the version, creating a `v*` release tag, or publishing Docker / Android APK / iOS IPA artifacts, **every item below must be completed and verified**:

1. **Static & Automated Suite**
   - `npm run version:check` passes with all package, iOS, and Android version files in sync.
   - `npm run lint:arch` passes with zero layer-boundary violations, browser globals in Core, circular imports, or DDL drift.
   - `npm run typecheck` passes across all 4 workspaces (`core`, `server`, `web`, `mobile`, including Core tests).
   - `npm test` passes with zero failures (`core`, `server`, `web`, `mobile`, `scripts`).
   - `npm run build` and `npm run build:mobile` succeed cleanly.
2. **Telemetry Protocol & CORS Verification**
   - Run `npm run telemetry:verify` and verify HTTP 200 CORS preflights for `https://localhost` (Android), `capacitor://localhost` (iOS), and `http://localhost:3000` (Server), plus local Umami wire contract (`x-umami-cache` chaining & schema).
   - When verifying live Umami Cloud ingestion, target a dedicated staging site via `UMAMI_TEST_WEBSITE_ID=<test-uuid> npm run telemetry:verify` so automated runs never pollute production metrics.
3. **Real Xiaomi Account API Verification (真實帳號 API 實測)**
   - Run a live sync check against a real Xiaomi Mi Fitness account (first checking the local-only encrypted QA store at `~/.config/miband-pulse-qa/` — stored outside git with `0700`/`0600` permissions — by loading credentials read-only into an `:memory:` DB, or prompting the user to sign in if absent/expired; never mutating `data/`).
   - Verify:
     - Regional shard discovery (`discoverRegion`) selects the expected host (e.g. `sg.hlth.io.mi.com` for Taiwan/Singapore).
     - Health & sport sync returns real sleep, HRV, resting HR, SpO₂, steps, calories, and workouts.
     - `/app/v1/source/get_source_list` resolves the user's real wearable marketing name (or public model code `miwear.watch.*` fallback) with virtual sources and PII stripped.
     - Computed `DailyOverview` (`recentWorkouts7d`, `hasRecentHrv`, Recovery/Strain/Sleep) and assembled `daily_active` payload match reality.
4. **Automated Android Emulator Smoke Test & Nightly Pre-Release Gate (Android 模擬器自動化 + Nightly 實機驗收)**
   - Every PR and push runs the **Android Emulator Smoke Test** (`android-smoke` in `.github/workflows/mobile.yml`) which installs the built release APK on a KVM Android emulator, launches `dev.cmwang.mibandpulse/.MainActivity`, and asserts zero fatal crashes or SQLite startup failures.
   - **Nightly-before-Release rule:** Before creating any stable `vX.Y.Z` release tag, publish/update the rolling **`nightly` pre-release** (automatically updated on `main` push or via `gh workflow run mobile.yml --ref <branch>`) and have the user install and manually test both `miband-pulse-nightly-android.apk` and `miband-pulse-nightly-ios-unsigned.ipa` on real Android & iOS hardware. Only tag and publish the stable `vX.Y.Z` release after the user confirms the Nightly build passes on-device!
   - Confirm zero uncaught runtime/React errors (`pageerror` / console errors), clean login → sync → dashboard rendering, and expected Umami event timing (`install` on boot; `daily_active` + `monthly_active` only after setup & sync settle).
5. **Release Packaging Hygiene**
   - Verify `git status` excludes local Xcode signing (`DEVELOPMENT_TEAM`) and `data/`.
   - Confirm GitHub Actions workflows (`CI & Docker`, `Mobile`, `Deploy Pages`) pass after pushing the commit/tag.
