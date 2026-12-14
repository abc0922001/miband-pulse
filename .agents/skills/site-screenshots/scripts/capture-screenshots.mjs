#!/usr/bin/env node
// Automated multi-language screenshot & README showcase generator for MiBand Pulse.
//
// Zero external npm dependencies: uses Node 22 built-in HTTP + WebSocket CDP against
// local Chrome/Chromium and encodes crisp WebP images via `cwebp` (or `ffmpeg` fallback).
//
// Outputs:
//   - site/screenshots/<lang>/{desktop-today,today,trends,activity,settings}.webp (Landing page)
//   - docs/screenshots/{desktop-today,desktop-trends,today,trends,activity,settings}.png (AltStore / fallback)
//   - docs/screenshots/readme-{hero,mobile,trends}.png                     (README.md — en)
//   - docs/screenshots/zh-TW/readme-{hero,mobile,trends}.png               (README.zh-TW.md — zh-TW)
//
// Usage:
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --langs zh-TW,zh-CN,en
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --skip-build --shots today,trends
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --no-readme
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --dry-run

import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../../../..');
const DEMO_DIST = join(REPO_ROOT, 'packages/web/dist');
const SITE_SHOTS_DIR = join(REPO_ROOT, 'site/screenshots');
const DOCS_SHOTS_DIR = join(REPO_ROOT, 'docs/screenshots');
const I18N_SOURCE = join(REPO_ROOT, 'packages/web/src/lib/i18n.ts');

const SHOTS = [
  {
    name: 'desktop-today',
    tab: 'today',
    theme: 'dark',
    width: 1280,
    height: 804,
    dpr: 1.5, // → 1920x1206
    mobile: false,
    waitSelector: 'svg circle',
  },
  {
    name: 'today',
    tab: 'today',
    theme: 'dark',
    width: 414,
    height: 860,
    dpr: 2, // → 828x1720
    mobile: true,
    waitSelector: 'svg circle',
  },
  {
    name: 'trends',
    tab: 'trends',
    theme: 'light',
    width: 414,
    height: 860,
    dpr: 2, // → 828x1720
    mobile: true,
    waitSelector: '.recharts-wrapper, svg',
  },
  {
    name: 'activity',
    tab: 'activity',
    theme: 'dark',
    width: 414,
    height: 860,
    dpr: 2, // → 828x1720
    mobile: true,
    waitSelector: '.recharts-wrapper, svg',
  },
  {
    name: 'settings',
    tab: 'settings',
    theme: 'dark',
    width: 414,
    height: 860,
    dpr: 2, // → 828x1720
    mobile: true,
    waitSelector: 'button, input, select',
  },
];

const DESKTOP_TRENDS_SHOT = {
  name: 'desktop-trends',
  tab: 'trends',
  theme: 'light',
  width: 1280,
  height: 1000,
  dpr: 1.5, // → 1920x1500
  mobile: false,
  waitSelector: '.recharts-wrapper, svg',
};

