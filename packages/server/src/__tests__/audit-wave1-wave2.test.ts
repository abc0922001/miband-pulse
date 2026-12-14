import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { hashPassword } from '../auth/password.js';
import type { AppConfig } from '../config.js';
import { DEFAULT_USER_ID, PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function deriveMasterKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miband-wave12-'));
  tempDirs.push(dir);
  return dir;
}

function createTestCtx(
  overrides: Partial<AppConfig> = {},
  staticWebDir?: string,
) {
  const key = deriveMasterKey(overrides.appSecret ?? 'test-wave12-secret');
  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: makeTempDir(),
    timeZone: 'Asia/Taipei',
    syncIntervalMinutes: 0,
    appSecret: 'test-wave12-secret',
    apiAuthPassword: '',
    apiAccessToken: '',
    corsOrigin: '',
    trustProxy: false,
    ...overrides,
  };
  const db = new PulseDatabase(':memory:', key);
  const auth = new BearerAuthManager({
    password: config.apiAuthPassword,
    staticAccessToken: config.apiAccessToken,
    signingKey: key,
    db,
  });
  const scheduler = new SyncScheduler(db, config.timeZone, 0);
  const app = createApp({ config, db, auth, scheduler, staticWebDir });
  return { config, db, auth, scheduler, app };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Audit Wave 1 + Wave 2 Server Security & Reliability Regression Suite', () => {
  it('H-SRV-1: preserves last_mi_user_id across logout so re-binding a different Mi account detects switch', () => {
    const db = new PulseDatabase(':memory:', deriveMasterKey('secret'));
    db.saveMiCredentials({
      userId: 'mi_user_A',
      ssecurity: 'ssecA',
      serviceToken: 'svcA',
      passToken: 'ptA',
      deviceId: 'dev_A',
      region: 'sg',
    });
    expect(db.getLastMiUserId(DEFAULT_USER_ID)).toBe('mi_user_A');
    expect(db.getStableDeviceId(DEFAULT_USER_ID)).toBe('dev_A');

    db.clearMiCredentials(DEFAULT_USER_ID);
    expect(db.loadMiCredentials(DEFAULT_USER_ID)).toBeNull();
    // Crucial: last_mi_user_id survives logout so re-binding Mi Account B detects switchedMiAccount=true!
    expect(db.getLastMiUserId(DEFAULT_USER_ID)).toBe('mi_user_A');

    db.clearStableDeviceId(DEFAULT_USER_ID);
    expect(db.getStableDeviceId(DEFAULT_USER_ID)).toBeNull();
    db.close();
  });

  it('H-SRV-2 & H-WEB-1: sets Cache-Control: no-store + Vary: Authorization on sensitive APIs and returns 404 for missing /assets/*', async () => {
    const staticDir = makeTempDir();
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>');
    fs.writeFileSync(path.join(staticDir, 'assets', 'app-abc123.js'), 'console.log("ok");');

    const { app, db } = createTestCtx({}, staticDir);

    const accountRes = await app.request('/api/account');
    expect(accountRes.status).toBe(200);
    expect(accountRes.headers.get('cache-control')).toBe('no-store');
    expect((accountRes.headers.get('vary') ?? '').toLowerCase()).toContain('authorization');

    const hrvRes = await app.request('/api/export/hrv');
    expect(hrvRes.status).toBe(200);
    expect(hrvRes.headers.get('cache-control')).toBe('no-store');
    expect((hrvRes.headers.get('vary') ?? '').toLowerCase()).toContain('authorization');

    // ETag dashboard route keeps `private, no-cache` + `Vary: Authorization`
    const todayRes = await app.request('/api/dashboard/today');
    expect(todayRes.status).toBe(200);
    expect(todayRes.headers.get('cache-control')).toBe('private, no-cache');
    expect((todayRes.headers.get('vary') ?? '').toLowerCase()).toContain('authorization');

    // Missing hashed asset MUST return 404 no-store, NEVER 200 index.html immutable!
    const missingAsset = await app.request('/assets/old-deleted-chunk.js');
    expect(missingAsset.status).toBe(404);
    expect(missingAsset.headers.get('cache-control')).toBe('no-store');
    expect((missingAsset.headers.get('content-type') ?? '').toLowerCase()).not.toContain('text/html');

    // Non-asset SPA route still serves index.html with no-cache
    const spaRes = await app.request('/trends');
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('cache-control')).toBe('no-cache');
    expect(await spaRes.text()).toContain('SPA');

    db.close();
  });

  it('M-SRV-3: clears Bearer rate-limit lockout on successful login and emits Retry-After on 429', async () => {
    const { app, db } = createTestCtx({ apiAuthPassword: 'admin-password' });

    // Exhaust 30 failed Bearer attempts to trigger 429 lockout
    for (let i = 0; i < 30; i++) {
      const r = await app.request('/api/account', {
        headers: { Authorization: `Bearer bad-tok-${i}` },
      });
      expect(r.status).toBe(401);
    }
    const locked = await app.request('/api/account', {
      headers: { Authorization: 'Bearer bad-tok-31' },
    });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);

    // Fresh password login MUST clear Bearer lockout so new session works immediately
    const loginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'admin-password' }),
    });
    expect(loginRes.status).toBe(200);
    const { token } = (await loginRes.json()) as { token: string };

    const afterLogin = await app.request('/api/account', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(afterLogin.status).toBe(200);

    db.close();
  });

  it('M-SRV-4 & M-SRV-5: rejects pre-lockdown mpk_* tokens for passwordless users and prevents password-change TOCTOU overwrite', async () => {
    const { app, db, auth } = createTestCtx();

    // Create a passwordless family member in Open Mode and generate their mpk_* token
    const member = db.createUser({ username: 'kid', displayName: 'Kid', role: 'member' });
    const kidMpk = db.getOrCreatePersonalApiToken(member.id);

    // Works in Open Mode
    const beforeLock = await app.request('/api/export/hrv', {
      headers: { Authorization: `Bearer ${kidMpk}` },
    });
    expect(beforeLock.status).toBe(200);

    // Admin locks down instance by setting a password
    db.updateUser(DEFAULT_USER_ID, { passwordHash: hashPassword('admin-secret') });
    expect(auth.isAuthRequired()).toBe(true);

    // Pre-lockdown mpk_* belonging to passwordless member must now be rejected
    const afterLock = await app.request('/api/export/hrv', {
      headers: { Authorization: `Bearer ${kidMpk}` },
    });
    expect(afterLock.status).toBe(401);

    // M-SRV-5: Password CAS guard rejects stale expectedPasswordHash
    const adminBefore = db.getUserById(DEFAULT_USER_ID)!;
    const staleHash = adminBefore.passwordHash;
    db.updateUser(DEFAULT_USER_ID, { passwordHash: hashPassword('concurrent-reset') });
    expect(() =>
      db.updateUser(DEFAULT_USER_ID, {
        passwordHash: hashPassword('attacker-pw'),
        expectedPasswordHash: staleHash,
      }),
    ).toThrow(/modified concurrently/i);

    db.close();
  });

  it('H-CORE-2 & H-CORE-3 (SQLite): sleep & workout SQLite upserts preserve full-night sleep and core workout telemetry', () => {
    const db = new PulseDatabase(':memory:', deriveMasterKey('secret'));
    const startTs = Math.floor(Date.parse('2026-12-10T00:00:00+08:00') / 1000);
    db.upsertSleepSessions(
      [
        {
          startTime: startTs,
          endTime: startTs + 480 * 60,
          inBedStart: startTs,
          inBedEnd: startTs + 480 * 60,
          durationMin: 480,
          deepMin: 100,
          lightMin: 260,
          remMin: 120,
          awakeMin: 10,
          efficiency: 96,
          stages: [{ startTime: startTs, endTime: startTs + 3600, stage: 3 }],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 52,
          tzIn15Min: 32,
          tzOffsetMin: 480,
        },
      ],
      'Asia/Taipei',
    );
    // Upsert a shorter unstaged HRV fragment sharing start_ts
    db.upsertSleepSessions(
      [
        {
          startTime: startTs,
          endTime: startTs + 60 * 60,
          inBedStart: startTs,
          inBedEnd: startTs + 60 * 60,
          durationMin: 60,
          deepMin: 0,
          lightMin: 0,
          remMin: 0,
          awakeMin: 0,
          efficiency: 0,
          stages: [],
          avgHrvMs: 71,
          minHrvMs: 55,
          maxHrvMs: 88,
          hrvAnalysisTimeSec: startTs + 1800,
          avgHr: null,
          tzIn15Min: 32,
          tzOffsetMin: 480,
        },
      ],
      'Asia/Taipei',
    );
    const [sleepRow] = db.getSleepSessionsByDateRange('2026-12-01', '2026-12-31');
    expect(sleepRow.durationMin).toBe(480);
    expect(sleepRow.endTime).toBe(startTs + 480 * 60);
    expect(sleepRow.deepMin).toBe(100);
    expect(sleepRow.avgHrvMs).toBe(71);

    // Workout upsert preserves distance/HR/zones against later sparse sync
    const wStart = Math.floor(Date.parse('2026-12-10T10:00:00+08:00') / 1000);
    db.upsertWorkouts(
      [
        {
          startTime: wStart,
          endTime: wStart + 1800,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 5000,
          calories: 350,
          avgHr: 154,
          maxHr: 172,
          minHr: 120,
          avgPaceSecPerKm: 360,
          maxSpeedKmh: 12.5,
          steps: 4600,
          avgCadence: 165,
          zonesSec: { warmup: 60, fatBurn: 240, aerobic: 1000, anaerobic: 500, extreme: 0 },
          tzOffsetMin: 480,
        },
      ],
      'Asia/Taipei',
    );
    db.upsertWorkouts(
      [
        {
          startTime: wStart,
          endTime: wStart + 1800,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: null,
          calories: null,
          avgHr: null,
          maxHr: null,
          minHr: null,
          avgPaceSecPerKm: null,
          maxSpeedKmh: null,
          steps: null,
          avgCadence: null,
          zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
          elevationGainM: 45,
          tzOffsetMin: 480,
        },
      ],
      'Asia/Taipei',
    );
    const [wRow] = db.getWorkoutsByDateRange('2026-12-01', '2026-12-31');
    expect(wRow.distanceM).toBe(5000);
    expect(wRow.avgHr).toBe(154);
    expect(wRow.zonesSec.aerobic).toBe(1000);
    expect(wRow.elevationGainM).toBe(45);

    db.close();
  });

  it('Wave 2.5: preserves admin mpk_* in API_ACCESS_TOKEN-only mode, backfills last_mi_user_id on legacy logout, sets Retry-After on /api/auth/ping 429, and hardens 0o700/0o600 files', async () => {
    const { resolveMasterKey } = await import('../storage/secret.js');
    const masterKey = deriveMasterKey('wave25-test-secret');

    // 1. Data dir (0700) + SQLite db/wal/shm (0600) permissions after migrations
    const tmpDir = makeTempDir();
    const dataDir = path.join(tmpDir, 'data');
    const key = resolveMasterKey(dataDir);
    const dbPath = path.join(dataDir, 'pulse.db');
    const fileDb = new PulseDatabase(dbPath, key);
    // Migrations already wrote schema_version under WAL mode; check permissions before clean close removes -wal/-shm
    expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(dbPath).mode & 0o777).toBe(0o600);
    if (fs.existsSync(`${dbPath}-wal`)) {
      expect(fs.statSync(`${dbPath}-wal`).mode & 0o777).toBe(0o600);
    }
    if (fs.existsSync(`${dbPath}-shm`)) {
      expect(fs.statSync(`${dbPath}-shm`).mode & 0o777).toBe(0o600);
    }
    fileDb.kv.setKv('perm_probe', '1');
    fileDb.close();

    // 2. API_ACCESS_TOKEN-only mode: default admin mpk_* works, passwordless member mpk_* rejected
    const db = new PulseDatabase(':memory:', masterKey);
    const member = db.createUser({ username: 'bob', displayName: 'Bob', role: 'member' });
    const adminToken = db.getOrCreatePersonalApiToken(DEFAULT_USER_ID);
    const memberToken = db.getOrCreatePersonalApiToken(member.id);
    const auth = new BearerAuthManager({
      password: '',
      staticAccessToken: 'static_secret_token_123',
      signingKey: masterKey,
      db,
    });
    expect(auth.resolveToken(adminToken)?.userId).toBe(DEFAULT_USER_ID);
    expect(auth.resolveToken(memberToken)).toBeNull();

    // 3. Upgrade-path logout backfills last_mi_user_id when key was absent before logout
    db.saveMiCredentials({
      userId: 'mi_legacy_777',
      ssecurity: 's',
      serviceToken: 't',
      passToken: 'p',
      deviceId: 'd_old',
      region: 'sg',
    });
    // Simulate pre-61615d3 DB where last_mi_user_id was never written
    db.kv.deleteUserKv(DEFAULT_USER_ID, 'last_mi_user_id');
    db.clearMiCredentials(DEFAULT_USER_ID);
    expect(db.getLastMiUserId(DEFAULT_USER_ID)).toBe('mi_legacy_777');

    // 4. GET /api/auth/ping returns Retry-After on 429
    const config: AppConfig = {
      host: '127.0.0.1',
      port: 0,
      dataDir: ':memory:',
      dbPath: ':memory:',
      timeZone: 'Asia/Taipei',
      syncIntervalMinutes: 30,
      apiAuthPassword: '',
      apiAccessToken: 'static_secret_token_123',
      corsOrigin: '',
      trustProxy: false,
      webDistDir: '/nonexistent-dist',
    };
    const scheduler = new SyncScheduler(db, config.timeZone, 0);
    const app = createApp({ config, db, auth, scheduler, serviceVersion: '0.2.6-test' });
    for (let i = 0; i < 31; i++) {
      await app.request('/api/auth/ping', {
        headers: { Authorization: 'Bearer wrong_tok' },
      });
    }
    const throttled = await app.request('/api/auth/ping', {
      headers: { Authorization: 'Bearer wrong_tok' },
    });
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);

    db.close();
  });
});
