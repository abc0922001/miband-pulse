import crypto from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { AppConfig } from '../config.js';
import { PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function createTestServer(password = 'super-secret-pass', staticToken = 'static-tok-123') {
  const key = crypto.randomBytes(32);
  const db = new PulseDatabase(':memory:', key);
  const config: AppConfig = {
    port: 3000,
    host: '127.0.0.1',
    dataDir: '/tmp',
    timeZone: 'Asia/Taipei',
    apiAuthPassword: password,
    apiAccessToken: staticToken,
    appSecret: '',
    corsOrigin: 'https://example.com',
    syncIntervalMinutes: 0,
  };
  const auth = new BearerAuthManager({
    password,
    staticAccessToken: staticToken,
    signingKey: key,
    db,
  });
  const scheduler = new SyncScheduler(db, config.timeZone, 0);
  const app = createApp({ config, db, auth, scheduler });
  return { app, db };
}

describe('Hono API, Bearer Auth & CORS', () => {
  it('enforces Bearer auth, issues session token on login, and sets CORS headers', async () => {
    const { app, db } = createTestServer();

    // CORS preflight for optional cross-origin API access
    const preflight = await app.request('/api/dashboard/today', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      'https://example.com',
    );

    // Unauthenticated call returns 401
    const unauth = await app.request('/api/dashboard/today');
    expect(unauth.status).toBe(401);

    // Wrong password returns 401
    const badLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(badLogin.status).toBe(401);

    // Valid password returns Bearer session token
    const goodLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'super-secret-pass' }),
    });
    expect(goodLogin.status).toBe(200);
    const { token } = (await goodLogin.json()) as { token: string };
    expect(token.startsWith('mp_')).toBe(true);

    // Authenticated dashboard call succeeds
    const dash = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(dash.status).toBe(200);
    const body = (await dash.json()) as { date: string; miConnected: boolean };
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.miConnected).toBe(false);

    // Static access token works on HRV export endpoint (iOS Shortcuts)
    const exp = await app.request('/api/export/hrv?days=7', {
      headers: { Authorization: 'Bearer static-tok-123' },
    });
    expect(exp.status).toBe(200);
    const expJson = (await exp.json()) as { unit: string; samples: unknown[] };
    expect(expJson.unit).toBe('ms');

    // Public health endpoint reports package.json version dynamically
    const health = await app.request('/api/health');
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { ok: boolean; version: string };
    const serverPkg = JSON.parse(
      fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.version).toBe(serverPkg.version);

    // Unknown /api/* route returns 404 JSON and impossible calendar dates return 400
    const notFound = await app.request('/api/nonexistent-route', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(notFound.status).toBe(404);
    const badDate = await app.request('/api/dashboard/day/2026-02-31', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(badDate.status).toBe(400);

    // Security headers are attached
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('DENY');

    db.close();
  });

  it('defaults CORS off, revokes tokens when API_AUTH_PASSWORD rotates, and allows downward step correction', async () => {
    const { loadConfig } = await import('../config.js');
    const { encryptString, decryptString } = await import('../storage/secret.js');
    const cfgDefault = loadConfig({});
    expect(cfgDefault.corsOrigin).toBe('');
    expect(loadConfig({ CORS_ORIGIN: '' }).corsOrigin).toBe('');
    expect(() => loadConfig({ TZ: 'Invalid/Timezone_XYZ' })).toThrow(/Invalid TZ/i);

    // Rotating API_AUTH_PASSWORD invalidates prior 30-day tokens
    const key = crypto.randomBytes(32);
    const db = new PulseDatabase(':memory:', key);
    const authOld = new BearerAuthManager({ password: 'old-env-password', staticAccessToken: '', signingKey: key, db });
    const issued = authOld.issueSessionToken(db.getUserById('default')!);
    expect(authOld.resolveToken(issued.token)).not.toBeNull();
    const authRotated = new BearerAuthManager({ password: 'new-env-password', staticAccessToken: '', signingKey: key, db });
    expect(authRotated.resolveToken(issued.token)).toBeNull();

    // Truncated GCM auth tags are rejected
    const enc = encryptString('secret', key);
    const parts = enc.split(':');
    parts[2] = Buffer.alloc(4).toString('base64');
    expect(() => decryptString(parts.join(':'), key)).toThrow(/tag length/i);

    // Steps upsert allows wearable-only re-sync to correct previously inflated hourly buckets downward
    db.upsertSteps([{ timestamp: 1796800000, steps: 900 }], 'Asia/Taipei');
    db.upsertSteps([{ timestamp: 1796800000, steps: 760 }], 'Asia/Taipei');
    const stepsMap = db.getStepsByDateRange('2026-12-01', '2026-12-31');
    const total = [...stepsMap.values()].reduce((a, b) => a + b, 0);
    expect(total).toBe(760);

    db.close();
  });

  it('enforces open-mode CSRF Origin/MIME checks, rejects null JSON bodies, and preserves SYNC_INTERVAL_MINUTES', async () => {
    const key = crypto.randomBytes(32);
    const db = new PulseDatabase(':memory:', key);
    const config: AppConfig = {
      port: 3000,
      host: '127.0.0.1',
      dataDir: '/tmp',
      timeZone: 'Asia/Taipei',
      apiAuthPassword: '',
      apiAccessToken: '',
      appSecret: '',
      corsOrigin: '',
      syncIntervalMinutes: 30,
    };
    const auth = new BearerAuthManager({
      password: '',
      staticAccessToken: '',
      signingKey: key,
      db,
    });
    const scheduler = new SyncScheduler(db, config.timeZone, config.syncIntervalMinutes);
    const app = createApp({ config, db, auth, scheduler });

    // Cross-origin plain-HTTP Origin header is blocked in Open Mode
    const evilOrigin = await app.request('http://192.168.1.10:3000/api/settings', {
      method: 'PUT',
      headers: {
        Host: '192.168.1.10:3000',
        Origin: 'http://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ age: 40 }),
    });
    expect(evilOrigin.status).toBe(403);

    // Same-site (different subdomain) Sec-Fetch-Site is also blocked in Open Mode
    const sameSite = await app.request('http://pulse.lan:3000/api/settings', {
      method: 'PUT',
      headers: {
        Host: 'pulse.lan:3000',
        'Sec-Fetch-Site': 'same-site',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ age: 40 }),
    });
    expect(sameSite.status).toBe(403);

    // Parameterized spoofed Content-Type is rejected with 415
    const spoofedMime = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; foo=application/json' },
      body: JSON.stringify({ age: 40 }),
    });
    expect(spoofedMime.status).toBe(415);

    // Non-empty body with missing Content-Type is rejected with 415
    const missingMime = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Length': '10' },
      body: JSON.stringify({ age: 40 }),
    });
    expect(missingMime.status).toBe(415);

    // Valid JSON null body returns 400 (never 500)
    const nullBody = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    });
    expect(nullBody.status).toBe(400);

    // GET /api/settings reflects env SYNC_INTERVAL_MINUTES (30) and saving unrelated fields preserves it
    const get1 = await app.request('/api/settings');
    expect(get1.status).toBe(200);
    expect(((await get1.json()) as { profile: { syncIntervalMinutes: number } }).profile.syncIntervalMinutes).toBe(30);

    const putAge = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ age: 35, syncIntervalMinutes: 30 }),
    });
    expect(putAge.status).toBe(200);
    expect(db.hasCustomSyncInterval('default')).toBe(false);

    // Explicitly changing syncIntervalMinutes persists a custom override
    const putInterval = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ syncIntervalMinutes: 15 }),
    });
    expect(putInterval.status).toBe(200);
    expect(db.hasCustomSyncInterval('default')).toBe(true);
    expect(db.getUserProfile('default', 30).syncIntervalMinutes).toBe(15);

    db.close();
  });

  it('isolates stale Bearer token bursts from login rate-limit, rate-limits password changes, clamps trends days, and resets stale syncing on logout', async () => {
    const { app, db } = createTestServer('super-secret-pass', 'static-tok-123');

    // 12 parallel stale Bearer requests on /api/* must NOT lock out POST /api/auth/login
    for (let i = 0; i < 12; i++) {
      const r = await app.request('/api/dashboard/today', {
        headers: { Authorization: 'Bearer expired_token_value' },
      });
      expect(r.status).toBe(401);
    }
    const loginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'super-secret-pass' }),
    });
    expect(loginRes.status).toBe(200);
    const { token } = (await loginRes.json()) as { token: string };

    // Rate-limit brute-forcing currentPassword on PUT /api/account
    for (let i = 0; i < 10; i++) {
      const badPw = await app.request('/api/account', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ currentPassword: 'wrong', newPassword: 'new-password-123' }),
      });
      expect(badPw.status).toBe(403);
    }
    const throttledPw = await app.request('/api/account', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ currentPassword: 'wrong', newPassword: 'new-password-123' }),
    });
    expect(throttledPw.status).toBe(429);

    // Unclamped/fractional ?days= values normalize to identical ETag & clamped window
    const t999 = await app.request('/api/dashboard/trends?days=999', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const t90 = await app.request('/api/dashboard/trends?days=90', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(t999.status).toBe(200);
    expect(t999.headers.get('etag')).toBe(t90.headers.get('etag'));

    // Display name > 64 chars rejected
    const longName = await app.request('/api/account', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ displayName: 'x'.repeat(65) }),
    });
    expect(longName.status).toBe(400);

    // POST /api/mi/logout resets stuck 'syncing' status back to 'idle'
    db.saveSyncStatus({
      lastSyncAt: null,
      lastSyncStatus: 'syncing',
      lastSyncError: null,
      lastAttemptAt: 1000,
      consecutiveFailures: 0,
      authExpired: false,
      deviceModel: null,
      lastCounts: null,
    });
    const logoutRes = await app.request('/api/mi/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(logoutRes.status).toBe(200);
    expect(db.getSyncStatus().lastSyncStatus).toBe('idle');

    // Session token `pr` field must be HMAC-keyed (never raw unsalted SHA-256 of API_AUTH_PASSWORD)
    const rawPayload = JSON.parse(
      Buffer.from(token.slice(3).split('.')[0], 'base64url').toString('utf8'),
    ) as { pr: string };
    const unsalted = crypto
      .createHash('sha256')
      .update('env:super-secret-pass')
      .digest('hex')
      .slice(0, 12);
    expect(rawPayload.pr).not.toBe(unsalted);
    expect(rawPayload.pr.length).toBe(16);

    // Cached JSON responses include Vary: Authorization
    const todayRes = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(todayRes.status).toBe(200);
    expect(todayRes.headers.get('vary')?.toLowerCase()).toContain('authorization');

    db.close();
  });
});