const README_COPY = {
  en: {
    heroBar: 'cmwang.dev/miband-pulse/demo/',
    trendsBar: 'cmwang.dev/miband-pulse/demo/ · Trends',
    mobileCaptions: [
      { dot: '#34d399', title: 'Today', sub: 'Recovery, Stress & Sleep' },
      { dot: '#22d3ee', title: 'Trends', sub: '7D/30D Compare & HRV' },
      { dot: '#fbbf24', title: 'Activity', sub: 'ACWR, VO₂ max & Workouts' },
      { dot: '#818cf8', title: 'Settings', sub: 'Mi Cloud & Profile' },
    ],
  },
  'zh-TW': {
    heroBar: 'cmwang.dev/miband-pulse/demo/',
    trendsBar: 'cmwang.dev/miband-pulse/demo/ · 長期趨勢',
    mobileCaptions: [
      { dot: '#34d399', title: '今日總覽', sub: '恢復、壓力與睡眠' },
      { dot: '#22d3ee', title: '長期趨勢', sub: '7/30 天對比與基線' },
      { dot: '#fbbf24', title: '活動訓練', sub: '週負荷、VO₂ max 與運動' },
      { dot: '#818cf8', title: '同步設定', sub: '小米雲端與個人參數' },
    ],
  },
  'zh-CN': {
    heroBar: 'cmwang.dev/miband-pulse/demo/',
    trendsBar: 'cmwang.dev/miband-pulse/demo/ · 长期趋势',
    mobileCaptions: [
      { dot: '#34d399', title: '今日总览', sub: '恢复、压力与睡眠' },
      { dot: '#22d3ee', title: '长期趋势', sub: '7/30 天对比与基线' },
      { dot: '#fbbf24', title: '活动训练', sub: '周负荷、VO₂ max 与运动' },
      { dot: '#818cf8', title: '同步设置', sub: '小米云端与个人参数' },
    ],
  },
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function discoverSupportedLanguages() {
  const fallback = [
    { code: 'zh-TW', intlLocale: 'zh-TW' },
    { code: 'zh-CN', intlLocale: 'zh-CN' },
    { code: 'en', intlLocale: 'en-US' },
  ];
  if (!existsSync(I18N_SOURCE)) return fallback;
  const src = readFileSync(I18N_SOURCE, 'utf8');
  const blockMatch = src.match(/SUPPORTED_LANGUAGES[\s\S]*?=\s*\[([\s\S]*?)\]\s*as const/);
  if (!blockMatch) return fallback;
  const langs = [];
  const re = /code:\s*'([^']+)'[^}]*?intlLocale:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(blockMatch[1])) !== null) {
    langs.push({ code: m[1], intlLocale: m[2] });
  }
  return langs.length > 0 ? langs : fallback;
}

