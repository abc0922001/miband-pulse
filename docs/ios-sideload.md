# iOS Sideload 安裝指南 / iOS Sideloading Guide (`.ipa`)

[繁體中文](#繁體中文指南) · [English](#english-guide)

---

<a id="繁體中文指南"></a>

## 繁體中文指南

每一版 MiBand Pulse 在 [GitHub Releases](https://github.com/chiehmin/miband-pulse/releases/latest) 都會自動編譯並附上 **未簽章真機版 `.ipa`**（檔名格式：`miband-pulse-x.y.z-ios-unsigned.ipa`，ARM64，支援 iOS 15.0+）。

這個 `.ipa` 不使用任何付費 Apple Developer 專屬權限（不需要 Push、iCloud 或 App Groups），因此可以直接用**免費 Apple ID** 搭配常見側載工具重新簽章安裝到 iPhone 上，零伺服器即可運作。

### 方法 A（最推薦）：加入 AltStore 官方軟體源（自動更新）

先在電腦與 iPhone 安裝好 **[AltStore](https://altstore.io/)**，直接訂閱我們的官方軟體源，以後就不需要手動下載 `.ipa`——每次釋出新版時，AltStore 會自動顯示更新通知、一鍵升級且完整保留本機資料：

- 👉 **在 iPhone Safari 開啟 [官網一鍵加入按鈕](https://cmwang.dev/miband-pulse/#altstore-source)**，點 **「一鍵加入 AltStore」**
- 或手動複製下方軟體源網址，到 **AltStore → Sources → `+`** 貼上加入：
  ```text
  https://cmwang.dev/miband-pulse/altstore-source.json
  ```

---

### 方法 B：手動下載 `.ipa` 安裝

#### 步驟一：下載最新版 `.ipa`

前往 [GitHub Releases](https://github.com/chiehmin/miband-pulse/releases/latest)，下載最新的 `miband-pulse-x.y.z-ios-unsigned.ipa`。

#### 步驟二：選擇安裝工具

| 工具 | 適合情境 | 特點與續簽方式 |
|---|---|---|
| **[AltStore](https://altstore.io/)**（推薦） | 免費 Apple ID、支援官方軟體源自動更新 | 支援訂閱軟體源一鍵更新；與 macOS / Windows 電腦同區網時由 AltServer 透過 Wi-Fi 自動續簽 |
| **[Sideloadly](https://sideloadly.io/)** | 最快速單次安裝（macOS / Windows） | 拖曳 `.ipa`、輸入 Apple ID 按 Start 即可；支援 Wi-Fi 自動續簽 |
| **[LiveContainer](https://github.com/LiveContainer/LiveContainer)** | 已裝滿免費帳號 3 個側載 App 上限 | 在單一容器內執行多款未簽章 `.ipa`，不額外佔用 3 個名額 |
| **TrollStore / 付費個人或企業簽章憑證** | 相容舊版 iOS 或已購買簽章憑證 | 永久免續簽或 1 年期效，無需每 7 天重簽 |

##### 使用 AltStore 手動匯入 `.ipa` 步驟
1. 在 iPhone Safari 下載 `miband-pulse-x.y.z-ios-unsigned.ipa` 到「檔案」App。
2. 開啟 **AltStore** → 切到 **My Apps** 分頁 → 點左上角 **`+`**。
3. 選取剛下載的 `.ipa` 檔案，等待自動重新簽章並安裝完成。

##### 使用 Sideloadly 安裝步驟
1. 用傳輸線將 iPhone 接上電腦，開啟 **Sideloadly**。
2. 將 `miband-pulse-x.y.z-ios-unsigned.ipa` 拖曳進左側 IPA 圖示。
3. 輸入你的 Apple ID，按下 **Start** 完成簽章與安裝。

#### 步驟三：首次安裝在 iPhone 上信任與開啟開發者模式

1. **信任開發者憑證**：前往 iPhone **設定 → 一般 → VPN 與裝置管理** → 點選你的 Apple ID → 按「信任」。
2. **開啟開發者模式**（iOS 16+ 首次側載必做）：前往 **設定 → 隱私權與安全性 → 開發者模式** → 開啟並依指示重新開機。

### 免費 Apple ID 限制與升級須知

- **7 天效期**：Apple 規定免費 Apple ID 簽署的 App 每 7 天需續簽一次（使用 **AltStore** 搭配電腦端 AltServer，連上同一個 Wi-Fi 即可自動在背景續簽）。
- **最多 3 個側載 App**：單一免費 Apple ID 同時最多啟用 3 個側載 App（包含 AltStore 本身，亦可用 LiveContainer 避開）。
- **升級新版不掉資料**：App 內建自動檢查更新提示；只要**使用同一套側載工具與同一個 Apple ID** 直接匯入新版 `.ipa` 覆蓋安裝，本機 SQLite 歷史資料與 Keychain 小米登入狀態都會完整保留。
- **不想每週續簽？** 如果家裡有 NAS、樹莓派或常開機電腦，改用 [Docker 自架伺服器 + iPhone Safari PWA](../README.zh-TW.md#選配自架伺服器docker--nodejs) 完全沒有 7 天限制，還支援全家人多帳號與 iOS 捷徑寫入 Apple Health。

### 開發者自行以 Xcode 編譯（選用）

如果你有 macOS、Xcode 與 CocoaPods，也可以直接從原始碼編譯或上傳 TestFlight：

```bash
npm install
npm run build:mobile
npm run cap:sync:ios -w @miband-pulse/mobile
open packages/mobile/ios/App/App.xcworkspace
```

在 Xcode 的 **Signing & Capabilities** 選擇你的 Apple Developer Team 即可部署至實機或 Archive 上傳 TestFlight。

---

<a id="english-guide"></a>

## English Guide

Every MiBand Pulse release on [GitHub Releases](https://github.com/chiehmin/miband-pulse/releases/latest) includes a pre-built **unsigned ARM64 `.ipa`** (`miband-pulse-x.y.z-ios-unsigned.ipa`, targeting iOS 15.0+).

Because MiBand Pulse requires **no paid-only entitlements** (no Push Notifications, iCloud, or App Groups), you can re-sign and sideload it onto any iPhone using a **free Apple ID** — zero home server required.

### Method A (Recommended): Add the Official AltStore Source (Auto Updates)

Install **[AltStore](https://altstore.io/)** on your computer and iPhone, then subscribe to our official source once to skip manual `.ipa` downloads — AltStore will automatically show future updates in-app while preserving your local SQLite data and login:

- 👉 **Open the [one-tap Add to AltStore button](https://cmwang.dev/miband-pulse/#altstore-source)** in iPhone Safari
- Or copy the source URL below and paste it in **AltStore → Sources → `+`**:
  ```text
  https://cmwang.dev/miband-pulse/altstore-source.json
  ```

---

### Method B: Manual `.ipa` Download & Sideload

#### Step 1: Download the Latest `.ipa`

Open [GitHub Releases](https://github.com/chiehmin/miband-pulse/releases/latest) and download `miband-pulse-x.y.z-ios-unsigned.ipa`.

#### Step 2: Sideload with Your Preferred Tool

| Tool | Best For | Notes |
|---|---|---|
| **[AltStore](https://altstore.io/)** *(Recommended)* | Free Apple ID with one-tap source auto-updates | Supports our official source feed; automatically refreshes over Wi-Fi when on the same network as AltServer (macOS / Windows) |
| **[Sideloadly](https://sideloadly.io/)** | Quickest drag-and-drop install (macOS / Windows) | Drop `.ipa`, sign in with your Apple ID, click **Start**; supports Wi-Fi auto-refresh |
| **[LiveContainer](https://github.com/LiveContainer/LiveContainer)** | Already at Apple's 3-app free sideload limit | Runs multiple unsigned `.ipa` apps inside one container slot |
| **TrollStore / Paid Signing Cert** | Compatible iOS versions or paid Apple Developer cert | Permanent install or 1-year validity without 7-day refreshes |

##### AltStore Manual `.ipa` Steps
1. Download `miband-pulse-x.y.z-ios-unsigned.ipa` via Safari into the iPhone **Files** app.
2. Open **AltStore** → **My Apps** → tap **`+`**.
3. Pick the downloaded `.ipa` and wait for automatic re-signing and installation.

##### Sideloadly Quick Steps
1. Connect your iPhone to macOS or Windows and launch **Sideloadly**.
2. Drag `miband-pulse-x.y.z-ios-unsigned.ipa` onto the IPA icon.
3. Enter your Apple ID and click **Start**.

#### Step 3: Trust Certificate & Enable Developer Mode (First Time Only)

1. **Trust certificate:** Go to **Settings → General → VPN & Device Management** → tap your Apple ID → tap **Trust**.
2. **Enable Developer Mode** (iOS 16+): Go to **Settings → Privacy & Security → Developer Mode** → toggle on and restart your iPhone when prompted.

### Free Apple ID Limits & In-Place Upgrades

- **7-day refresh:** Apps signed with a free Apple ID expire every 7 days unless refreshed (**AltStore** + AltServer automatically refreshes them over Wi-Fi on the same network).
- **3-app limit:** Free Apple IDs allow up to 3 active sideloaded apps at once (including AltStore itself; LiveContainer works around this).
- **Upgrades keep your data:** MiBand Pulse checks GitHub Releases automatically and offers a direct `.ipa` download button in-app. As long as you re-sign and install the new `.ipa` using the **same sideloading tool and same Apple ID**, your on-device SQLite history and Keychain login remain intact.
- **Prefer zero maintenance on iPhone?** If you have a NAS, Raspberry Pi, or always-on computer, [Optional: Self-Hosted Server + Safari PWA](../README.md#optional-self-hosted-server-docker--nodejs) never expires and unlocks family accounts plus Apple Health HRV export via iOS Shortcuts.

### Building Locally with Xcode (Optional)

On macOS with Xcode and CocoaPods installed:

```bash
npm install
npm run build:mobile
npm run cap:sync:ios -w @miband-pulse/mobile
open packages/mobile/ios/App/App.xcworkspace
```

Select your Apple Developer Team under **Signing & Capabilities** to run directly on your iPhone or archive for TestFlight.
