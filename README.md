<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**Unlock the full physiology potential of your Xiaomi Mi Band — a zero-server Android & iOS Mobile App (plus optional Docker self-hosting), with open sports science and zero subscriptions.**

[English](README.md) · [繁體中文](README.zh-TW.md)

**[Website](https://cmwang.dev/miband-pulse/)** · **[Live Demo](https://cmwang.dev/miband-pulse/demo/)** · **[Download APK / IPA](https://github.com/chiehmin/miband-pulse/releases/latest)** · **[Metrics & Formulas Wiki](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms)** · **[iOS Sideload Guide](docs/ios-sideload.md#english-guide)**

[![Latest Release](https://img.shields.io/github/v/release/chiehmin/miband-pulse?style=flat&label=Release&color=10b981)](https://github.com/chiehmin/miband-pulse/releases/latest)
[![CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=flat&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-6b7280?style=flat)](LICENSE)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)

</div>

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/readme-hero.png" alt="MiBand Pulse — Desktop &amp; Mobile Today Dashboard (Dark Theme)" width="100%" />
  <br />
  <sub><b>Today Dashboard (Dark)</b> · Recovery, Strain &amp; Sleep rings, Overnight HRV, Resting HR, SpO₂, Health Monitor Radar, Sleep Depth &amp; HR + Steps Curve</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-mobile.png" alt="MiBand Pulse — Mobile App 4-Tab Overview (Today, Trends, Activity &amp; Settings)" width="100%" />
  <br />
  <sub><b>Standalone Mobile App (4 Tabs · Android / iOS)</b> · Today (Dark), Trends &amp; 7D/30D Compare (Light), Activity &amp; VO₂ max (Dark), and Mi Cloud Settings (Dark)</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-trends.png" alt="MiBand Pulse — Desktop 30-Day Baseline Trends &amp; Comparison (Light Theme)" width="100%" />
  <br />
  <sub><b>Long-Term Trends (Light)</b> · Today vs. 7D vs. 30D Baseline Table, 30-Day Recovery vs. Strain, Overnight HRV, Resting HR &amp; Stress × HRV Correlation</sub>
</p>

---

## Why MiBand Pulse?

Modern Xiaomi wearables (like **Mi Band 11** / **Mi Band 10 Pro** and Xiaomi watches) already capture rich raw signals — continuous heart rate, resting HR, daytime stress, sleep stages, SpO₂, workouts, and overnight **HRV** — yet the default companion app leaves two gaps:

1. **Missing readiness, stress & training load insights:** Official Mi Fitness lacks baseline-driven HRV Recovery, Health Monitor anomaly alerts, Stress × HRV correlation, Banister TRIMP Strain, ACWR weekly load balance, Today vs. 7D/30D baseline tables, and elevation-aware VO₂ max / Fitness Age.
2. **Restricted Apple Health bridge on iOS:** Overnight HRV and complete readiness data are not exported to Apple Health, preventing iPhone users from feeding band metrics into third-party analytics apps.

### What MiBand Pulse Calculates

Every metric is implemented transparently in [`packages/core/src/analytics/`](packages/core/src/analytics), shared identically across Mobile and Server, and organized across **4 clean tabs** (`Today`, `Trends`, `Activity`, `Settings`):

| Metric | What It Measures |
|---|---|
| **Recovery (`0–100%`) & 7-Day HRV Status** | Overnight `ln(HRV)` (45%), resting HR (30%), Sleep Score (25%) & low-SpO₂ penalty vs. your 60-day baseline, plus a 7-day HRV adaptation band |
| **Health Monitor (Body Anomaly Radar)** | Watches 4 overnight vitals (RHR, `ln(HRV)`, median SpO₂ ≥3 readings & breath rate) vs. your MAD-Winsorized 60-day baseline; escalates `Watch` / `Alert`, auto-caps target strain at `0–25%` on Alert, and shields marginal noise during jet lag |
| **Cardiovascular Strain (`0–100%` / `0–21`)** | Sex-specific Banister exponential TRIMP with quadratic light-movement ramp, 15-min off-wrist protection, 5 HR zones & ambient hourly steps overlay |
| **Sleep Score, Depth & Jet-Lag Guard** | Borbély Process S dynamic sleep need + Deep/REM/efficiency, onset latency, awakenings, bedtime regularity (social jetlag), breathing rate & cross-timezone protection |
| **Daytime Stress & HRV Link** | All-day stress curve, recovery balance score, high-stress duration, and personal Stress × Next-Day HRV correlation |
| **Today vs. 7D vs. 30D Comparison** | Leakage-free `[D-7..D-1]` & `[D-30..D-1]` comparison table across 9 recovery & activity metrics with polarity-aware deltas |
| **Elevation-Aware VO₂ max & Fitness Age** | Flat outdoor run (ACSM) & brisk walk (Rockport) calibration with automatic hill & forgotten-timer filtering, per-workout VO₂ max & FRIEND age norms |
| **Training Load (ACWR) & Workouts** | 7-day acute vs. 28-day chronic balance, weekly Z2+ cardio goal, sport-filterable workout logs with expandable HR zones/pace/elevation/SpO₂ & Flex-HR calorie burn |

### Spotlight: Health Monitor (Body Anomaly Radar)

Multi-vital autonomic shifts often appear **1–2 days before** you feel feverish or overtrained. Every morning, [`calculateHealthMonitor`](packages/core/src/analytics/healthMonitor.ts) screens four overnight signals against your personal 60-day MAD-Winsorized baseline (requiring `≥ 7` baseline days to avoid first-week false alarms):

- **4 Tracked Overnight Signals:** Resting HR (`z ≥ +1.5 / +2.0` & `+3 / +4 bpm`), overnight `ln(HRV)` (`z ≤ -1.0 / -1.5`), overnight median SpO₂ (`< 95% / < 94%` or `≥ 2.5%` personal drop), and respiratory rate (`≥ 20 / ≥ 21 br/min` or personal spike).
- **Tiered Alerts & Auto Strain Cap:** Escalates cleanly across `Normal` → `Watch Closely` → `Rest Advised` (`alert`). When `Rest Advised` triggers, today's **Target Strain automatically caps at `0–25%` (`0.0–5.3`)**.
- **Cross-Timezone Jet-Lag Protection:** During flights crossing `≥ 3 hours` of timezone offset, marginal RHR/HRV-only `Watch` alerts are suppressed while all `Alert`, SpO₂, and respiratory-rate alerts remain active.
- 👉 **[Preview an Alert Day in the Live Demo](https://cmwang.dev/miband-pulse/demo/?lang=en&preview=alert)** · 📖 **[Full Radar Thresholds & Rules (Wiki)](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms#8-health-monitor-body-anomaly-radar)**

> 📖 **Full Equations, Thresholds & System Architecture:** Read the **[GitHub Wiki — Metrics & Algorithms](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms)** and **[Architecture & Self-Hosting](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting)**.

> **Disclaimer:** MiBand Pulse is an open-source wellness and training analytics tool, **not a medical device**.

---

## Quick Start (Standalone Mobile App — Zero Server)

Install MiBand Pulse directly on your phone with **no NAS, Docker, or backend server**. Your 120-day HR/SpO₂ history and 1-year sleep/workout history stay on-device in SQLite, with Xiaomi credentials secured in **Android Keystore (AES-256-GCM) / iOS device-only Keychain**.

### Android (`.apk`)
- 👉 **[Download Latest Signed Android APK](https://github.com/chiehmin/miband-pulse/releases/latest)** · ✨ **[Add Stable Channel to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2F%257B%2522id%2522%253A%2522dev.cmwang.mibandpulse%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fgithub.com%252Fchiehmin%252Fmiband-pulse%2522%252C%2522author%2522%253A%2522chiehmin%2522%252C%2522name%2522%253A%2522MiBand%2520Pulse%2522%252C%2522additionalSettings%2522%253A%2522%257B%255C%2522includePrereleases%255C%2522%253Afalse%252C%255C%2522fallbackToOlderReleases%255C%2522%253Atrue%252C%255C%2522apkFilterRegEx%255C%2522%253A%255C%2522miband-pulse-%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B-android%255C%255C%255C%255C.apk%2524%255C%2522%257D%2522%257D)**
- Signed with a persistent release key — future versions notify you in-app and upgrade cleanly in place without losing history or login.

### iOS (`.ipa` via AltStore)
- ✨ **[One-Tap Add to AltStore](https://cmwang.dev/miband-pulse/#altstore-source)** (`https://cmwang.dev/miband-pulse/altstore-source.json`)
- 👉 **[Download Latest Unsigned iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest)** · 📖 **[Full iOS Sideloading Guide](docs/ios-sideload.md#english-guide)**
- Uses a free Apple ID (no paid Developer account required) via **AltStore** or **Sideloadly**, with Wi-Fi auto-refresh via AltServer.

### First-Time Mi Account Setup
1. Open **Settings → Mi Fitness Account**, enter your Xiaomi Email/Phone/ID and Password, and tap **Sign In to Mi Account**.
2. Complete **Email or SMS OTP (2FA)** or **Captcha** inline if Xiaomi prompts for verification.
3. MiBand Pulse auto-detects your regional Mi Health shard (e.g. `sg`, `cn`, `us`, `de`, `ru`, `i2`), pulls today's metrics in seconds, and finishes a **60-day background backfill** for your personal baselines.

<details>
<summary><b>🧪 Nightly Builds (Pre-release Testing)</b> — Rolling preview APK (Obtainium), iOS AltStore &amp; Web Demo Nightly</summary>

Nightly builds are published automatically after passing CI + Android Emulator smoke tests, display `vX.Y.Z-nightly+<sha>` in Settings, and never affect stable updates:
- **Web Demo Nightly** *(live preview of `main`)*: https://cmwang.dev/miband-pulse/demo/nightly/
- **Nightly Pre-release:** https://github.com/chiehmin/miband-pulse/releases/tag/nightly
- **Android Nightly (Obtainium One-Tap):** [Add Nightly to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2F%257B%2522id%2522%253A%2522dev.cmwang.mibandpulse%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fgithub.com%252Fchiehmin%252Fmiband-pulse%2522%252C%2522author%2522%253A%2522chiehmin%2522%252C%2522name%2522%253A%2522MiBand%2520Pulse%2520Nightly%2522%252C%2522additionalSettings%2522%253A%2522%257B%255C%2522includePrereleases%255C%2522%253Atrue%252C%255C%2522fallbackToOlderReleases%255C%2522%253Atrue%252C%255C%2522filterReleaseTitlesByRegEx%255C%2522%253A%255C%2522%255ENightly%2520Preview%255C%2522%252C%255C%2522releaseTitleAsVersion%255C%2522%253Atrue%252C%255C%2522versionExtractionRegEx%255C%2522%253A%255C%2522%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B-nightly%255C%255C%255C%255C%252B%255B0-9%255D%252B%255C%2522%252C%255C%2522versionDetection%255C%2522%253Atrue%252C%255C%2522refreshBeforeDownload%255C%2522%253Atrue%252C%255C%2522apkFilterRegEx%255C%2522%253A%255C%2522miband-pulse-nightly-android%255C%255C%255C%255C.apk%2524%255C%2522%257D%2522%257D) · Direct APK: [`miband-pulse-nightly-android.apk`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk)
- **iOS Nightly (AltStore):** [One-Tap Nightly Channel on Website](https://cmwang.dev/miband-pulse/#nightly-channel) · Direct IPA: [`miband-pulse-nightly-ios-unsigned.ipa`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa)
- **iOS Nightly AltStore Source URL** *(AltStore → Sources → `+`)*:
  ```text
  https://cmwang.dev/miband-pulse/altstore-nightly-source.json
  ```

</details>

---

## Optional: Self-Hosted Server (Docker / Node.js)

If you specifically want **24/7 scheduled sync**, **Family Multi-User isolation**, an **iPhone Safari PWA** (never expires after 7 days), or **iOS Shortcuts → Apple Health HRV export**, you can self-host the Node.js / Docker server (`linux/amd64` & `linux/arm64`).

<details>
<summary><b>🐳 Quick Docker Compose snippet</b> — or read the full Self-Hosting Guide on the Wiki</summary>

```yaml
services:
  miband-pulse:
    image: ghcr.io/chiehmin/miband-pulse:latest
    pull_policy: always
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    environment:
      - TZ=Asia/Taipei
      - API_AUTH_PASSWORD=
    volumes:
      - ./data:/app/data
```

Start with `docker compose up -d` and open `http://localhost:3000`.

</details>

👉 **[Architecture, Docker, Node.js, Multi-User, Apple Health & Env Vars (Wiki)](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting)**

---

## Privacy & Security

- **Zero third-party health servers:** Your Mi credentials and health data connect **only** to official Xiaomi endpoints (`account.xiaomi.com`, `sts-hlth.io.mi.com`, `hlth.io.mi.com`, `*.hlth.io.mi.com`). Mobile `MiHttpPlugin` enforces HTTPS + domain allowlisting and strips auth headers across redirects.
- **Encrypted credentials at rest:** Xiaomi session tokens are encrypted using **Android Keystore (AES-256-GCM) / iOS device-only Keychain** (excluded from backups) on mobile, or **AES-256-GCM** encrypted credential storage inside SQLite on self-hosted servers (using a local `0600` secret key). Your Xiaomi password is never saved to disk.
- **Optional cookieless usage stats:** To count active installs and upgrades, the app sends anonymous heartbeats to [Umami](https://umami.is/) — `install` once on first open, `app_updated` once per version upgrade (`from_version` → `version`), and (once Xiaomi setup & sync finish) at most one `daily_active` per day and one `monthly_active` per month — tagged with a **random install ID** generated locally (self-hosted servers use one random instance ID). `daily_active` includes platform, normalized app version (e.g. `0.2.3` or `0.2.3-nightly`), UI language/theme, screen resolution, Mi cloud region, resolved public wearable model name (e.g. `Xiaomi Smart Band 11 NFC`, or whitelisted `miwear.watch.*` slug fallback — never serial/MAC/nickname), 7-day workout count, whether overnight HRV is available, and a coarse install-age bucket. Ad-hoc events report Mi login step outcomes (`success` / `challenge` / coarse error category), deduplicated sync error categories, and manual region switches. Requests go directly to Umami Cloud first and only fall back to an author-hosted Cloudflare Workers relay (`mp-edge.chiehmin18.workers.dev`) forwarding the identical anonymous payload when Umami Cloud is unreachable. No cookies, and never any Xiaomi ID, email, device serial/MAC, or raw health data. The app also checks GitHub Releases for updates. You can toggle off anonymous analytics anytime in **Settings**.

---

## Support, Acknowledgments & License

- ☕ **[Buy Me a Coffee via PayPal](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)** *(optional — MiBand Pulse is 100% free, open-source, and ad-free)*
- **Acknowledgments:** Xiaomi Passport crypto (`SkippedRC4`, `MiCloudSigner`, STS `clientSign`) and payload keys were inspired by [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync).
- **Development:** Run `npm test`, `npm run typecheck`, `npm run build`, and `npm run build:mobile` — full build & mobile dev commands are documented on the [Wiki](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting#local-development--mobile-builds).
- **License:** Copyright © 2026 **Chieh-Min Wang (chiehmin)** — licensed under **[CC BY-NC-SA 4.0](LICENSE)** (Attribution-NonCommercial-ShareAlike 4.0 International).