function parseArgs(argv) {
  const opts = {
    langs: null,
    shots: null,
    readmeLangs: ['en', 'zh-TW'],
    includeReadme: true,
    skipBuild: false,
    syncDocs: true,
    chromePath: process.env.CHROME_PATH || null,
    quality: 84,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--langs' && argv[i + 1]) {
      opts.langs = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--shots' && argv[i + 1]) {
      opts.shots = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--readme-langs' && argv[i + 1]) {
      opts.readmeLangs = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--no-readme') {
      opts.includeReadme = false;
    } else if (a === '--skip-build') {
      opts.skipBuild = true;
    } else if (a === '--no-sync-docs') {
      opts.syncDocs = false;
    } else if (a === '--chrome' && argv[i + 1]) {
      opts.chromePath = argv[++i];
    } else if (a === '--quality' && argv[i + 1]) {
      opts.quality = Math.max(50, Math.min(100, Number(argv[++i]) || 84));
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--help' || a === '-h') {
      console.log(`Usage: node capture-screenshots.mjs [options]

Options:
  --langs <list>         Comma-separated locales (default: auto-detected from i18n.ts)
  --shots <list>         Comma-separated shots (desktop-today,today,trends,activity,settings)
  --readme-langs <list>  Locales to render README composite mockups for (default: en,zh-TW)
  --no-readme            Skip generating README composite mockups (readme-*.png)
  --skip-build           Reuse existing packages/web/dist demo build
  --no-sync-docs         Do not overwrite docs/screenshots/*.png (en fallback / AltStore)
  --chrome <path>        Path to Chrome / Chromium executable
  --quality <50-100>     WebP quality (default: 84)
  --dry-run              Verify Chrome & WebP encoder and print capture plan
`);
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${a}`);
      process.exit(1);
    }
  }
  return opts;
}

function findExecutable(candidates) {
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.includes('/')) {
      if (existsSync(cand)) return cand;
      continue;
    }
    try {
      const resolved = execFileSync('which', [cand], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (resolved) return resolved;
    } catch {
      // keep trying
    }
  }
  return null;
}

function findChrome(explicitPath) {
  return findExecutable([
    explicitPath,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ]);
}

function findWebpEncoder() {
  const cwebp = findExecutable(['cwebp', '/opt/homebrew/bin/cwebp', '/usr/local/bin/cwebp']);
  if (cwebp) return { kind: 'cwebp', bin: cwebp };
  const ffmpeg = findExecutable(['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']);
  if (ffmpeg) return { kind: 'ffmpeg', bin: ffmpeg };
  return null;
}

function encodeWebp(encoder, pngPath, webpPath, quality) {
  if (encoder.kind === 'cwebp') {
    execFileSync(encoder.bin, ['-q', String(quality), '-m', '6', '-quiet', pngPath, '-o', webpPath], {
      stdio: 'inherit',
    });
  } else {
    execFileSync(
      encoder.bin,
      ['-y', '-loglevel', 'error', '-i', pngPath, '-c:v', 'libwebp', '-quality', String(quality), webpPath],
      { stdio: 'inherit' },
    );
  }
}

function startDemoServer(distDir, tempAssetsDir) {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/__composer__/')) {
        const assetName = url.pathname.slice('/__composer__/'.length);
        const assetPath = resolve(tempAssetsDir, assetName);
        if (assetPath.startsWith(tempAssetsDir) && existsSync(assetPath) && !statSync(assetPath).isDirectory()) {
          const ext = extname(assetPath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store',
          });
          res.end(readFileSync(assetPath));
          return;
        }
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      let rel = url.pathname.replace(/^\/miband-pulse\/demo\/?/, '');
      if (!rel || rel.endsWith('/')) rel = join(rel, 'index.html');
      const filePath = resolve(distDir, rel);
      if (!filePath.startsWith(distDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        const fallback = join(distDir, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(readFileSync(fallback));
        return;
      }
      const ext = extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(readFileSync(filePath));
    });
    server.on('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, port: addr.port });
    });
  });
}

function launchHeadlessChrome(chromeBin, userDataDir) {
  return new Promise((resolveChrome, rejectChrome) => {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--force-color-profile=srgb',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ];
    const proc = spawn(chromeBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrBuf = '';
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      rejectChrome(new Error(`Timed out waiting for Chrome DevTools endpoint. stderr:\n${stderrBuf}`));
    }, 20000);

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s]+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timeout);
        resolveChrome({ proc, port: Number(m[2]), browserWsUrl: m[1] });
      }
    });
    proc.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        rejectChrome(new Error(`Chrome exited early with code ${code}. stderr:\n${stderrBuf}`));
      }
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', (err) => rej(new Error(`CDP WebSocket error: ${err.message || err}`)), {
        once: true,
      });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  onceEvent(method, timeoutMs = 15000) {
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        off();
        rej(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const handler = (params) => {
        clearTimeout(timer);
        off();
        res(params);
      };
      const off = () => {
        const set = this.listeners.get(method);
        if (set) set.delete(handler);
      };
      if (!this.listeners.has(method)) this.listeners.set(method, new Set());
      this.listeners.get(method).add(handler);
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

async function waitForAppReady(cdp, shot) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const evalRes = await cdp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        if (document.readyState !== 'complete') return { ready: false, reason: 'doc' };
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        const isDark = document.documentElement.classList.contains('dark');
        if (isDark !== ${shot.theme === 'dark'}) return { ready: false, reason: 'theme' };
        const hasSkeleton = Boolean(document.querySelector('.animate-pulse'));
        if (hasSkeleton) return { ready: false, reason: 'skeleton' };
        const textLen = (document.body.innerText || '').trim().length;
        if (textLen < 80) return { ready: false, reason: 'short-text' };
        const hasTarget = Boolean(document.querySelector(${JSON.stringify(shot.waitSelector)}));
        if (!hasTarget) return { ready: false, reason: 'selector' };
        return { ready: true };
      })()`,
    });
    if (evalRes?.result?.value?.ready) {
      await sleep(750);
      return;
    }
    await sleep(150);
  }
  throw new Error(`App did not finish rendering for shot "${shot.name}" within 15s`);
}

