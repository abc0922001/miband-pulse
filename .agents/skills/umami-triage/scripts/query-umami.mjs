#!/usr/bin/env node
/**
 * MiBand Pulse — Umami Cloud REST API Triage Script
 *
 * API-first telemetry reader (zero external dependencies, Node 22+).
 * Looks up UMAMI_API_KEY from:
 *   1. process.env.UMAMI_API_KEY
 *   2. <repo-root>/.env.local
 *   3. ~/.config/miband-pulse/umami.env
 *
 * Fails fast with setup instructions if no API key is configured.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../..');

const DEFAULT_WEBSITE_ID = 'ce747077-7657-4d7a-bb01-34db0f8cce28';
const DEFAULT_API_ENDPOINT = 'https://api.umami.is/v1';
const REQUEST_TIMEOUT_MS = 15_000;

function parseEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function loadConfig() {
  const repoEnvPath = path.join(REPO_ROOT, '.env.local');
  const homeEnvPath = path.join(os.homedir(), '.config', 'miband-pulse', 'umami.env');

  const homeEnv = parseEnvFile(homeEnvPath);
  const repoEnv = parseEnvFile(repoEnvPath);

  let apiKey = '';
  let source = 'none';
  if (process.env.UMAMI_API_KEY?.trim()) {
    apiKey = process.env.UMAMI_API_KEY.trim();
    source = 'env:UMAMI_API_KEY';
  } else if (repoEnv.UMAMI_API_KEY?.trim()) {
    apiKey = repoEnv.UMAMI_API_KEY.trim();
    source = repoEnvPath;
  } else if (homeEnv.UMAMI_API_KEY?.trim()) {
    apiKey = homeEnv.UMAMI_API_KEY.trim();
    source = homeEnvPath;
  }

  const websiteId =
    process.env.UMAMI_WEBSITE_ID?.trim() ||
    repoEnv.UMAMI_WEBSITE_ID?.trim() ||
    homeEnv.UMAMI_WEBSITE_ID?.trim() ||
    DEFAULT_WEBSITE_ID;

  const endpoint = (
    process.env.UMAMI_API_ENDPOINT?.trim() ||
    repoEnv.UMAMI_API_ENDPOINT?.trim() ||
    homeEnv.UMAMI_API_ENDPOINT?.trim() ||
    DEFAULT_API_ENDPOINT
  ).replace(/\/+$/, '');

  return { apiKey, source, websiteId, endpoint, repoEnvPath, homeEnvPath };
}

function printMissingKeyGuide(repoEnvPath) {
  console.error('UMAMI_API_KEY is not configured.\n');
  console.error('Quick 2-step setup (never committed to git; .env.* is gitignored):');
  console.error('  1. Open https://cloud.umami.is/settings/api-keys and click "Create key" (e.g. miband-pulse-triage).');
  console.error('  2. Save it locally with chmod 600:');
  console.error(
    `     printf 'UMAMI_API_KEY=%s\\n' '<YOUR_API_KEY>' > ${JSON.stringify(repoEnvPath)} && chmod 600 ${JSON.stringify(repoEnvPath)}`,
  );
  console.error('\nThen re-run: node .agents/skills/umami-triage/scripts/query-umami.mjs');
}

function parseArgs(argv) {
  const opts = {
    hours: null,
    days: null,
    sessions: 5,
    json: false,
    checkConfig: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--check-config') {
      opts.checkConfig = true;
    } else if (arg === '--hours' && argv[i + 1]) {
      opts.hours = Math.max(1, Number(argv[++i]) || 24);
    } else if (arg === '--days' && argv[i + 1]) {
      opts.days = Math.max(1, Number(argv[++i]) || 7);
    } else if (arg === '--sessions' && argv[i + 1]) {
      opts.sessions = Math.max(0, Math.min(20, Number(argv[++i]) || 5));
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: node .agents/skills/umami-triage/scripts/query-umami.mjs [options]',
          '',
          'Options:',
          '  --hours <N>      Query a single window of the last N hours',
          '  --days <N>       Query a single window of the last N days',
          '  --sessions <N>   Max failing sessions to expand (default: 5, max: 20)',
          '  --json           Output structured JSON',
          '  --check-config   Verify API key resolution without calling the API',
        ].join('\n'),
      );
      process.exit(0);
    }
  }
  return opts;
}

async function umamiGet(config, apiPath, params = {}) {
  const url = new URL(`${config.endpoint}/${apiPath.replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-umami-api-key': config.apiKey,
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Umami API ${apiPath} failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalizeRows(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.data)) return raw.data;
  return [];
}

function toCountMap(rows) {
  const map = {};
  for (const row of normalizeRows(rows)) {
    const key = String(row.x ?? row.value ?? row.eventName ?? row.propertyValue ?? 'unknown');
    const count = Number(row.y ?? row.total ?? row.count ?? 0);
    map[key] = (map[key] ?? 0) + count;
  }
  return map;
}

function sortEntries(map, limit = 12) {
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

async function fetchPropertyBreakdown(config, startAt, endAt, eventName, propertyNames) {
  const entries = await Promise.all(
    propertyNames.map(async (propertyName) => {
      try {
        const rows = await umamiGet(config, `websites/${config.websiteId}/event-data/values`, {
          startAt,
          endAt,
          event: eventName,
          propertyName,
        });
        return [propertyName, toCountMap(rows)];
      } catch {
        return [propertyName, {}];
      }
    }),
  );
  return Object.fromEntries(entries);
}

function extractEventProps(records) {
  const props = {};
  for (const r of normalizeRows(records)) {
    const key = r.dataKey ?? r.propertyName;
    if (!key) continue;
    const val =
      r.stringValue ?? r.numberValue ?? r.dateValue ?? r.dataValue ?? r.propertyValue ?? null;
    if (val !== null && val !== undefined) {
      props[String(key)] = val;
    }
  }
  return props;
}

async function inspectRecentSessions(config, startAt, endAt, maxSessions) {
  const page = await umamiGet(config, `websites/${config.websiteId}/events`, {
    startAt,
    endAt,
    page: 1,
    pageSize: 200,
  });
  const rows = normalizeRows(page);

  const loginEvents = rows.filter(
    (r) => r.eventName === 'mi_login_result' || r.eventName === 'sync_error',
  );

  // Group events by sessionId
  const bySession = new Map();
  for (const row of loginEvents) {
    const sid = row.sessionId;
    if (!sid) continue;
    let bucket = bySession.get(sid);
    if (!bucket) {
      bucket = {
        sessionId: sid,
        urlPath: row.urlPath ?? '',
        country: row.country ?? '',
        os: row.os ?? '',
        browser: row.browser ?? '',
        events: [],
      };
      bySession.set(sid, bucket);
    }
    bucket.events.push({
      id: row.id,
      eventName: row.eventName,
      createdAt: row.createdAt,
      urlPath: row.urlPath ?? '',
    });
  }

  // Enrich the most active recent sessions with event-data properties
  const candidates = [...bySession.values()]
    .sort((a, b) => b.events.length - a.events.length)
    .slice(0, Math.max(maxSessions * 2, 10));

  const enriched = [];
  for (const session of candidates) {
    const sampleEvents = session.events
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .slice(-12);

    const detailedEvents = await Promise.all(
      sampleEvents.map(async (ev) => {
        if (!ev.id) return { ...ev, props: {} };
        try {
          const data = await umamiGet(config, `websites/${config.websiteId}/event-data/${ev.id}`);
          return { ...ev, props: extractEventProps(data) };
        } catch {
          return { ...ev, props: {} };
        }
      }),
    );

    const loginCount = detailedEvents.filter((e) => e.eventName === 'mi_login_result').length;
    const errorCount = detailedEvents.filter(
      (e) =>
        (e.eventName === 'mi_login_result' && e.props.status === 'error') ||
        e.eventName === 'sync_error',
    ).length;
    const successCount = detailedEvents.filter(
      (e) => e.eventName === 'mi_login_result' && e.props.status === 'success',
    ).length;

    enriched.push({
      sessionId: session.sessionId,
      urlPath: session.urlPath,
      country: session.country,
      os: session.os,
      totalMatchedEvents: session.events.length,
      sampledLoginEvents: loginCount,
      sampledErrors: errorCount,
      sampledSuccesses: successCount,
      stuck: errorCount > 0 && successCount === 0,
      sequence: detailedEvents.map((e) => ({
        at: e.createdAt,
        event: e.eventName,
        ...e.props,
      })),
    });
  }

  const failingSessions = enriched
    .filter((s) => s.sampledErrors > 0)
    .sort((a, b) => Number(b.stuck) - Number(a.stuck) || b.sampledErrors - a.sampledErrors)
    .slice(0, maxSessions);

  return {
    sampledEventRows: rows.length,
    uniqueActiveLoginSessions: bySession.size,
    failingSessions,
  };
}

async function queryWindow(config, label, durationMs, maxSessions) {
  const endAt = Date.now();
  const startAt = endAt - durationMs;

  const [stats, eventMetrics, loginProps, syncErrorProps, dailyActiveProps, sessions] =
    await Promise.all([
      umamiGet(config, `websites/${config.websiteId}/stats`, { startAt, endAt }),
      umamiGet(config, `websites/${config.websiteId}/metrics`, {
        startAt,
        endAt,
        type: 'event',
      }),
      fetchPropertyBreakdown(config, startAt, endAt, 'mi_login_result', [
        'status',
        'step',
        'challenge',
        'error_code',
        'platform',
        'version',
        'region',
      ]),
      fetchPropertyBreakdown(config, startAt, endAt, 'sync_error', [
        'error_code',
        'platform',
        'version',
        'region',
      ]),
      fetchPropertyBreakdown(config, startAt, endAt, 'daily_active', [
        'device_model',
        'version',
        'platform',
        'mi_region',
        'has_hrv',
      ]),
      maxSessions > 0
        ? inspectRecentSessions(config, startAt, endAt, maxSessions).catch(() => null)
        : Promise.resolve(null),
    ]);

  const events = toCountMap(eventMetrics);
  return {
    label,
    startAt,
    endAt,
    stats,
    events,
    loginProps,
    syncErrorProps,
    dailyActiveProps,
    sessions,
  };
}

function statVal(stats, key) {
  const raw = stats?.[key];
  if (typeof raw === 'number') return raw;
  if (raw && typeof raw.value === 'number') return raw.value;
  return 0;
}

function formatMapInline(map, limit = 8) {
  const entries = sortEntries(map, limit);
  if (entries.length === 0) return '(none)';
  return entries.map(([k, v]) => `\`${k}\`: ${v}`).join(', ');
}

function renderMarkdown(windows, websiteId) {
  const lines = [];
  lines.push(`# MiBand Pulse Umami Triage Report`);
  lines.push(`Website: \`${websiteId}\` · Generated: ${new Date().toISOString()}`);
  lines.push('');

  lines.push('## 1. Funnel & Health Overview');
  const headerCols = ['Metric', ...windows.map((w) => w.label)];
  lines.push(`| ${headerCols.join(' | ')} |`);
  lines.push(`| ${headerCols.map((_, i) => (i === 0 ? '---' : '---:')).join(' | ')} |`);

  const metricRows = [
    ['Visitors / Visits', (w) => `${statVal(w.stats, 'visitors')} / ${statVal(w.stats, 'visits')}`],
    ['`install`', (w) => String(w.events.install ?? 0)],
    ['`mi_login_result` (total)', (w) => String(w.events.mi_login_result ?? 0)],
    ['└ `status=success`', (w) => String(w.loginProps.status?.success ?? 0)],
    ['└ `status=challenge`', (w) => String(w.loginProps.status?.challenge ?? 0)],
    ['└ `status=error`', (w) => String(w.loginProps.status?.error ?? 0)],
    ['`daily_active`', (w) => String(w.events.daily_active ?? 0)],
    ['`monthly_active`', (w) => String(w.events.monthly_active ?? 0)],
    ['`app_updated`', (w) => String(w.events.app_updated ?? 0)],
    ['`sync_error`', (w) => String(w.events.sync_error ?? 0)],
  ];
  for (const [name, fn] of metricRows) {
    lines.push(`| ${name} | ${windows.map(fn).join(' | ')} |`);
  }
  lines.push('');

  for (const w of windows) {
    lines.push(`## 2. Breakdown (${w.label})`);
    lines.push('### `mi_login_result`');
    lines.push(`- **status**: ${formatMapInline(w.loginProps.status)}`);
    lines.push(`- **step**: ${formatMapInline(w.loginProps.step)}`);
    lines.push(`- **challenge**: ${formatMapInline(w.loginProps.challenge)}`);
    lines.push(`- **error_code**: ${formatMapInline(w.loginProps.error_code)}`);
    lines.push(`- **platform**: ${formatMapInline(w.loginProps.platform)}`);
    lines.push(`- **version**: ${formatMapInline(w.loginProps.version)}`);
    lines.push(`- **region**: ${formatMapInline(w.loginProps.region)}`);
    lines.push('');

    lines.push('### `sync_error`');
    lines.push(`- **error_code**: ${formatMapInline(w.syncErrorProps.error_code)}`);
    lines.push(`- **version**: ${formatMapInline(w.syncErrorProps.version)}`);
    lines.push(`- **platform**: ${formatMapInline(w.syncErrorProps.platform)}`);
    lines.push(`- **region**: ${formatMapInline(w.syncErrorProps.region)}`);
    lines.push('');

    lines.push('### `daily_active`');
    lines.push(`- **device_model**: ${formatMapInline(w.dailyActiveProps.device_model, 12)}`);
    lines.push(`- **version**: ${formatMapInline(w.dailyActiveProps.version)}`);
    lines.push(`- **mi_region**: ${formatMapInline(w.dailyActiveProps.mi_region)}`);
    lines.push(`- **has_hrv**: ${formatMapInline(w.dailyActiveProps.has_hrv)}`);
    lines.push('');

    if (w.sessions) {
      lines.push(
        `### Failing Sessions (${w.label} — ${w.sessions.uniqueActiveLoginSessions} unique login/sync sessions in latest ${w.sessions.sampledEventRows} events)`,
      );
      if (w.sessions.failingSessions.length === 0) {
        lines.push('- No failing login/sync sessions in sampled window.');
      } else {
        for (const s of w.sessions.failingSessions) {
          const badge = s.stuck ? 'STUCK (0 success)' : 'recovered';
          const seq = s.sequence
            .map((e) => {
              if (e.event === 'sync_error') return `sync_error(${e.error_code ?? '?'})`;
              const detail =
                e.status === 'error'
                  ? `error:${e.error_code ?? '?'}`
                  : e.status === 'challenge'
                    ? `challenge:${e.challenge ?? '?'}`
                    : `${e.status ?? '?'}${e.region ? `:${e.region}` : ''}`;
              return `${e.step ?? '?'}/${detail}`;
            })
            .join(' -> ');
          lines.push(
            `- \`${s.sessionId.slice(0, 8)}\` [${badge}] ${s.urlPath || '?'} · ${s.country || '?'} · ${s.os || '?'} (${s.totalMatchedEvents} events): ${seq}`,
          );
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = loadConfig();

  if (opts.checkConfig) {
    console.log(
      JSON.stringify(
        {
          configured: Boolean(config.apiKey),
          source: config.source,
          websiteId: config.websiteId,
          endpoint: config.endpoint,
        },
        null,
        2,
      ),
    );
    process.exit(config.apiKey ? 0 : 2);
  }

  if (!config.apiKey) {
    printMissingKeyGuide(config.repoEnvPath);
    process.exit(2);
  }

  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const targets =
    opts.hours !== null
      ? [{ label: `Last ${opts.hours}h`, ms: opts.hours * HOUR, sessions: opts.sessions }]
      : opts.days !== null
        ? [{ label: `Last ${opts.days}d`, ms: opts.days * DAY, sessions: opts.sessions }]
        : [
            { label: 'Last 24h', ms: 24 * HOUR, sessions: opts.sessions },
            { label: 'Last 7d', ms: 7 * DAY, sessions: 0 },
          ];

  const windows = await Promise.all(
    targets.map((t) => queryWindow(config, t.label, t.ms, t.sessions)),
  );

  if (opts.json) {
    console.log(JSON.stringify({ websiteId: config.websiteId, windows }, null, 2));
  } else {
    console.log(renderMarkdown(windows, config.websiteId));
  }
}

main().catch((err) => {
  console.error(`[umami-triage] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
