#!/usr/bin/env node
// Automated Cross-Locale UI & Layout Consistency Auditor for MiBand Pulse.
//
// Zero external npm dependencies: serves the built Demo App and Landing Page locally,
// renders every language in SUPPORTED_LANGUAGES across mobile (390px) & desktop (1280px)
// viewports via Headless Chrome CDP, and inspects actual DOM geometry for:
//   1. Horizontal page overflow (`scrollWidth > innerWidth`)
//   2. Multi-line pill / badge wrapping (`rounded-full`, `.ver-pill`, `.nightly-pill`, etc.)
//   3. Single-row card header wrapping (flex title + badge pushing badge onto a second row)
//   4. Primary / action button awkward multi-line wrapping
//   5. Cross-locale card height drift (e.g. an English card wrapping taller than Chinese)
//
// Usage:
//   node .agents/skills/i18n-ui-audit/scripts/audit-i18n-layout.mjs
//   node .agents/skills/i18n-ui-audit/scripts/audit-i18n-layout.mjs --skip-build
//   node .agents/skills/i18n-ui-audit/scripts/audit-i18n-layout.mjs --langs zh-TW,zh-CN,en --strict
//   node .agents/skills/i18n-ui-audit/scripts/audit-i18n-layout.mjs --json

import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../../../..');
const SITE_OUT = join(REPO_ROOT, '_site');
const I18N_SOURCE = join(REPO_ROOT, 'packages/web/src/lib/i18n.ts');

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
};

const APP_SCENARIOS = [
  { id: 'app-today-mobile', kind: 'app', path: '/miband-pulse/demo/', tab: 'today', theme: 'dark', width: 390, height: 1500, mobile: true },
  { id: 'app-trends-mobile', kind: 'app', path: '/miband-pulse/demo/', tab: 'trends', theme: 'light', width: 390, height: 1850, mobile: true },
  { id: 'app-activity-mobile', kind: 'app', path: '/miband-pulse/demo/', tab: 'activity', theme: 'dark', width: 390, height: 1850, mobile: true },
  { id: 'app-settings-mobile', kind: 'app', path: '/miband-pulse/demo/', tab: 'settings', theme: 'dark', width: 390, height: 1850, mobile: true },
  { id: 'app-today-desktop', kind: 'app', path: '/miband-pulse/demo/', tab: 'today', theme: 'dark', width: 1280, height: 900, mobile: false },
];

const SITE_SCENARIOS = [
  { id: 'site-mobile', kind: 'site', path: '/miband-pulse/', width: 390, height: 1200, mobile: true },
  { id: 'site-desktop', kind: 'site', path: '/miband-pulse/', width: 1280, height: 900, mobile: false },
];

function discoverSupportedLanguages() {
  const fallback = ['zh-TW', 'zh-CN', 'en'];
  if (!existsSync(I18N_SOURCE)) return fallback;
  const src = readFileSync(I18N_SOURCE, 'utf8');
  const blockMatch = src.match(/SUPPORTED_LANGUAGES[\s\S]*?=\s*\[([\s\S]*?)\]\s*as const/);
  if (!blockMatch) return fallback;
  const langs = [];
  const re = /code:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(blockMatch[1])) !== null) langs.push(m[1]);
  return langs.length > 0 ? langs : fallback;
}

