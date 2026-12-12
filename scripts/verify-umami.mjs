#!/usr/bin/env node
/**
 * Verifies Umami Cloud telemetry delivery without polluting production metrics:
 *   1. CORS preflight (OPTIONS) against https://gateway.umami.is/api/send for
 *      Android (`https://localhost`), iOS (`capacitor://localhost`), and Server (`http://localhost:3000`).
 *   2. Real TCP HTTP wire roundtrip (`pageview` -> `install` -> `daily_active` -> `monthly_active`)
 *      against an in-process Umami protocol validator (headers, x-umami-cache chaining, payload schema).
 *   3. Optional live collector write test when `UMAMI_TEST_WEBSITE_ID` (or `--live-id=<uuid>`)
 *      is supplied for a staging/test Umami website (never writes to prod without explicit override).
 *
 * Usage:
 *   npm run telemetry:verify
 *   UMAMI_TEST_WEBSITE_ID=<test-site-uuid> npm run telemetry:verify
 *   node scripts/verify-umami.mjs --live-id=<test-site-uuid> --live-host=chiehmin.github.io
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROD_WEBSITE_ID = 'ce747077-7657-4d7a-bb01-34db0f8cce28';
const UMAMI_ENDPOINT = process.env.UMAMI_ENDPOINT || 'https://gateway.umami.is/api/send';
const UMAMI_FALLBACK_ENDPOINT =
  process.env.UMAMI_FALLBACK_ENDPOINT || 'https://mp-edge.chiehmin18.workers.dev/np/api/send';
const DEFAULT_HOSTNAME = 'chiehmin.github.io';
const FETCH_TIMEOUT_MS = 10_000;

function parseArgs(argv) {
  const args = {
    liveId: process.env.UMAMI_TEST_WEBSITE_ID || '',
    liveHost: process.env.UMAMI_TEST_HOSTNAME || DEFAULT_HOSTNAME,
    allowProd: process.env.UMAMI_ALLOW_PROD === '1',
    skipCors: argv.includes('--skip-cors'),
  };
  for (const arg of argv) {
    if (arg.startsWith('--live-id=')) args.liveId = arg.slice('--live-id='.length).trim();
    else if (arg.startsWith('--live-host=')) args.liveHost = arg.slice('--live-host='.length).trim();
    else if (arg === '--allow-prod') args.allowProd = true;
  }
  return args;
}

function readPackageVersion() {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return String(pkg.version || '0.0.0');
}

async function checkCorsPreflightsForEndpoint(endpoint, label) {
  const origins = ['https://localhost', 'capacitor://localhost', 'http://localhost:3000'];
  for (const origin of origins) {
    const res = await fetch(endpoint, {
      method: 'OPTIONS',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers':
          'content-type,x-umami-website-id,x-umami-hostname,x-umami-cache',
      },
    });
    assert.ok(
      res.status >= 200 && res.status < 300,
      `Expected 2xx OPTIONS preflight on ${label} for ${origin}, got ${res.status}`,
    );
    const allowOrigin = res.headers.get('access-control-allow-origin');
    const allowMethods = (res.headers.get('access-control-allow-methods') || '').toUpperCase();
    const allowHeaders = (res.headers.get('access-control-allow-headers') || '').toLowerCase();
    assert.ok(
      allowOrigin === '*' || allowOrigin === origin,
      `Unexpected Access-Control-Allow-Origin on ${label} for ${origin}: ${allowOrigin}`,
    );
    assert.ok(
      allowMethods.includes('POST'),
      `POST missing from Allow-Methods on ${label} for ${origin}`,
    );
    assert.ok(
      allowHeaders === '*' ||
        (allowHeaders.includes('x-umami-website-id') &&
          allowHeaders.includes('x-umami-hostname') &&
          allowHeaders.includes('x-umami-cache')),
      `Required Umami headers rejected in Allow-Headers on ${label} for ${origin}: ${allowHeaders}`,
    );
    console.log(`[PASS] ${label} CORS preflight OK for ${origin} (HTTP ${res.status})`);
  }
}

async function checkCorsPreflights() {
  await checkCorsPreflightsForEndpoint(UMAMI_ENDPOINT, 'primary');
  if (UMAMI_FALLBACK_ENDPOINT && UMAMI_FALLBACK_ENDPOINT !== UMAMI_ENDPOINT) {
    await checkCorsPreflightsForEndpoint(UMAMI_FALLBACK_ENDPOINT, 'fallback');
  }
}

async function sendUmamiSequence(endpoint, websiteId, hostname, version) {
  const installId = crypto.randomUUID();
  const base = {
    website: websiteId,
    hostname,
    url: '/app/android',
    title: 'MiBand Pulse (mobile)',
    language: 'zh-TW',
    screen: '390x844',
    referrer: '',
    id: installId,
  };
  const sequence = [
    { name: undefined, data: undefined, label: 'pageview' },
    {
      name: 'install',
      data: { mode: 'mobile', platform: 'android', version },
      label: 'install',
    },
    {
      name: 'daily_active',
      data: {
        mode: 'mobile',
        platform: 'android',
        version,
        lang: 'zh-TW',
        theme: 'dark',
        mi_region: 'sg',
        device_model: 'Xiaomi Smart Band 11 NFC',
        workouts_7d: 3,
        has_hrv: true,
        install_age: '0d',
      },
      label: 'daily_active',
    },
    {
      name: 'monthly_active',
      data: { mode: 'mobile', platform: 'android', version },
      label: 'monthly_active',
    },
    {
      name: 'mi_login_result',
      data: { mode: 'mobile', platform: 'android', version, status: 'success', step: 'password', region: 'sg' },
      label: 'mi_login_result',
    },
    {
      name: 'mi_region_changed',
      data: { mode: 'mobile', platform: 'android', version, from: 'cn', to: 'sg' },
      label: 'mi_region_changed',
    },
  ];

  let cacheToken;
  const responses = [];
  for (const step of sequence) {
    const headers = {
      'Content-Type': 'application/json',
      'x-umami-website-id': websiteId,
      'x-umami-hostname': hostname,
    };
    if (cacheToken) headers['x-umami-cache'] = cacheToken;

    const payload = step.name ? { ...base, name: step.name, data: step.data } : base;
    const res = await fetch(endpoint, {
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      headers,
      body: JSON.stringify({ type: 'event', payload }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const text = await res.text();
    assert.equal(res.status, 200, `${step.label} returned HTTP ${res.status}: ${text}`);
    const body = JSON.parse(text);
    assert.notEqual(body.disabled, true, `${step.label} was disabled by Umami collector`);
    assert.equal(typeof body.cache, 'string', `${step.label} missing cache token: ${text}`);
    cacheToken = body.cache;
    responses.push({ label: step.label, ...body });
  }
  return responses;
}

async function checkLocalWireContract(version) {
  const seen = [];
  let handlerError = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const payload = body.payload || {};
        assert.equal(req.url, '/api/send');
        assert.equal(req.method, 'POST');
        assert.equal(body.type, 'event');
        assert.equal(req.headers['x-umami-website-id'], payload.website);
        assert.equal(req.headers['x-umami-hostname'], payload.hostname);
        if (payload.name) {
          assert.ok(payload.name.length <= 50, `Event name too long: ${payload.name}`);
        }
        if (seen.length > 0) {
          assert.equal(
            req.headers['x-umami-cache'],
            `cache-${seen.length}`,
            'Expected x-umami-cache token from prior event',
          );
        }
        seen.push(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            cache: `cache-${seen.length}`,
            sessionId: 'local-sess',
            visitId: 'local-visit',
          }),
        );
      } catch (err) {
        handlerError = err;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  try {
    const res = await sendUmamiSequence(
      `http://127.0.0.1:${addr.port}/api/send`,
      PROD_WEBSITE_ID,
      DEFAULT_HOSTNAME,
      version,
    );
    if (handlerError) throw handlerError;
    assert.equal(res.length, 6);
    assert.equal(seen[2].data.mi_region, 'sg');
    assert.equal(seen[2].data.device_model, 'Xiaomi Smart Band 11 NFC');
    assert.equal(seen[2].data.workouts_7d, 3);
    assert.equal(seen[2].data.has_hrv, true);
    assert.equal(seen[2].data.mi_connected, undefined);
    assert.equal(seen[4].name, 'mi_login_result');
    assert.equal(seen[5].name, 'mi_region_changed');
    console.log('[PASS] Local Umami wire contract validated (6/6 events, cache chained)');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = readPackageVersion();

  if (!args.skipCors) {
    await checkCorsPreflights();
  }
  await checkLocalWireContract(version);

  if (!args.liveId) {
    console.log(
      '[SKIP] Live POST skipped (set UMAMI_TEST_WEBSITE_ID=<test-uuid> to send real test events without polluting production).',
    );
    return;
  }

  if (args.liveId === PROD_WEBSITE_ID && !args.allowProd) {
    throw new Error(
      'Refusing to send test traffic to production UMAMI_WEBSITE_ID without --allow-prod (or UMAMI_ALLOW_PROD=1). Create a dedicated test website in Umami Cloud and pass its ID via UMAMI_TEST_WEBSITE_ID.',
    );
  }

  const results = await sendUmamiSequence(UMAMI_ENDPOINT, args.liveId, args.liveHost, version);
  for (const r of results) {
    console.log(
      `[PASS] Live Umami accepted ${r.label} (sessionId=${r.sessionId}, visitId=${r.visitId})`,
    );
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
