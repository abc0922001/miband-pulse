import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { AppConfig } from '../config.js';
import { PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function createTestServer() {
  const key = crypto.randomBytes(32);
  const db = new PulseDatabase(':memory:', key);
  const config: AppConfig = {
    port: 3000,
    host: '127.0.0.1',
    dataDir: '/tmp',
    timeZone: 'Asia/Taipei',
    apiAuthPassword: 'pw-123456',
    apiAccessToken: 'static-tok-telemetry',
    appSecret: '',
    corsOrigin: '',
    syncIntervalMinutes: 0,
  };
  const auth = new BearerAuthManager({
    password: config.apiAuthPassword,
    staticAccessToken: config.apiAccessToken,
    signingKey: key,
    db,
  });
  const scheduler = new SyncScheduler(db, config.timeZone, 0);
  return { app: createApp({ config, db, auth, scheduler }), db };
}

type ClaimResponse = {
  instanceId: string;
  instanceCreatedAt: number;
  periodDay: string;
  periodMonth: string;
  lastVersion: string | null;
  claims: { install: boolean; daily: boolean; monthly: boolean };
};

describe('Anonymous instance telemetry claims', () => {
  it('requires auth, keeps claims pending until acked, and then dedupes across browsers', async () => {
    const { app } = createTestServer();

    const unauthClaim = await app.request('/api/telemetry/claim', { method: 'POST' });
    expect(unauthClaim.status).toBe(401);
    const unauthAck = await app.request('/api/telemetry/ack', { method: 'POST' });
    expect(unauthAck.status).toBe(401);

    const headers = {
      Authorization: 'Bearer static-tok-telemetry',
      'Content-Type': 'application/json',
    };

    const first = (await (
      await app.request('/api/telemetry/claim', { method: 'POST', headers })
    ).json()) as ClaimResponse;
    expect(first.instanceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.claims).toEqual({ install: true, daily: true, monthly: true });

    // Before ack (e.g. browser had an ad-blocker): another browser still sees pending
    const retry = (await (
      await app.request('/api/telemetry/claim', { method: 'POST', headers })
    ).json()) as ClaimResponse;
    expect(retry.instanceId).toBe(first.instanceId);
    expect(retry.claims).toEqual({ install: true, daily: true, monthly: true });

    // After ack: second browser sees nothing pending and persisted appVersion
    const ackRes = await app.request('/api/telemetry/ack', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        install: true,
        daily: true,
        monthly: true,
        day: first.periodDay,
        month: first.periodMonth,
        appVersion: '0.2.2',
      }),
    });
    expect(ackRes.status).toBe(200);

    const second = (await (
      await app.request('/api/telemetry/claim', { method: 'POST', headers })
    ).json()) as ClaimResponse;
    expect(second.instanceId).toBe(first.instanceId);
    expect(second.instanceCreatedAt).toBe(first.instanceCreatedAt);
    expect(second.periodDay).toBe(first.periodDay);
    expect(second.lastVersion).toBe('0.2.2');
    expect(second.claims).toEqual({ install: false, daily: false, monthly: false });
  });

  it('treats pre-existing databases as upgrades (no install heartbeat) and keeps the original install date', () => {
    const { db } = createTestServer();
    const longAgo = Math.floor(Date.now() / 1000) - 90 * 86_400;
    db.db.prepare('UPDATE users SET created_at = ?').run(longAgo);

    const info = db.getInstanceInfo();
    expect(info.createdAt).toBe(longAgo);
    expect(db.getPendingTelemetryPeriods({ day: '2026-12-10', month: '2026-12' })).toEqual({
      install: false,
      daily: true,
      monthly: true,
    });
    db.ackTelemetryPeriods({ day: '2026-12-10', month: '2026-12' }, { daily: true, monthly: true });
    expect(db.getPendingTelemetryPeriods({ day: '2026-12-11', month: '2026-12' })).toEqual({
      install: false,
      daily: true,
      monthly: false,
    });
  });
});
