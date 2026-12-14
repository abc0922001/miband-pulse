import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_USER_ID } from '@miband-pulse/core';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import type { AppConfig } from '../config.js';
import { matchesIfNoneMatch, ResponseCache } from '../http/cache.js';
import { PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function makeConfig(): AppConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    secretKey: 'test-secret-phase4',
    apiAuthPassword: '',
    apiAuthToken: '',
    corsOrigin: '',
    trustProxy: false,
    timeZone: 'Asia/Taipei',
    syncIntervalMinutes: 60,
    telemetryEnabled: false,
    telemetryUrl: '',
    telemetryWebsiteId: '',
    telemetryHost: '',
  };
}

describe('Phase 4 Server Improvements (Cache, RFC 9110 ETag, Single-Query Meta, Account Hygiene)', () => {
  const openDbs: PulseDatabase[] = [];
  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  function createTestEnv() {
    const key = crypto.createHash('sha256').update('phase4-key').digest();
    const db = new PulseDatabase(':memory:', key);
    openDbs.push(db);
    const config = makeConfig();
    const auth = new BearerAuthManager({
      password: '',
      staticAccessToken: '',
      signingKey: key,
      db,
    });
    const scheduler = new SyncScheduler(db, config.timeZone, config.syncIntervalMinutes);
    const app = createApp({ config, db, auth, scheduler });
    return { db, auth, scheduler, app };
  }

  it('matches RFC 9110 If-None-Match headers (wildcard, comma list, strong/weak, proxy -gzip suffix)', () => {
    const etag = 'W/"abcd:today:default:2026-12-10:12:v3:s0"';
    expect(matchesIfNoneMatch('*', etag)).toBe(true);
    expect(matchesIfNoneMatch(etag, etag)).toBe(true);
    expect(matchesIfNoneMatch('"abcd:today:default:2026-12-10:12:v3:s0"', etag)).toBe(true);
    expect(matchesIfNoneMatch('W/"abcd:today:default:2026-12-10:12:v3:s0-gzip"', etag)).toBe(true);
    expect(
      matchesIfNoneMatch(
        'W/"other-tag", W/"abcd:today:default:2026-12-10:12:v3:s0-br", "third"',
        etag,
      ),
    ).toBe(true);
    expect(matchesIfNoneMatch('W/"abcd:today:default:2026-12-10:12:v2:s0"', etag)).toBe(false);
    expect(matchesIfNoneMatch(undefined, etag)).toBe(false);
  });

  it('evicts stale versions for the same user without evicting other family members', () => {
    const cache = new ResponseCache(4);
    let computeB = 0;
    cache.getOrCompute('today:userB:v1', 'W/"b1"', 'userB', 1, () => {
      computeB += 1;
      return { user: 'B' };
    });
    // User A syncs repeatedly across 5 versions; stale userA versions must be evicted cleanly
    // so userB's hot cache entry is never pushed out of the 4-slot LRU.
    for (let v = 1; v <= 5; v++) {
      cache.getOrCompute(`today:userA:v${v}`, `W/"a${v}"`, 'userA', v, () => ({ v }));
    }
    expect(cache.size).toBe(2);
    cache.getOrCompute('today:userB:v1', 'W/"b1"', 'userB', 1, () => {
      computeB += 1;
      return { user: 'B-recomputed' };
    });
    expect(computeB).toBe(1);
  });

  it('returns 304 Not Modified on /api/dashboard/today with comma-separated and -gzip If-None-Match', async () => {
    const { app } = createTestEnv();
    const first = await app.request('/api/dashboard/today');
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();

    const gzipTag = etag!.replace(/"$/, '-gzip"');
    const second = await app.request('/api/dashboard/today', {
      headers: { 'If-None-Match': `W/"stale", ${gzipTag}` },
    });
    expect(second.status).toBe(304);
  });

  it('listUsersWithSyncMeta returns accurate single-query connection, sync status, and custom interval metadata', () => {
    const { db } = createTestEnv();
    const alice = db.createUser({ username: 'alice', displayName: 'Alice', role: 'member' });
    db.saveMiCredentials(
      {
        userId: 'mi_alice',
        ssecurity: 's',
        serviceToken: 't',
        passToken: 'p',
        deviceId: 'dev_a',
        region: 'sg',
      },
      alice.id,
    );
    db.saveUserProfile({ syncIntervalMinutes: 15 }, alice.id, 60);
    db.saveSyncStatus(
      {
        lastSyncAt: 1733800000,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastCounts: { heartRate: 5, restingHr: 1, sleep: 1, spo2: 2, steps: 3, calories: 1, workouts: 0, stress: 0 },
      },
      alice.id,
    );

    const rows = db.listUsersWithSyncMeta(60);
    expect(rows.length).toBe(2);
    const adminRow = rows.find((r) => r.id === DEFAULT_USER_ID)!;
    const aliceRow = rows.find((r) => r.id === alice.id)!;

    expect(adminRow.miConnected).toBe(false);
    expect(adminRow.hasCustomSyncInterval).toBe(false);
    expect(adminRow.syncIntervalMinutes).toBe(60);
    expect(adminRow.syncStatus.lastSyncAt).toBeNull();

    expect(aliceRow.miConnected).toBe(true);
    expect(aliceRow.hasCustomSyncInterval).toBe(true);
    expect(aliceRow.syncIntervalMinutes).toBe(15);
    expect(aliceRow.syncStatus.lastSyncAt).toBe(1733800000);
  });

  it('clearHealthMetrics and pruneOldMetrics isolate changes strictly to the target user and bump dataVersion', () => {
    const { db } = createTestEnv();
    const bob = db.createUser({ username: 'bob', displayName: 'Bob', role: 'member' });

    const day1Ts = Math.floor(Date.UTC(2026, 0, 10, 4, 0, 0) / 1000); // 2026-01-10 Asia/Taipei
    const day2Ts = Math.floor(Date.UTC(2026, 11, 10, 4, 0, 0) / 1000); // 2026-12-10 Asia/Taipei

    db.upsertHeartRateSamples(
      [
        { timestamp: day1Ts, bpm: 62 },
        { timestamp: day2Ts, bpm: 71 },
      ],
      'Asia/Taipei',
      DEFAULT_USER_ID,
    );
    db.upsertHeartRateSamples([{ timestamp: day1Ts, bpm: 68 }], 'Asia/Taipei', bob.id);

    const verBeforePrune = db.getDataVersion(DEFAULT_USER_ID);
    const pruned = db.pruneOldMetrics('2026-06-01', DEFAULT_USER_ID);
    expect(pruned).toBe(1);
    expect(db.getDataVersion(DEFAULT_USER_ID)).toBeGreaterThan(verBeforePrune);
    expect(db.getHeartRateByDate('2026-01-10', DEFAULT_USER_ID)).toHaveLength(0);
    expect(db.getHeartRateByDate('2026-12-10', DEFAULT_USER_ID)).toHaveLength(1);
    // Bob's row on 2026-01-10 must be untouched
    expect(db.getHeartRateByDate('2026-01-10', bob.id)).toHaveLength(1);

    const verBeforeClear = db.getDataVersion(DEFAULT_USER_ID);
    db.clearHealthMetrics(DEFAULT_USER_ID);
    expect(db.getDataVersion(DEFAULT_USER_ID)).toBeGreaterThan(verBeforeClear);
    expect(db.getHeartRateByDate('2026-12-10', DEFAULT_USER_ID)).toHaveLength(0);
    expect(db.getHeartRateByDate('2026-01-10', bob.id)).toHaveLength(1);
  });

  it('verifyCurrentPasswordForUserAsync fails closed when user has no stored or env password', async () => {
    const { db, auth } = createTestEnv();
    const admin = db.getUserById(DEFAULT_USER_ID)!;
    expect(await auth.verifyCurrentPasswordForUserAsync(admin, '')).toBe(false);
    expect(await auth.verifyCurrentPasswordForUserAsync(admin, 'anything')).toBe(false);
  });
});