function buildHeroCompositeHtml(lang, desktopImg, phoneImg) {
  const meta = README_COPY[lang] || README_COPY.en;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 900px; height: 520px; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang TC', 'PingFang SC', sans-serif; }
  .canvas {
    position: relative;
    width: 900px;
    height: 520px;
    border-radius: 18px;
    overflow: hidden;
    background:
      radial-gradient(480px 300px at 18% 12%, rgba(16, 185, 129, 0.22), transparent 70%),
      radial-gradient(420px 300px at 88% 82%, rgba(34, 211, 238, 0.16), transparent 72%),
      radial-gradient(360px 260px at 64% 18%, rgba(129, 140, 248, 0.14), transparent 70%),
      #09090b;
    border: 1px solid rgba(255, 255, 255, 0.08);
  }
  .browser {
    position: absolute;
    left: 26px;
    top: 22px;
    width: 682px;
    border-radius: 14px;
    overflow: hidden;
    background: #111114;
    border: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: 0 28px 70px rgba(0, 0, 0, 0.72);
  }
  .bar {
    height: 26px;
    background: #18181b;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    display: flex;
    align-items: center;
    padding: 0 11px;
    position: relative;
  }
  .dots { display: flex; gap: 5px; }
  .dots i { width: 7px; height: 7px; border-radius: 50%; display: block; }
  .dots i:nth-child(1) { background: #ef4444; }
  .dots i:nth-child(2) { background: #f59e0b; }
  .dots i:nth-child(3) { background: #22c55e; }
  .url {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    font-size: 9.5px;
    color: #a1a1aa;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.07);
    padding: 2px 14px;
    border-radius: 6px;
    letter-spacing: 0.01em;
  }
  .browser img { width: 100%; display: block; }
  .phone {
    position: absolute;
    right: 24px;
    bottom: 20px;
    width: 196px;
    padding: 7px;
    border-radius: 30px;
    background: linear-gradient(155deg, #27272a, #18181b);
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(0, 0, 0, 0.6);
  }
  .phone-screen {
    position: relative;
    border-radius: 23px;
    overflow: hidden;
    background: #09090b;
  }
  .island {
    position: absolute;
    top: 6px;
    left: 50%;
    transform: translateX(-50%);
    width: 52px;
    height: 11px;
    border-radius: 999px;
    background: #000;
    z-index: 2;
  }
  .phone-screen img { width: 100%; display: block; padding-top: 14px; background: #09090b; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="browser">
      <div class="bar">
        <div class="dots"><i></i><i></i><i></i></div>
        <div class="url">${meta.heroBar}</div>
      </div>
      <img src="${desktopImg}" alt="" />
    </div>
    <div class="phone">
      <div class="phone-screen">
        <div class="island"></div>
        <img src="${phoneImg}" alt="" />
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildMobileCompositeHtml(lang, todayImg, trendsImg, activityImg, settingsImg) {
  const meta = README_COPY[lang] || README_COPY.en;
  const imgs = [
    { src: todayImg, bg: '#09090b', elevated: false, cap: meta.mobileCaptions[0] },
    { src: trendsImg, bg: '#f4f4f5', elevated: true, cap: meta.mobileCaptions[1] },
    { src: activityImg, bg: '#09090b', elevated: true, cap: meta.mobileCaptions[2] },
    { src: settingsImg, bg: '#09090b', elevated: false, cap: meta.mobileCaptions[3] },
  ];
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 960px; height: 500px; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang TC', 'PingFang SC', sans-serif; }
  .canvas {
    width: 960px;
    height: 500px;
    border-radius: 18px;
    overflow: hidden;
    background:
      radial-gradient(420px 260px at 14% 15%, rgba(16, 185, 129, 0.20), transparent 70%),
      radial-gradient(380px 260px at 42% 85%, rgba(34, 211, 238, 0.14), transparent 72%),
      radial-gradient(380px 260px at 68% 18%, rgba(251, 191, 36, 0.12), transparent 72%),
      radial-gradient(400px 260px at 90% 80%, rgba(129, 140, 248, 0.16), transparent 70%),
      #09090b;
    border: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 20px;
    padding: 18px 28px;
  }
  .col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .col.elevated { transform: translateY(-7px); }
  .phone {
    width: 192px;
    padding: 6px;
    border-radius: 28px;
    background: linear-gradient(155deg, #27272a, #18181b);
    border: 1px solid rgba(255, 255, 255, 0.15);
    box-shadow: 0 24px 50px rgba(0, 0, 0, 0.78);
  }
  .screen {
    position: relative;
    border-radius: 22px;
    overflow: hidden;
  }
  .island {
    position: absolute;
    top: 5px;
    left: 50%;
    transform: translateX(-50%);
    width: 48px;
    height: 10px;
    border-radius: 999px;
    background: #000;
    z-index: 2;
  }
  .screen img { width: 100%; display: block; padding-top: 12px; }
  .cap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    text-align: center;
  }
  .cap-title {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    color: #fafafa;
    font-weight: 650;
    white-space: nowrap;
  }
  .cap-title i { width: 6px; height: 6px; border-radius: 50%; display: inline-block; }
  .cap-sub {
    font-size: 10px;
    color: #a1a1aa;
    white-space: nowrap;
  }
</style>
</head>
<body>
  <div class="canvas">
    ${imgs
      .map(
        (item) => `<div class="col${item.elevated ? ' elevated' : ''}">
      <div class="phone">
        <div class="screen" style="background:${item.bg}">
          <div class="island"></div>
          <img src="${item.src}" alt="" style="background:${item.bg}" />
        </div>
      </div>
      <div class="cap">
        <div class="cap-title"><i style="background:${item.cap.dot}"></i><span>${item.cap.title}</span></div>
        <div class="cap-sub">${item.cap.sub}</div>
      </div>
    </div>`,
      )
      .join('')}
  </div>
</body>
</html>`;
}

function buildTrendsCompositeHtml(lang, desktopTrendsImg) {
  const meta = README_COPY[lang] || README_COPY.en;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 900px; height: 706px; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang TC', 'PingFang SC', sans-serif; }
  .canvas {
    width: 900px;
    height: 706px;
    border-radius: 18px;
    overflow: hidden;
    background:
      radial-gradient(500px 320px at 14% 10%, rgba(16, 185, 129, 0.14), transparent 70%),
      radial-gradient(480px 320px at 88% 85%, rgba(34, 211, 238, 0.14), transparent 70%),
      linear-gradient(145deg, #eef2f6, #f4f6f8);
    border: 1px solid rgba(24, 24, 27, 0.08);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 26px 38px;
  }
  .browser {
    width: 100%;
    border-radius: 14px;
    overflow: hidden;
    background: #ffffff;
    border: 1px solid rgba(24, 24, 27, 0.1);
    box-shadow: 0 28px 70px -16px rgba(24, 24, 27, 0.22);
  }
  .bar {
    height: 26px;
    background: #f4f4f5;
    border-bottom: 1px solid rgba(24, 24, 27, 0.08);
    display: flex;
    align-items: center;
    padding: 0 11px;
    position: relative;
  }
  .dots { display: flex; gap: 5px; }
  .dots i { width: 7px; height: 7px; border-radius: 50%; display: block; }
  .dots i:nth-child(1) { background: #ef4444; }
  .dots i:nth-child(2) { background: #f59e0b; }
  .dots i:nth-child(3) { background: #22c55e; }
  .url {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    font-size: 9.5px;
    color: #52525b;
    background: #ffffff;
    border: 1px solid rgba(24, 24, 27, 0.08);
    padding: 2px 14px;
    border-radius: 6px;
  }
  .browser img { width: 100%; display: block; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="browser">
      <div class="bar">
        <div class="dots"><i></i><i></i><i></i></div>
        <div class="url">${meta.trendsBar}</div>
      </div>
      <img src="${desktopTrendsImg}" alt="" />
    </div>
  </div>
</body>
</html>`;
}

async function captureComposite(cdp, demoPort, tempAssetsDir, htmlFilename, htmlContent, width, height, outPath) {
  writeFileSync(join(tempAssetsDir, htmlFilename), htmlContent, 'utf8');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const loaded = cdp.onceEvent('Page.loadEventFired', 15000);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${demoPort}/__composer__/${htmlFilename}` });
  await loaded;
  await cdp.send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `(async () => {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      await Promise.all(Array.from(document.images).map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; })));
    })()`,
  });
  await sleep(120);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await cdp.send('Emulation.setDefaultBackgroundColorOverride');
  writeFileSync(outPath, Buffer.from(data, 'base64'));
}

async function captureAppShot(cdp, demoPort, langCode, shot) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: shot.width,
    height: shot.height,
    deviceScaleFactor: shot.dpr,
    mobile: shot.mobile,
  });
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(60);
  const url = `http://127.0.0.1:${demoPort}/miband-pulse/demo/?lang=${encodeURIComponent(langCode)}&tab=${shot.tab}&theme=${shot.theme}`;
  const loaded = cdp.onceEvent('Page.loadEventFired', 15000);
  await cdp.send('Page.navigate', { url });
  await loaded;
  await waitForAppReady(cdp, shot);
  await cdp.send('Runtime.evaluate', { expression: 'window.scrollTo(0, 0)' });
  await sleep(100);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  return Buffer.from(data, 'base64');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const discoveredLangs = discoverSupportedLanguages();
  const targetLangs = opts.langs
    ? opts.langs.map((code) => discoveredLangs.find((l) => l.code === code) || { code, intlLocale: code })
    : discoveredLangs;
  const targetShots = opts.shots
    ? SHOTS.filter((s) => opts.shots.includes(s.name))
    : SHOTS;

  if (targetLangs.length === 0) {
    console.error('No languages selected.');
    process.exit(1);
  }
  if (targetShots.length === 0) {
    console.error('No valid shots selected.');
    process.exit(1);
  }

  const chromeBin = findChrome(opts.chromePath);
  if (!chromeBin) {
    console.error('Chrome/Chromium not found. Install Chrome or pass --chrome /path/to/chrome.');
    process.exit(2);
  }
  const encoder = findWebpEncoder();
  if (!encoder) {
    console.error('Neither `cwebp` nor `ffmpeg` found. Install webp (`brew install webp`) or ffmpeg.');
    process.exit(2);
  }

  const activeReadmeLangs = opts.includeReadme && !opts.shots
    ? targetLangs.filter((l) => opts.readmeLangs.includes(l.code))
    : [];

  console.log(`Chrome:  ${chromeBin}`);
  console.log(`Encoder: ${encoder.kind} (${encoder.bin})`);
  console.log(`Langs:   ${targetLangs.map((l) => l.code).join(', ')}`);
  console.log(`Shots:   ${targetShots.map((s) => `${s.name} (${Math.round(s.width * s.dpr)}x${Math.round(s.height * s.dpr)}, ${s.theme})`).join(', ')}`);
  console.log(`README:  ${activeReadmeLangs.length ? activeReadmeLangs.map((l) => l.code).join(', ') : 'skipped'}`);

  if (opts.dryRun) {
    console.log('Dry run complete.');
    return;
  }

  if (!opts.skipBuild) {
    console.log('\n[1/4] Building latest Demo app (@miband-pulse/core + @miband-pulse/web)...');
    execFileSync('npm', ['run', 'build', '-w', '@miband-pulse/core'], { cwd: REPO_ROOT, stdio: 'inherit' });
    execFileSync('npm', ['run', 'build:demo', '-w', '@miband-pulse/web'], { cwd: REPO_ROOT, stdio: 'inherit' });
  } else if (!existsSync(join(DEMO_DIST, 'index.html'))) {
    console.error('Demo build missing at packages/web/dist. Re-run without --skip-build.');
    process.exit(1);
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'mp-shots-'));
  const chromeProfileDir = join(tempRoot, 'chrome-profile');
  const tempAssetsDir = join(tempRoot, 'assets');
  mkdirSync(chromeProfileDir, { recursive: true });
  mkdirSync(tempAssetsDir, { recursive: true });

  console.log('\n[2/4] Launching local Demo server & Headless Chrome...');
  const { server, port: demoPort } = await startDemoServer(DEMO_DIST, tempAssetsDir);

  let chromeProc = null;
  let cdp = null;

  try {
    const chrome = await launchHeadlessChrome(chromeBin, chromeProfileDir);
    chromeProc = chrome.proc;

    const listRes = await fetch(`http://127.0.0.1:${chrome.port}/json/list`);
    const targets = await listRes.json();
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) {
      throw new Error('Could not find an active Chrome page target for CDP.');
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setScrollbarsHidden', { hidden: true });

    console.log('\n[3/4] Capturing localized landing-page screenshots...');
    const results = [];

    for (const lang of targetLangs) {
      const langOutDir = join(SITE_SHOTS_DIR, lang.code);
      mkdirSync(langOutDir, { recursive: true });

      try {
        await cdp.send('Emulation.setLocaleOverride', { locale: lang.intlLocale });
      } catch {
        // Older Chromium builds may ignore setLocaleOverride
      }

      for (const shot of targetShots) {
        const pngBuf = await captureAppShot(cdp, demoPort, lang.code, shot);
        const tmpPngName = `${lang.code}-${shot.name}.png`;
        const tmpPngPath = join(tempAssetsDir, tmpPngName);
        writeFileSync(tmpPngPath, pngBuf);

        const webpPath = join(langOutDir, `${shot.name}.webp`);
        encodeWebp(encoder, tmpPngPath, webpPath, opts.quality);
        const webpSizeKb = (statSync(webpPath).size / 1024).toFixed(1);

        if (opts.syncDocs && lang.code === 'en') {
          mkdirSync(DOCS_SHOTS_DIR, { recursive: true });
          writeFileSync(join(DOCS_SHOTS_DIR, `${shot.name}.png`), pngBuf);
        }

        results.push({ lang: lang.code, shot: shot.name, webpPath, webpSizeKb });
        console.log(`  ✓ site/screenshots/${lang.code}/${shot.name}.webp (${webpSizeKb} KB)`);
      }
    }

    if (activeReadmeLangs.length > 0) {
      console.log('\n[4/4] Composing localized README showcase mockups...');
      for (const lang of activeReadmeLangs) {
        try {
          await cdp.send('Emulation.setLocaleOverride', { locale: lang.intlLocale });
        } catch {}

        const desktopTrendsBuf = await captureAppShot(cdp, demoPort, lang.code, DESKTOP_TRENDS_SHOT);
        const dtName = `${lang.code}-desktop-trends.png`;
        writeFileSync(join(tempAssetsDir, dtName), desktopTrendsBuf);
        if (opts.syncDocs && lang.code === 'en') {
          mkdirSync(DOCS_SHOTS_DIR, { recursive: true });
          writeFileSync(join(DOCS_SHOTS_DIR, 'desktop-trends.png'), desktopTrendsBuf);
        }

        const outDir = lang.code === 'en' ? DOCS_SHOTS_DIR : join(DOCS_SHOTS_DIR, lang.code);
        mkdirSync(outDir, { recursive: true });

        const heroOut = join(outDir, 'readme-hero.png');
        await captureComposite(
          cdp,
          demoPort,
          tempAssetsDir,
          `compose-${lang.code}-hero.html`,
          buildHeroCompositeHtml(lang.code, `/__composer__/${lang.code}-desktop-today.png`, `/__composer__/${lang.code}-today.png`),
          900,
          520,
          heroOut,
        );
        console.log(`  ✓ ${heroOut.slice(REPO_ROOT.length + 1)} (${(statSync(heroOut).size / 1024).toFixed(1)} KB)`);

        const mobileOut = join(outDir, 'readme-mobile.png');
        await captureComposite(
          cdp,
          demoPort,
          tempAssetsDir,
          `compose-${lang.code}-mobile.html`,
          buildMobileCompositeHtml(
            lang.code,
            `/__composer__/${lang.code}-today.png`,
            `/__composer__/${lang.code}-trends.png`,
            `/__composer__/${lang.code}-activity.png`,
            `/__composer__/${lang.code}-settings.png`,
          ),
          960,
          500,
          mobileOut,
        );
        console.log(`  ✓ ${mobileOut.slice(REPO_ROOT.length + 1)} (${(statSync(mobileOut).size / 1024).toFixed(1)} KB)`);

        const trendsOut = join(outDir, 'readme-trends.png');
        await captureComposite(
          cdp,
          demoPort,
          tempAssetsDir,
          `compose-${lang.code}-trends.html`,
          buildTrendsCompositeHtml(lang.code, `/__composer__/${dtName}`),
          900,
          706,
          trendsOut,
        );
        console.log(`  ✓ ${trendsOut.slice(REPO_ROOT.length + 1)} (${(statSync(trendsOut).size / 1024).toFixed(1)} KB)`);
      }
    }

    console.log(`\nCaptured ${results.length} localized site screenshots cleanly.`);
    if (opts.syncDocs && targetLangs.some((l) => l.code === 'en')) {
      console.log(`Synced English PNG fallbacks & AltStore previews to docs/screenshots/.`);
    }
  } finally {
    cdp?.close();
    if (chromeProc && chromeProc.exitCode === null) {
      const exited = new Promise((res) => chromeProc.once('exit', res));
      chromeProc.kill('SIGTERM');
      await Promise.race([exited, sleep(2000)]);
      if (chromeProc.exitCode === null) {
        chromeProc.kill('SIGKILL');
        await Promise.race([exited, sleep(1000)]);
      }
    }
    server.close();
    try {
      rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore temp cleanup races on shutdown
    }
  }
}

main().catch((err) => {
  console.error(`\nScreenshot capture failed: ${err.message}`);
  process.exit(1);
});