function parseArgs(argv) {
  const opts = {
    langs: null,
    skipBuild: false,
    strict: false,
    json: false,
    chromePath: process.env.CHROME_PATH || null,
    heightDriftPx: 42,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--langs' && argv[i + 1]) {
      opts.langs = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--skip-build') {
      opts.skipBuild = true;
    } else if (a === '--strict') {
      opts.strict = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--chrome' && argv[i + 1]) {
      opts.chromePath = argv[++i];
    } else if (a === '--max-height-drift' && argv[i + 1]) {
      opts.heightDriftPx = Math.max(16, Number(argv[++i]) || 42);
    } else if (a === '--help' || a === '-h') {
      console.log(`Usage: node audit-i18n-layout.mjs [options]

Options:
  --langs <list>            Comma-separated locales (default: from SUPPORTED_LANGUAGES)
  --skip-build              Reuse existing _site/ build
  --strict                  Fail (exit 1) on warnings like cross-locale card height drift
  --max-height-drift <px>   Max allowed card height spread across locales (default: 42)
  --chrome <path>           Path to Chrome / Chromium executable
  --json                    Print structured JSON report
`);
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${a}`);
      process.exit(1);
    }
  }
  return opts;
}

function findChrome(explicitPath) {
  const candidates = [
    explicitPath,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ];
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.includes('/')) {
      if (existsSync(cand)) return cand;
      continue;
    }
    try {
      const resolved = execFileSync('which', [cand], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (resolved) return resolved;
    } catch {
      // keep trying
    }
  }
  return null;
}

function startStaticServer(rootDir) {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = url.pathname.replace(/^\/miband-pulse\/?/, '');
      let fp = resolve(rootDir, rel);
      if (fp.startsWith(rootDir) && existsSync(fp) && statSync(fp).isDirectory()) {
        fp = join(fp, 'index.html');
      }
      if (!fp.startsWith(rootDir) || !existsSync(fp)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = extname(fp).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(readFileSync(fp));
    });
    server.on('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      resolveServer({ server, port: server.address().port });
    });
  });
}

function launchHeadlessChrome(chromeBin, userDataDir) {
  return new Promise((resolveChrome, rejectChrome) => {
    const proc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--hide-scrollbars',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderrBuf = '';
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      rejectChrome(new Error(`Timed out launching Chrome:\n${stderrBuf}`));
    }, 20000);
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s]+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timeout);
        resolveChrome({ proc, port: Number(m[2]) });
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
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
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
      const timer = setTimeout(() => rej(new Error(`Timeout waiting for ${method}`)), timeoutMs);
      const handler = (params) => {
        clearTimeout(timer);
        this.listeners.get(method)?.delete(handler);
        res(params);
      };
      if (!this.listeners.has(method)) this.listeners.set(method, new Set());
      this.listeners.get(method).add(handler);
    });
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DOM_INSPECT_EXPRESSION = `(async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  document.querySelectorAll('.reveal').forEach((el) => el.classList.add('in'));

  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
  };

  const docOverflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));

  const countTextLines = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const distinctTops = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      const parent = node.parentElement;
      if (parent && !isVisible(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width <= 1 || r.height <= 1) continue;
        if (!distinctTops.some((t) => Math.abs(t - r.top) < 8)) distinctTops.push(r.top);
      }
    }
    return distinctTops.length;
  };

  // 1. Check pills/badges for accidental multi-line text wrapping
  const wrappedBadges = [];
  const badgeSelectors = 'span.rounded-full, .ver-pill, .nightly-pill, .selfhost-pill, .pill';
  document.querySelectorAll(badgeSelectors).forEach((el) => {
    if (!isVisible(el)) return;
    const text = (el.innerText || '').trim().replace(/\\s+/g, ' ');
    if (!text) return;
    const lines = countTextLines(el);
    if (lines > 1) {
      const r = el.getBoundingClientRect();
      wrappedBadges.push({ text: text.slice(0, 60), lines, height: Math.round(r.height) });
    }
  });

  // 2. Check buttons / CTA pills for accidental multi-line wrapping
  const wrappedButtons = [];
  document.querySelectorAll('button, a.btn').forEach((el) => {
    if (!isVisible(el)) return;
    const text = (el.innerText || '').trim().replace(/\\s+/g, ' ');
    if (!text) return;
    // Skip bottom nav tab buttons (icon stacked above label)
    if (el.closest('nav.fixed, footer')) return;
    const cs = getComputedStyle(el);
    if (cs.flexDirection === 'column') return;
    const lines = countTextLines(el);
    if (lines > 1) {
      const r = el.getBoundingClientRect();
      wrappedButtons.push({ text: text.slice(0, 60), lines, height: Math.round(r.height) });
    }
  });

  // 3. Measure flex card header rows (title + badge) for cross-locale wrap parity
  const headerRows = [];
  let hIdx = 0;
  document.querySelectorAll('div.flex.items-center.justify-between, .platform-head').forEach((row) => {
    if (!isVisible(row)) return;
    const cs = getComputedStyle(row);
    if (cs.flexWrap !== 'wrap') return;
    const children = Array.from(row.children).filter(isVisible);
    if (children.length < 2) return;
    const tops = children.map((c) => Math.round(c.getBoundingClientRect().top));
    const spread = Math.max(...tops) - Math.min(...tops);
    const label = (row.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 70);
    headerRows.push({ idx: hIdx++, label, wrapped: spread > 14, rowSpreadPx: spread });
  });

  // 4. Measure top-level card heights for cross-locale parity comparison
  const cardSelector = document.querySelector('main')
    ? 'main section, main > div > div.rounded-2xl, main > div > section'
    : '.platform-card, .card, .feat';
  const cards = [];
  let idx = 0;
  document.querySelectorAll(cardSelector).forEach((el) => {
    if (!isVisible(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width < 150 || r.height < 40) return;
    const heading = el.querySelector('h2, h3, h4')?.innerText?.trim().replace(/\\s+/g, ' ').slice(0, 40) || ('card-' + idx);
    cards.push({ idx: idx++, heading, height: Math.round(r.height) });
  });

  return {
    docOverflowPx,
    wrappedBadges,
    wrappedButtons,
    headerRows,
    cards,
  };
})()`;

async function waitForReady(cdp, kind) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const res = await cdp.send('Runtime.evaluate', {
      returnByValue: true,
      expression:
        kind === 'app'
          ? `document.readyState === 'complete' && !document.querySelector('.animate-pulse') && (document.body.innerText || '').trim().length > 80`
          : `document.readyState === 'complete' && (document.body.innerText || '').trim().length > 200`,
    });
    if (res?.result?.value === true) {
      await sleep(450);
      return;
    }
    await sleep(120);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const langs = opts.langs ?? discoverSupportedLanguages();
  const chromeBin = findChrome(opts.chromePath);
  if (!chromeBin) {
    console.error('Chrome/Chromium not found. Install Chrome or pass --chrome /path/to/chrome.');
    process.exit(2);
  }

  if (!opts.skipBuild) {
    if (!opts.json) console.log('[1/2] Building pages & demo bundle (npm run build:pages)...');
    execFileSync('npm', ['run', 'build:pages'], { cwd: REPO_ROOT, stdio: opts.json ? 'ignore' : 'inherit' });
  } else if (!existsSync(join(SITE_OUT, 'index.html'))) {
    console.error('_site/index.html missing. Re-run without --skip-build.');
    process.exit(1);
  }

  const { server, port } = await startStaticServer(SITE_OUT);
  const tempRoot = mkdtempSync(join(tmpdir(), 'mp-i18n-audit-'));
  const profileDir = join(tempRoot, 'chrome');
  mkdirSync(profileDir, { recursive: true });

  let chromeProc = null;
  let cdp = null;

  const scenarios = [...APP_SCENARIOS, ...SITE_SCENARIOS];
  const rawResults = {}; // scenarioId -> { [lang]: metrics }
  const hardFailures = [];
  const warnings = [];

  try {
    const chrome = await launchHeadlessChrome(chromeBin, profileDir);
    chromeProc = chrome.proc;
    const targets = await (await fetch(`http://127.0.0.1:${chrome.port}/json/list`)).json();
    cdp = new CdpClient(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setScrollbarsHidden', { hidden: true });

    if (!opts.json) console.log(`[2/2] Auditing ${scenarios.length} views × ${langs.length} locales (${langs.join(', ')})...`);

    for (const sc of scenarios) {
      rawResults[sc.id] = {};
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: sc.width,
        height: sc.height,
        deviceScaleFactor: 2,
        mobile: sc.mobile,
      });

      for (const lang of langs) {
        const qs =
          sc.kind === 'app'
            ? `?lang=${encodeURIComponent(lang)}&tab=${sc.tab}&theme=${sc.theme}`
            : `?lang=${encodeURIComponent(lang)}`;
        const url = `http://127.0.0.1:${port}${sc.path}${qs}`;
        await cdp.send('Page.navigate', { url: 'about:blank' });
        await sleep(40);
        const loaded = cdp.onceEvent('Page.loadEventFired', 15000);
        await cdp.send('Page.navigate', { url });
        await loaded;
        await waitForReady(cdp, sc.kind);

        const evalRes = await cdp.send('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: DOM_INSPECT_EXPRESSION,
        });
        const metrics = evalRes.result.value;
        rawResults[sc.id][lang] = metrics;

        if (metrics.docOverflowPx > 1) {
          hardFailures.push(`[${sc.id}][${lang}] Horizontal overflow: +${metrics.docOverflowPx}px`);
        }
        for (const b of metrics.wrappedBadges) {
          hardFailures.push(`[${sc.id}][${lang}] Wrapped badge (${b.lines} lines, ${b.height}px): "${b.text}"`);
        }
        for (const btn of metrics.wrappedButtons) {
          hardFailures.push(`[${sc.id}][${lang}] Wrapped button (${btn.lines} lines, ${btn.height}px): "${btn.text}"`);
        }
      }

      // Cross-locale header-wrap parity: flag when some locales fit 1 row while others wrap
      const baseLang = langs[0];
      const baseHeaders = rawResults[sc.id][baseLang]?.headerRows ?? [];
      for (let i = 0; i < baseHeaders.length; i++) {
        const states = langs.map((l) => ({
          lang: l,
          wrapped: Boolean(rawResults[sc.id][l]?.headerRows?.[i]?.wrapped),
          label: rawResults[sc.id][l]?.headerRows?.[i]?.label ?? '',
        }));
        const anySingle = states.some((s) => !s.wrapped);
        const anyWrapped = states.some((s) => s.wrapped);
        if (anySingle && anyWrapped) {
          const detail = states.map((s) => `${s.lang}=${s.wrapped ? 'WRAPPED' : '1-row'}`).join(', ');
          const wrappedSample = states.find((s) => s.wrapped)?.label || baseHeaders[i].label;
          hardFailures.push(`[${sc.id}] Header #${i} wrap mismatch (${detail}): "${wrappedSample}"`);
        }
      }

      // Cross-locale card height parity comparison
      const baseCards = rawResults[sc.id][baseLang]?.cards ?? [];
      for (let i = 0; i < baseCards.length; i++) {
        const heights = langs.map((l) => ({
          lang: l,
          h: rawResults[sc.id][l]?.cards?.[i]?.height ?? null,
          heading: rawResults[sc.id][l]?.cards?.[i]?.heading ?? '',
        }));
        const valid = heights.filter((x) => x.h != null);
        if (valid.length < 2) continue;
        const minH = Math.min(...valid.map((x) => x.h));
        const maxH = Math.max(...valid.map((x) => x.h));
        const drift = maxH - minH;
        if (drift > opts.heightDriftPx) {
          const breakdown = valid.map((x) => `${x.lang}=${x.h}px`).join(', ');
          warnings.push(`[${sc.id}] Card #${i} ("${valid[0].heading}") height drift ${drift}px > ${opts.heightDriftPx}px (${breakdown})`);
        }
      }
    }

    if (opts.json) {
      console.log(JSON.stringify({ langs, hardFailures, warnings, rawResults }, null, 2));
    } else {
      console.log('\n### Cross-Locale UI Parity Summary\n');
      console.log('| View | Viewport | Overflow | Wrapped Badges | Wrapped Buttons | Header Wrap Parity |');
      console.log('| --- | --- | ---: | ---: | ---: | --- |');
      for (const sc of scenarios) {
        const baseHeaders = rawResults[sc.id][langs[0]]?.headerRows ?? [];
        const mismatchedHeaders = baseHeaders.filter((_, i) => {
          const wrappedStates = langs.map((l) => Boolean(rawResults[sc.id][l]?.headerRows?.[i]?.wrapped));
          return wrappedStates.some(Boolean) && wrappedStates.some((w) => !w);
        }).length;
        for (const lang of langs) {
          const m = rawResults[sc.id][lang];
          console.log(
            `| \`${sc.id}\` (${lang}) | ${sc.width}px | ${m.docOverflowPx}px | ${m.wrappedBadges.length} | ${m.wrappedButtons.length} | ${mismatchedHeaders === 0 ? '✅ Match' : `❌ ${mismatchedHeaders} mismatch`} |`,
          );
        }
      }

      if (hardFailures.length > 0) {
        console.log(`\n❌ Hard layout failures (${hardFailures.length}):`);
        for (const f of hardFailures) console.log(`  - ${f}`);
      } else {
        console.log('\n✅ Zero horizontal overflows, wrapped badges, wrapped buttons, or cross-locale header wrap mismatches!');
      }

      if (warnings.length > 0) {
        console.log(`\n⚠️ Cross-locale height drift warnings (${warnings.length}, threshold ${opts.heightDriftPx}px):`);
        for (const w of warnings) console.log(`  - ${w}`);
      } else {
        console.log(`✅ All card heights consistent within ${opts.heightDriftPx}px across all locales.`);
      }
    }

    const failed = hardFailures.length > 0 || (opts.strict && warnings.length > 0);
    process.exitCode = failed ? 1 : 0;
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
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(`i18n UI audit failed: ${err.message}`);
  process.exit(1);
});
