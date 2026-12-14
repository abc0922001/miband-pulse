import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  computeSignedNonce,
  EMPTY_SYNC_STATUS,
  isRetryableNetworkError,
  MiAuthExpiredError,
  MiHttpRequest,
  MiHttpResponse,
  MiHttpTransport,
  pullMiFitnessBatch,
  rc4Transform,
  utf8ToBytes,
} from '@miband-pulse/core';
import { BearerAuthManager } from '../auth/bearer.js';
import { createApp } from '../app.js';
import { AppConfig } from '../config.js';
import { PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function createTestConfig(): AppConfig {
  return {
    port: 3000,
    host: '127.0.0.1',
    dataDir: '/tmp/miband-pulse-test',
    timeZone: 'Asia/Taipei',
    syncIntervalMinutes: 60,
    apiAuthPassword: '',
    apiAccessToken: '',
    appSecret: '',
    corsOrigin: '',
  };
}

describe('DB query plans, HTTP ETag caching & sync optimizations (#18)', () => {
  it('eliminates TEMP B-TREE sorts on all range queries and uses covering indexes for hourly rollups', () => {
    const db = new PulseDatabase(':memory:', crypto.randomBytes(32));
    const explain = (sql: string, params: unknown[]) =>
      (db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
        .map((r) => r.detail)
        .join(' | ');

    const hrPlan = explain(
      'SELECT ts, date, bpm, source FROM heart_rate_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      ['default', '2026-11-01', '2026-12-10'],
    );
    const sleepPlan = explain(
      'SELECT start_ts FROM sleep_sessions WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, start_ts ASC',
      ['default', '2026-11-01', '2026-12-10'],
    );
    const spo2Plan = explain(
      'SELECT ts, value FROM spo2_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      ['default', '2026-11-01', '2026-12-10'],
    );
    const workoutPlan = explain(
      'SELECT start_ts FROM workouts WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC, start_ts DESC',
      ['default', '2026-11-01', '2026-12-10'],
    );
    const stepsPlan = explain(
      'SELECT date, SUM(steps) FROM steps_hourly WHERE user_id = ? AND date >= ? AND date <= ? GROUP BY date',
      ['default', '2026-11-01', '2026-12-10'],
    );

    expect(hrPlan).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/i);
    expect(sleepPlan).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/i);
    expect(spo2Plan).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/i);
    expect(workoutPlan).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/i);
    expect(stepsPlan).toMatch(/COVERING INDEX/i);
  });

  it('preserves existing sleep stages on stage-less upserts and serves batched timestamped SpO2', () => {
    const db = new PulseDatabase(':memory:', crypto.randomBytes(32));
    const startTs = 1765209600;
    db.upsertSleepSessions(
      [
        {
          startTime: startTs,
          endTime: startTs + 7 * 3600,
          durationMin: 420,
          deepMin: 95,
          lightMin: 225,
          remMin: 100,
          awakeMin: 12,
          efficiency: 96,
          stages: [{ startTime: startTs, endTime: startTs + 3600, stage: 3 }],
          avgHrvMs: 62,
          minHrvMs: 45,
          maxHrvMs: 80,
          hrvAnalysisTimeSec: startTs + 7 * 3600,
          avgHr: 52,
        },
      ],
      'Asia/Taipei',
    );
    // Stage-less mirror upsert must NOT wipe stored deep/light/rem or stages_json
    db.upsertSleepSessions(
      [
        {
          startTime: startTs,
          endTime: startTs + 7 * 3600,
          durationMin: 420,
          deepMin: 0,
          lightMin: 0,
          remMin: 0,
          awakeMin: 0,
          efficiency: 0,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: null,
        },
      ],
      'Asia/Taipei',
    );
    const rows = db.getSleepSessionsByDateRange('2025-12-01', '2026-12-31');
    expect(rows).toHaveLength(1);
    expect(rows[0].deepMin).toBe(95);
    expect(rows[0].stages).toHaveLength(1);
    expect(rows[0].avgHrvMs).toBe(62);

    db.upsertSpO2(
      [
        { timestamp: startTs + 3600, value: 97 },
        { timestamp: startTs + 7200, value: 98 },
      ],
      'Asia/Taipei',
    );
    const batched = db.getSpO2SamplesWithTimestampsByDateRange('2025-12-01', '2026-12-31');
    expect(batched).toEqual([
      { timestamp: startTs + 3600, value: 97 },
      { timestamp: startTs + 7200, value: 98 },
    ]);
  });

  it('serves ETag / 304 Not Modified on dashboard & trends and invalidates on data mutation', async () => {
    const config = createTestConfig();
    const key = crypto.randomBytes(32);
    const db = new PulseDatabase(':memory:', key);
    const auth = new BearerAuthManager({
      password: '',
      staticAccessToken: '',
      signingKey: key,
      db,
    });
    const scheduler = new SyncScheduler(db, config.timeZone, 60);
    const app = createApp({ config, db, auth, scheduler });

    const res1 = await app.request('/api/dashboard/trends?days=14');
    expect(res1.status).toBe(200);
    const etag1 = res1.headers.get('etag');
    expect(etag1).toBeTruthy();

    // Repeat with matching If-None-Match -> 304 Not Modified
    const res304 = await app.request('/api/dashboard/trends?days=14', {
      headers: { 'If-None-Match': etag1! },
    });
    expect(res304.status).toBe(304);

    // Mutate user settings -> dataVersion bumps -> new ETag & 200 OK
    db.saveUserProfile({ stepGoal: 10000 });
    const res2 = await app.request('/api/dashboard/trends?days=14', {
      headers: { 'If-None-Match': etag1! },
    });
    expect(res2.status).toBe(200);
    expect(res2.headers.get('etag')).not.toBe(etag1);

    // hasMiCredentials avoids AES-GCM decrypt while accurately tracking connection state
    expect(db.hasMiCredentials()).toBe(false);
    db.saveMiCredentials({
      userId: '123',
      ssecurity: 'abc',
      serviceToken: 'tok',
      passToken: 'pt',
      deviceId: 'wb_1',
      region: 'sg',
    });
    expect(db.hasMiCredentials()).toBe(true);
    db.saveSyncStatus({ ...EMPTY_SYNC_STATUS, lastSyncStatus: 'ok' });
    expect(db.getDataVersion()).toBeGreaterThan(0);
  });

  it('classifies native iOS/Android timeout & network errors as retryable', () => {
    expect(isRetryableNetworkError(new Error('MiHttp request failed: [timeout] 要求逾時。'))).toBe(true);
    expect(isRetryableNetworkError(new Error('MiHttp request failed: [network] 網路連線中斷'))).toBe(true);
    expect(isRetryableNetworkError(new Error('The request timed out.'))).toBe(true);
    expect(isRetryableNetworkError(new Error('SocketTimeoutException: Read timed out'))).toBe(true);
    expect(isRetryableNetworkError(new Error('UnknownHostException: Unable to resolve host'))).toBe(true);
    expect(isRetryableNetworkError(new MiAuthExpiredError('expired'))).toBe(false);
    expect(isRetryableNetworkError(new Error('Blocked URL: not allowed'))).toBe(false);
  });

  it('skips get_source_list and trims resting_latest limit on incremental sync with knownDeviceModel', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('inc-skip-source-key-0123456789'));
    const seenUrls: string[] = [];
    let restingLatestLimit: number | null = null;

    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        seenUrls.push(req.url);
        const params = new URLSearchParams(req.body ?? '');
        const signedNonce = computeSignedNonce(ssecurity, params.get('_nonce')!);
        const payload = JSON.parse(
          bytesToUtf8(rc4Transform(signedNonce, base64ToBytes(params.get('data')!))),
        ) as { params?: Array<{ key: string; limit: number }> };
        if (req.url.includes('get_latest_fitness_data')) {
          restingLatestLimit = payload.params?.[0]?.limit ?? null;
        }
        const respPlain = JSON.stringify({
          code: 0,
          result: req.url.includes('get_sport_records_by_time')
            ? { sport_records: [], has_more: false }
            : { data_list: [], has_more: false },
        });
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain))),
        };
      },
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const batch = await pullMiFitnessBatch(
      {
        userId: '123',
        ssecurity,
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'wb_1',
        region: 'sg',
      },
      7,
      'Asia/Taipei',
      transport,
      { sinceSec: nowSec - 1800, knownDeviceModel: 'miwear.watch.q66gln' },
    );

    expect(seenUrls.some((u) => u.includes('get_source_list'))).toBe(false);
    expect(restingLatestLimit).toBe(7);
    expect(batch.deviceModel).toBe('miwear.watch.q66gln');
  });
});
