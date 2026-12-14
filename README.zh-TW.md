<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**補足小米手環原廠 App 的進階分析缺口——零伺服器、裝了就能用的 Android / iOS 獨立手機 App（亦支援選配 Docker 自架），公開透明計算恢復度、異常雷達、全天壓力、運動負荷、睡眠深度與體能年齡，免訂閱、資料完全自主。**

[English](README.md) · [繁體中文](README.zh-TW.md)

**[專案官網](https://cmwang.dev/miband-pulse/)** · **[線上試玩 Demo](https://cmwang.dev/miband-pulse/demo/)** · **[下載 APK / IPA](https://github.com/chiehmin/miband-pulse/releases/latest)** · **[指標演算法 Wiki](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-TW)** · **[iOS 側載指南](docs/ios-sideload.md#繁體中文指南)**

[![Latest Release](https://img.shields.io/github/v/release/chiehmin/miband-pulse?style=flat&label=Release&color=10b981)](https://github.com/chiehmin/miband-pulse/releases/latest)
[![CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=flat&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-6b7280?style=flat)](LICENSE)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)

</div>

---

## 畫面預覽

<p align="center">
  <img src="docs/screenshots/zh-TW/readme-hero.png" alt="MiBand Pulse 桌面與手機今日總覽（深色主題）" width="100%" />
  <br />
  <sub><b>今日總覽（深色主題）</b> · 恢復度／負荷／睡眠圓環、夜間 HRV、靜息心率、血氧 SpO₂、身體異常雷達、睡眠深度與心率＋步數曲線</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-TW/readme-mobile.png" alt="MiBand Pulse 手機 App 四大分頁畫面預覽（今日、趨勢、活動、設定）" width="100%" />
  <br />
  <sub><b>獨立手機 App（4 大分頁 · Android / iOS）</b> · 今日總覽（深色）、趨勢與 7/30 天對比（淺色）、活動與體能年齡（深色）、小米雲端與設定（深色）</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-TW/readme-trends.png" alt="MiBand Pulse 桌面版 30 天個人基準線趨勢與多期對比（淺色主題）" width="100%" />
  <br />
  <sub><b>長期個人基準線趨勢（淺色主題）</b> · 今日 vs. 7 天 vs. 30 天多期對照表、30 天恢復度／負荷、夜間 HRV、靜息心率與壓力×HRV 關聯</sub>
</p>

---

## 為什麼要做 MiBand Pulse？

新款小米穿戴裝置（例如 **小米手環 11**、**小米手環 10 Pro** 與小米手錶）硬體本身已經能完整量測連續心率、靜息心率、日間壓力、睡眠分期、血氧 SpO₂、運動軌跡與夜間 **HRV**，但原廠軟體生態仍有兩大缺口：

1. **原廠 App 缺少長週期生理趨勢與訓練負荷評估**：官方 Mi Fitness 偏重單日步數與睡眠摘要，缺少個人 30–60 天基準線 HRV 恢復度、身體異常雷達、壓力×隔夜 HRV 關聯、Banister TRIMP 負荷、今日 vs. 7/30 天多期對照、ACWR 訓練平衡與海拔校正 VO₂ max／體能年齡。
2. **無法完整接入 iOS Apple Health**：官方 Mi Fitness 並未將夜間 HRV 與完整恢復指標同步至 Apple Health，導致 iPhone 使用者難以直接把這些手環數據交給第三方健康分析 App 使用。

### 支援的核心健康指標

所有演算法皆在 [`packages/core/src/analytics/`](packages/core/src/analytics) 以無黑箱純函式實作，手機端與自架端運算結果完全一致，並清楚整理於 **4 大分頁**（`今日`、`趨勢`、`活動`、`設定`）：

| 指標 | 計算內容說明 |
|---|---|
| **Recovery 恢復度與 7 日 HRV 狀態** | 夜間 `ln(HRV)`（45%）、靜息心率（30%）、睡眠表現（25%）與低血氧懲罰對照個人 60 天基準線，並以 7 日 HRV 平衡狀態區分短期波動與真實趨勢 |
| **身體異常雷達（Health Monitor）** | 持續監測 4 項夜間指標（靜息心率、`ln(HRV)`、夜間血氧中位數與呼吸頻率）對照 MAD 抗干擾 60 天基準；分級預警（`留意變化` / `建議減量休息`）、警示日自動將建議負荷鎖定在 `0–25%`，並內建跨時區防誤報 |
| **Strain 心血管負荷與心率步數** | 分性別 Banister 指數 TRIMP、輕量活動二次漸進曲線、15 分鐘離腕保護、Zone 1–5 心率區間與每小時步數疊加曲線 |
| **睡眠分數、深度指標與跨時區保護** | 參考 Borbély Process S 動態需求，加上入睡耗時、夜間醒來、作息規律（週末時差）、呼吸速率品質與跨時區飛行防呆保護 |
| **全天壓力與 HRV 關聯分析** | 視覺化全天壓力曲線、恢復平衡分數與高壓時段占比，並自動對照高壓日與隔夜 HRV 變化 |
| **今日 vs. 7 天 vs. 30 天多期對比** | 排除當日（無自我稀釋）的 `[D-7..D-1]` 與 `[D-30..D-1]` 9 項生理／活動指標分組對照表 |
| **海拔校正 VO₂ max 與體能年齡** | 嚴格依近 60 天平地戶外跑（ACSM）或快走（Rockport）推估，自動排除起伏地形與忘記停錶，並對照 FRIEND 同齡分級常模 |
| **訓練負荷（ACWR）、運動紀錄與熱量** | 7/28 天負荷平衡與每週 Z2+ 有氧目標、可依運動類型篩選並展開心率區間／配速／海拔／血氧的運動清單，以及全天 Flex-HR 熱量估算 |

### 亮點功能：身體異常雷達（Health Monitor）

過度疲勞、熬夜發炎或感冒初期的自律神經偏移，往往比自覺不適早 **1–2 天**出現。[`calculateHealthMonitor`](packages/core/src/analytics/healthMonitor.ts) 每天自動以近 60 天 **MAD 抗離群值個人基準**（需滿 `≥ 7` 天才啟用 Z-score，避免首週誤報）掃描四項夜間生理指標：

- **四維夜間監測**：靜息心率（`z ≥ +1.5 / +2.0` 且 `+3 / +4 bpm`）、夜間 `ln(HRV)`（`z ≤ -1.0 / -1.5`）、夜間主睡眠血氧中位數（`< 95% / < 94%` 或較個人基準掉 `≥ 2.5%`）與夜間呼吸頻率（`≥ 20 / ≥ 21 次/分` 或顯著升高）。
- **分級預警 × 自動調降負荷**：依偏離程度分為 `正常` → `留意身體變化（Watch）` → `建議減量休息（Alert）`；一旦進入 `Alert`，系統會自動將當日 **建議負荷目標鎖定在 `0–25%`（`0.0–5.3`）**，提醒優先休息補水。
- **跨時區飛行保護**：偵測到跨越 `≥ 3 小時` 時區飛行後的生理適應期間，會自動過濾單純 RHR/HRV 的邊界 `Watch` 雜訊，同時完整保留所有 `Alert` 與低血氧／呼吸異常預警。
- 👉 **[一鍵試看線上 Demo 異常警示日](https://cmwang.dev/miband-pulse/demo/?lang=zh-TW&preview=alert)** · 📖 **[完整雷達判定公式與門檻（Wiki）](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-TW#8-%E8%BA%AB%E9%AB%94%E7%95%B0%E5%B8%B8%E9%9B%B7%E9%81%94health-monitor)**

> 📖 **完整數學公式、門檻參數與系統架構**：請見 **[GitHub Wiki — 健康指標與演算法詳解](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-TW)** 與 **[系統架構與自架部署指南](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-TW)**。

> **免責聲明：** MiBand Pulse 為開源運動健康與自我追蹤工具，**並非醫療器材**。

---

## 快速開始（獨立手機 App — 零伺服器免自架）

不需要 NAS、Docker 或後端主機，直接在手機安裝即可使用。手機本機 SQLite 會保存近 120 天高頻心率／血氧與一年份睡眠／運動紀錄，小米登入憑證加密存放於 **Android Keystore（AES-256-GCM）／ iOS 僅限本機 Keychain**。

### Android（`.apk`）
- 👉 **[前往 GitHub Releases 下載最新正式簽章 Android APK](https://github.com/chiehmin/miband-pulse/releases/latest)** · ✨ **[一鍵加入 Obtainium 正式版自動更新](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2F%257B%2522id%2522%253A%2522dev.cmwang.mibandpulse%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fgithub.com%252Fchiehmin%252Fmiband-pulse%2522%252C%2522author%2522%253A%2522chiehmin%2522%252C%2522name%2522%253A%2522MiBand%2520Pulse%2522%252C%2522additionalSettings%2522%253A%2522%257B%255C%2522includePrereleases%255C%2522%253Afalse%252C%255C%2522fallbackToOlderReleases%255C%2522%253Atrue%252C%255C%2522apkFilterRegEx%255C%2522%253A%255C%2522miband-pulse-%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B-android%255C%255C%255C%255C.apk%2524%255C%2522%257D%2522%257D)**
- 採用固定簽章金鑰，未來新版會於 App 內自動提醒並直接覆蓋升級，不遺失歷史資料與登入狀態。

### iOS（`.ipa` 透過 AltStore 側載）
- ✨ **[一鍵加入 AltStore 官方軟體源](https://cmwang.dev/miband-pulse/#altstore-source)**（`https://cmwang.dev/miband-pulse/altstore-source.json`）
- 👉 **[前往 GitHub Releases 下載最新未簽章 iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest)** · 📖 **[完整 iOS 側載指南](docs/ios-sideload.md#繁體中文指南)**
- 免付費 Apple Developer 帳號，使用免費 Apple ID 透過 **AltStore** 或 **Sideloadly** 即可安裝（AltStore + AltServer 可於同區網 Wi-Fi 自動續簽與檢查更新）。

### 初次連結小米帳號
1. 開啟底部 **「設定 → 小米運動健康帳號」**，輸入你的小米帳號（Email／手機／ID）與密碼並登入。
2. 若小米觸發 **二階段驗證（Email／簡訊 OTP）** 或 **圖形驗證碼**，直接在表單內輸入即可完成。
3. 系統會優先快速探測所屬小米區域節點（如台灣落在 `sg`），幾秒內拉出「今日」數據後，於背景自動補齊 **60 天歷史基準線**。

<details>
<summary><b>🧪 Nightly 測試版（搶先體驗／發版前實測）</b> — Obtainium 自動更新 APK、iOS AltStore 軟體源 &amp; 網頁 Nightly Demo</summary>

Nightly 預覽版在通過 CI 與 Android 模擬器開機測試後自動發佈，設定頁會標示 `vX.Y.Z-nightly+<sha>`，完全不影響正式版更新：
- **網頁版 Nightly Demo** *（即時預覽 `main` 最新介面）*：https://cmwang.dev/miband-pulse/demo/nightly/
- **Nightly Pre-release 頁面：** https://github.com/chiehmin/miband-pulse/releases/tag/nightly
- **Android Nightly（Obtainium 一鍵訂閱）：** [一鍵加入 Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2F%257B%2522id%2522%253A%2522dev.cmwang.mibandpulse%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fgithub.com%252Fchiehmin%252Fmiband-pulse%2522%252C%2522author%2522%253A%2522chiehmin%2522%252C%2522name%2522%253A%2522MiBand%2520Pulse%2520Nightly%2522%252C%2522additionalSettings%2522%253A%2522%257B%255C%2522includePrereleases%255C%2522%253Atrue%252C%255C%2522fallbackToOlderReleases%255C%2522%253Atrue%252C%255C%2522filterReleaseTitlesByRegEx%255C%2522%253A%255C%2522%255ENightly%2520Preview%255C%2522%252C%255C%2522releaseTitleAsVersion%255C%2522%253Atrue%252C%255C%2522versionExtractionRegEx%255C%2522%253A%255C%2522%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B-nightly%255C%255C%255C%255C%252B%255B0-9%255D%252B%255C%2522%252C%255C%2522versionDetection%255C%2522%253Atrue%252C%255C%2522refreshBeforeDownload%255C%2522%253Atrue%252C%255C%2522apkFilterRegEx%255C%2522%253A%255C%2522miband-pulse-nightly-android%255C%255C%255C%255C.apk%2524%255C%2522%257D%2522%257D) · 直接下載 APK：[`miband-pulse-nightly-android.apk`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk)
- **iOS Nightly（AltStore）：** [官網 Nightly 通道一鍵加入](https://cmwang.dev/miband-pulse/#nightly-channel) · 直接下載 IPA：[`miband-pulse-nightly-ios-unsigned.ipa`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa)
- **iOS Nightly AltStore 軟體源網址** *（於 AltStore → 軟體源 → `+` 貼上即可）*：
  ```text
  https://cmwang.dev/miband-pulse/altstore-nightly-source.json
  ```

</details>

---

## 選配：自架伺服器（Docker / Node.js）

如果你需要 **24 小時定時背景同步**、**家庭多帳號隔離共用**、**iPhone Safari PWA（永久免每 7 天續簽）**，或想用 **iOS 捷徑將夜間 HRV 寫入 Apple Health**，也可以在 Linux、macOS、Synology NAS 或樹莓派上以 Docker / Node.js 自架後端（支援 `linux/amd64` & `linux/arm64`）。

<details>
<summary><b>🐳 快速 Docker Compose 範例</b> — 完整步驟請參考 Wiki 自架指南</summary>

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

執行 `docker compose up -d` 後瀏覽 `http://localhost:3000`。

</details>

👉 **[系統架構、Docker、Node.js、多使用者家庭帳號、Apple Health 與環境變數完整教學（Wiki）](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-TW)**

---

## 隱私與安全設計

- **健康資料零中繼伺服器：** 你的小米憑證與所有健康／運動數據僅直接連線至小米官方伺服器（`account.xiaomi.com`、`sts-hlth.io.mi.com`、`hlth.io.mi.com`、`*.hlth.io.mi.com`）。手機版 `MiHttpPlugin` 亦強制 HTTPS 與小米域名白名單，跨主機重新導向會自動剝離認證標頭。
- **靜態加密儲存：** 小米登入後的 Session 憑證在手機端存於 **Android Keystore（AES-256-GCM）／ iOS 僅限本機 Keychain**（排除雲端備份），自架版則以 **AES-256-GCM** 加密存入 SQLite；小米登入密碼絕不寫入硬碟。
- **可關閉的匿名使用統計：** 為了統計實際活躍的安裝與升級數，App 會向 [Umami](https://umami.is/) 傳送匿名心跳：首次安裝送一次 `install`、跨版本升級時送一次 `app_updated`（含 `from_version` → `version`），待小米帳號設定與同步完成後，每天最多一次 `daily_active`、每月最多一次 `monthly_active`，並附上**在本機隨機產生的安裝 ID**（自架伺服器則由所有瀏覽器共用同一組隨機 instance ID）。`daily_active` 內容包含平台、正規化版號（如 `0.2.3` 或 `0.2.3-nightly`）、介面語系／主題、螢幕解析度、小米區域、經白名單解析的手環市售型號名稱（如 `Xiaomi Smart Band 11 NFC`，未收錄時退回公開型號代碼 `miwear.watch.*`，絕不含序號／MAC／自訂名稱）、近 7 天運動次數、是否有夜間 HRV，以及安裝天數區間；單次事件包含小米登入步驟結果（成功／驗證／錯誤分類）、去重後的同步錯誤分類與手動切換區域。請求預設直連 Umami Cloud，僅在網路受阻時自動改經作者維護的 Cloudflare Workers 中繼（`mp-edge.chiehmin18.workers.dev`）轉發完全相同的匿名內容。不使用 Cookie，絕不含任何小米帳號、Email、裝置序號或個人健康數值；App 也會自動檢查 GitHub Releases 新版。你可隨時於 **「設定」** 中一鍵關閉匿名統計。

---

## 支持專案、致謝與授權

- ☕ **[透過 PayPal 請我喝杯咖啡](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)** *（選配贊助 — MiBand Pulse 完全免費開源、無廣告）*
- **致謝：** 小米 Passport 加密協議（`SkippedRC4`、`MiCloudSigner`、STS `clientSign` 與欄位規格）參考自開源專案 [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync)。
- **開發與本機編譯：** 可執行 `npm test`、`npm run typecheck`、`npm run build`、`npm run build:mobile` — 完整本機與行動端編譯步驟請見 [Wiki](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-TW#本機開發與行動端編譯指令)。
- **授權條款：** Copyright © 2026 **Chieh-Min Wang (chiehmin)** — 採用 **[CC BY-NC-SA 4.0](LICENSE)**（姓名標示－非商業性－相同方式分享 4.0 國際）授權。
