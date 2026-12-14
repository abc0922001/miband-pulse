import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { hashPassword } from '../auth/password.js';
import { AppConfig } from '../config.js';
import { formatDateInTz } from '@miband-pulse/core';
import { DEFAULT_USER_ID, PulseDatabase } from '../storage/db.js';
import { encryptString } from '../storage/secret.js';
import { SyncScheduler } from '../sync/scheduler.js';

function createTestServer(options?: { password?: string; staticToken?: string }) {
  const key = crypto.randomBytes(32);
  const db = new PulseDatabase(':memory:', key);
  const password = options?.password ?? 'admin-pass';
  const staticToken = options?.staticToken ?? '';
  const config: AppConfig = {
    port: 3000,
    host: '127.0.0.1',
    dataDir: '/tmp',
    timeZone: 'Asia/Taipei',
    apiAuthPassword: password,
    apiAccessToken: staticToken,
    appSecret: '',
    corsOrigin: '',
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
  return { app, db, auth, config };
}

describe('Multi-user support, v1->v2 migration & RBAC', () => {
  it('migrates legacy v1 database and encrypted Mi credentials into default admin without data loss', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'miband-v1-mig-'));
    const dbPath = path.join(tmpDir, 'legacy.db');
    const masterKey = crypto.randomBytes(32);

    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE heart_rate_samples (ts INTEGER PRIMARY KEY, date TEXT NOT NULL, bpm INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'heart_rate');
        CREATE TABLE resting_hr_daily (date TEXT PRIMARY KEY, ts INTEGER NOT NULL, bpm INTEGER NOT NULL);
        CREATE TABLE sleep_sessions (start_ts INTEGER PRIMARY KEY, end_ts INTEGER NOT NULL, date TEXT NOT NULL, duration_min INTEGER NOT NULL, deep_min INTEGER NOT NULL, light_min INTEGER NOT NULL, rem_min INTEGER NOT NULL, awake_min INTEGER NOT NULL, efficiency INTEGER NOT NULL, stages_json TEXT NOT NULL, avg_hrv REAL, min_hrv REAL, max_hrv REAL, hrv_ts INTEGER, avg_hr INTEGER);
        CREATE TABLE spo2_samples (ts INTEGER PRIMARY KEY, date TEXT NOT NULL, value INTEGER NOT NULL);
        CREATE TABLE steps_hourly (ts INTEGER PRIMARY KEY, date TEXT NOT NULL, steps INTEGER NOT NULL);
      `);

      const creds = {
        userId: '123456789',
        passToken: 'ptok',
        ssecurity: 'ssec',
        serviceToken: 'stok',
        deviceId: 'dev_v1',
        region: 'sg',
      };
      const encCreds = encryptString(JSON.stringify(creds), masterKey);
      const now = 1796800000;
      legacy
        .prepare('INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)')
        .run('mi_credentials', encCreds, now);
      legacy
        .prepare('INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)')
        .run('mi_device_id', 'dev_v1', now);
      legacy
        .prepare('INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)')
        .run('user_profile', JSON.stringify({ age: 36, sex: 'female' }), now);
      legacy
        .prepare('INSERT INTO heart_rate_samples (ts, date, bpm, source) VALUES (?, ?, ?, ?)')
        .run(1796780000, '2026-12-09', 72, 'heart_rate');
      legacy
        .prepare('INSERT INTO resting_hr_daily (date, ts, bpm) VALUES (?, ?, ?)')
        .run('2026-12-09', 1796780000, 52);
      legacy
        .prepare(
          `INSERT INTO sleep_sessions (start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min, efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(1796750000, 1796775200, '2026-12-09', 420, 90, 210, 100, 20, 95, '[]', 48, 35, 62, 1796775000, 54);
      legacy
        .prepare('INSERT INTO spo2_samples (ts, date, value) VALUES (?, ?, ?)')
        .run(1796780000, '2026-12-09', 97);
      legacy
        .prepare('INSERT INTO steps_hourly (ts, date, steps) VALUES (?, ?, ?)')
        .run(1796780000, '2026-12-09', 4200);
      legacy.close();

      // Reopen via PulseDatabase -> automatic v1->v2 migration
      const migrated = new PulseDatabase(dbPath, masterKey);
      expect(migrated.countUsers()).toBe(1);
      expect(migrated.getUserById(DEFAULT_USER_ID)?.username).toBe('admin');
      expect(migrated.loadMiCredentials(DEFAULT_USER_ID)?.userId).toBe('123456789');
      expect(migrated.getStableDeviceId(DEFAULT_USER_ID)).toBe('dev_v1');
      expect(migrated.getUserProfile(DEFAULT_USER_ID).age).toBe(36);
      expect(migrated.getUserProfile(DEFAULT_USER_ID).sex).toBe('female');
      expect(migrated.getHeartRateByDate('2026-12-09', DEFAULT_USER_ID)).toHaveLength(1);
      expect(migrated.getRestingHrRange('2026-12-09', '2026-12-09', DEFAULT_USER_ID).get('2026-12-09')).toBe(52);
      expect(migrated.getSleepSessionsByDateRange('2026-12-09', '2026-12-09', DEFAULT_USER_ID)).toHaveLength(1);
      expect(migrated.getSpO2ByDateRange('2026-12-09', '2026-12-09', DEFAULT_USER_ID).get('2026-12-09')).toEqual([97]);
      expect(migrated.getStepsByDateRange('2026-12-09', '2026-12-09', DEFAULT_USER_ID).get('2026-12-09')).toBe(4200);
      migrated.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('isolates health telemetry, Mi credentials, RBAC permissions, password revocation, and Shortcuts tokens per user', async () => {
    const { app, db, config } = createTestServer({ password: 'admin-secret-pass' });
    const tz = config.timeZone;
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, tz);

    // 1. Backward-compatible admin login without username still works
    const adminLoginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'admin-secret-pass' }),
    });
    expect(adminLoginRes.status).toBe(200);
    const adminLoginJson = (await adminLoginRes.json()) as {
      token: string;
      user: { id: string; username: string; role: string };
    };
    expect(adminLoginJson.user.id).toBe(DEFAULT_USER_ID);
    expect(adminLoginJson.user.role).toBe('admin');
    const adminToken = adminLoginJson.token;

    // 2. Admin creates a family member account (Mom)
    const createMomRes = await app.request('/api/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        username: 'mom',
        displayName: 'Mom',
        password: 'mom-password',
        role: 'member',
      }),
    });
    expect(createMomRes.status).toBe(201);
    const momCreated = (await createMomRes.json()) as {
      user: { id: string; username: string; displayName: string; role: string };
    };
    const momId = momCreated.user.id;
    expect(momCreated.user.username).toBe('mom');
    expect(momCreated.user.role).toBe('member');

    // 3. Seed overlapping timestamps guaranteed to fall on today's date
    const sharedTs = nowSec;
    db.upsertHeartRateSamples(
      [{ timestamp: sharedTs, bpm: 64, source: 'heart_rate' }],
      tz,
      DEFAULT_USER_ID,
    );
    db.upsertHeartRateSamples(
      [{ timestamp: sharedTs, bpm: 88, source: 'heart_rate' }],
      tz,
      momId,
    );
    db.upsertSteps([{ timestamp: sharedTs, steps: 9000 }], tz, DEFAULT_USER_ID);
    db.upsertSteps([{ timestamp: sharedTs, steps: 2100 }], tz, momId);
    db.upsertSleepSessions(
      [
        {
          startTime: sharedTs - 27000,
          endTime: sharedTs,
          durationMin: 450,
          deepMin: 110,
          lightMin: 240,
          remMin: 90,
          awakeMin: 10,
          efficiency: 97,
          stages: [],
          avgHrvMs: 65,
          minHrvMs: 50,
          maxHrvMs: 80,
          hrvAnalysisTimeSec: sharedTs,
          avgHr: 52,
        },
      ],
      tz,
      DEFAULT_USER_ID,
    );
    db.upsertSleepSessions(
      [
        {
          startTime: sharedTs - 24000,
          endTime: sharedTs,
          durationMin: 400,
          deepMin: 80,
          lightMin: 230,
          remMin: 70,
          awakeMin: 20,
          efficiency: 92,
          stages: [],
          avgHrvMs: 39,
          minHrvMs: 30,
          maxHrvMs: 49,
          hrvAnalysisTimeSec: sharedTs,
          avgHr: 60,
        },
      ],
      tz,
      momId,
    );

    // 4. Mom signs in with username + password
    const momLoginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mom', password: 'mom-password' }),
    });
    expect(momLoginRes.status).toBe(200);
    const momLoginJson = (await momLoginRes.json()) as {
      token: string;
      user: { id: string; username: string; role: string };
    };
    const momToken = momLoginJson.token;
    expect(momLoginJson.user.id).toBe(momId);

    // 5. Verify isolated dashboards
    const adminTodayRes = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const momTodayRes = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${momToken}` },
    });
    const adminToday = (await adminTodayRes.json()) as { steps: number; hrvMs: number; date: string };
    const momToday = (await momTodayRes.json()) as { steps: number; hrvMs: number; date: string };

    expect(adminToday.date).toBe(today);
    expect(adminToday.steps).toBe(9000);
    expect(adminToday.hrvMs).toBe(65);
    expect(momToday.steps).toBe(2100);
    expect(momToday.hrvMs).toBe(39);

    // 6. RBAC: Member cannot manage users
    const momListUsers = await app.request('/api/users', {
      headers: { Authorization: `Bearer ${momToken}` },
    });
    expect(momListUsers.status).toBe(403);

    const momCreateUser = await app.request('/api/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${momToken}`,
      },
      body: JSON.stringify({ username: 'dad', displayName: 'Dad', password: 'dad-password' }),
    });
    expect(momCreateUser.status).toBe(403);

    // Open-mode switch endpoint must reject when auth is enabled
    const switchBlocked = await app.request('/api/auth/switch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ userId: momId }),
    });
    expect(switchBlocked.status).toBe(403);

    // 7. Personal Shortcuts API token isolation & rotation
    const momAccRes = await app.request('/api/account', {
      headers: { Authorization: `Bearer ${momToken}` },
    });
    const momAcc = (await momAccRes.json()) as { personalApiToken: string };
    expect(momAcc.personalApiToken.startsWith('mpk_')).toBe(true);

    const momExportRes = await app.request('/api/export/hrv?days=7', {
      headers: { Authorization: `Bearer ${momAcc.personalApiToken}` },
    });
    expect(momExportRes.status).toBe(200);
    const momExport = (await momExportRes.json()) as { samples: Array<{ hrvMs: number }> };
    expect(momExport.samples).toHaveLength(1);
    expect(momExport.samples[0].hrvMs).toBe(39);

    // Personal API token (mpk_*) must be strictly restricted to /api/export/*
    const mpkDashboardBlocked = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${momAcc.personalApiToken}` },
    });
    expect(mpkDashboardBlocked.status).toBe(403);
    const mpkAccountBlocked = await app.request('/api/account', {
      headers: { Authorization: `Bearer ${momAcc.personalApiToken}` },
    });
    expect(mpkAccountBlocked.status).toBe(403);
    const mpkLoginBlocked = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: momAcc.personalApiToken }),
    });
    expect(mpkLoginBlocked.status).toBe(401);
    const mpkPing = await app.request('/api/auth/ping', {
      headers: { Authorization: `Bearer ${momAcc.personalApiToken}` },
    });
    expect(mpkPing.status).toBe(200);
    const mpkPingJson = (await mpkPing.json()) as { authenticated: boolean; user: unknown };
    expect(mpkPingJson.authenticated).toBe(false);
    expect(mpkPingJson.user).toBeNull();

    await app.request('/api/account/token/rotate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${momToken}` },
    });
    const oldTokenRejected = await app.request('/api/export/hrv?days=7', {
      headers: { Authorization: `Bearer ${momAcc.personalApiToken}` },
    });
    expect(oldTokenRejected.status).toBe(401);

    // 8. Changing password immediately invalidates prior session tokens
    const changePassRes = await app.request('/api/account', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${momToken}`,
      },
      body: JSON.stringify({
        currentPassword: 'mom-password',
        newPassword: 'mom-new-password',
      }),
    });
    expect(changePassRes.status).toBe(200);
    const changePassJson = (await changePassRes.json()) as { token: string };
    expect(changePassJson.token).toBeTruthy();

    const staleMomToday = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${momToken}` },
    });
    expect(staleMomToday.status).toBe(401);

    const freshMomToday = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${changePassJson.token}` },
    });
    expect(freshMomToday.status).toBe(200);

    // 9. Admin deleting Mom cascades her telemetry and invalidates her token
    const delRes = await app.request(`/api/users/${momId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(200);

    const deletedMomToday = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${changePassJson.token}` },
    });
    expect(deletedMomToday.status).toBe(401);

    db.close();
  });

  it('allows open-mode family switching when no passwords are configured', async () => {
    const { app, db } = createTestServer({ password: '', staticToken: '' });
    const dad = db.createUser({
      username: 'dad',
      displayName: 'Dad',
      passwordHash: null,
      role: 'member',
    });
    db.saveUserProfile({ age: 58 }, dad.id);

    const switchRes = await app.request('/api/auth/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: dad.id }),
    });
    expect(switchRes.status).toBe(200);
    const switched = (await switchRes.json()) as { token: string; user: { id: string } };
    expect(switched.user.id).toBe(dad.id);

    const dadSettingsRes = await app.request('/api/settings', {
      headers: { Authorization: `Bearer ${switched.token}` },
    });
    const dadSettings = (await dadSettingsRes.json()) as { profile: { age: number } };
    expect(dadSettings.profile.age).toBe(58);

    // Sanity check hash helper directly
    expect(hashPassword('test').startsWith('scrypt$')).toBe(true);

    db.close();
  });

  it('prevents open-mode Admin lockout and refreshes session token when editing own password via /api/users/:id', async () => {
    const { app, db } = createTestServer({ password: '', staticToken: '' });

    // 1. In open mode before Admin has a password, creating a password-protected member is blocked
    const blockedCreate = await app.request('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'kid',
        displayName: 'Kid',
        password: 'kid-password',
      }),
    });
    expect(blockedCreate.status).toBe(400);

    // 1b. Switching to a non-admin member in open mode must NOT allow setting a member password
    // via PUT /api/account before Admin has a password (would permanently lock out Admin).
    const tempMember = db.createUser({
      username: 'sibling',
      displayName: 'Sibling',
      passwordHash: null,
      role: 'member',
    });
    const siblingSwitch = await app.request('/api/auth/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: tempMember.id }),
    });
    const siblingToken = ((await siblingSwitch.json()) as { token: string }).token;
    const blockedMemberAccPass = await app.request('/api/account', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${siblingToken}`,
      },
      body: JSON.stringify({ newPassword: 'sibling-password' }),
    });
    expect(blockedMemberAccPass.status).toBe(400);

    // 1c. Invalid/rotated mpk_* token in open mode must return 401, never fall back to Admin
    const invalidMpkInOpen = await app.request('/api/export/hrv?days=7', {
      headers: { Authorization: 'Bearer mpk_deadbeef000000000000000000000000' },
    });
    expect(invalidMpkInOpen.status).toBe(401);

    // 2. Admin sets own password via /api/account and receives a valid session token
    const setAdminPass = await app.request('/api/account', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: 'admin-first-pass' }),
    });
    expect(setAdminPass.status).toBe(200);
    const adminAcc = (await setAdminPass.json()) as { token: string };
    expect(adminAcc.token).toBeTruthy();

    // 2b. Pre-lockdown open-mode mp_* token for passwordless member must be immediately rejected
    const staleSiblingAfterLockdown = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${siblingToken}` },
    });
    expect(staleSiblingAfterLockdown.status).toBe(401);

    // 2c. Cannot delete primary default admin even if a second admin exists,
    // and cannot demote sole passworded admin if second admin has no password.
    const secondaryAdmin = db.createUser({
      username: 'backup_admin',
      displayName: 'Backup Admin',
      passwordHash: null,
      role: 'admin',
    });
    expect(() => db.deleteUser(DEFAULT_USER_ID)).toThrow(/default admin/i);
    const demoteSoleCredAdmin = await app.request(`/api/users/${DEFAULT_USER_ID}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminAcc.token}`,
      },
      body: JSON.stringify({ role: 'member' }),
    });
    expect(demoteSoleCredAdmin.status).toBe(400);
    db.deleteUser(secondaryAdmin.id);

    // 3. Now Admin can safely create a password-protected member
    const allowedCreate = await app.request('/api/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminAcc.token}`,
      },
      body: JSON.stringify({
        username: 'kid',
        displayName: 'Kid',
        password: 'kid-password',
      }),
    });
    expect(allowedCreate.status).toBe(201);

    // 4. Updating own password via PUT /api/users/default requires currentPassword
    const selfEditNoCurrent = await app.request(`/api/users/${DEFAULT_USER_ID}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminAcc.token}`,
      },
      body: JSON.stringify({ password: 'admin-second-pass' }),
    });
    expect(selfEditNoCurrent.status).toBe(403);

    const selfEdit = await app.request(`/api/users/${DEFAULT_USER_ID}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminAcc.token}`,
      },
      body: JSON.stringify({
        currentPassword: 'admin-first-pass',
        password: 'admin-second-pass',
      }),
    });
    expect(selfEdit.status).toBe(200);
    const selfJson = (await selfEdit.json()) as { token: string };
    expect(selfJson.token).toBeTruthy();

    const staleReq = await app.request('/api/users', {
      headers: { Authorization: `Bearer ${adminAcc.token}` },
    });
    expect(staleReq.status).toBe(401);

    const freshReq = await app.request('/api/users', {
      headers: { Authorization: `Bearer ${selfJson.token}` },
    });
    expect(freshReq.status).toBe(200);

    db.close();
  });
});
