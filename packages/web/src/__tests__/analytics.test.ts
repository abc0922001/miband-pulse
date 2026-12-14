import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnalyticsApiSource,
  classifyErrorMessage,
  collectAnalyticsSnapshot,
  HeartbeatSnapshot,
  installAgeBucket,
  isAnalyticsEnabled,
  isAnalyticsVersionUpgrade,
  normalizeAnalyticsVersion,
  resetAnalyticsFallbackCacheForTests,
  sanitizeAnalyticsDeviceModel,
  setAnalyticsEnabled,
  trackHeartbeat,
  trackMiLoginResult,
  trackMiRegionChanged,
  trackSyncFailure,
  UMAMI_ENDPOINT,
  UMAMI_FALLBACK_ENDPOINT,
  UMAMI_HOSTNAME,
  UMAMI_WEBSITE_ID,
} from '../lib/analytics';
import { registerLocalApiAdapter } from '../lib/localAdapter';
import type { DailyOverview, MiStatusResponse, TrendsResponse } from '../lib/types';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function createMockFetch(
  calls: Call[],
  serverClaim?: (n: number) => { instanceId: string; instanceCreatedAt: number; claims: object } | null,
): typeof fetch {
  let claimCount = 0;
  return async function (this: unknown, input, init) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    }
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ url, headers: (init?.headers as Record<string, string>) ?? {}, body });
    if (url === '/api/telemetry/claim') {
      const res = serverClaim?.(claimCount++) ?? null;
      return res
        ? new Response(JSON.stringify({ ok: true, ...res }), { status: 200 })
        : new Response('{"error":"not found"}', { status: 404 });
    }
    return new Response(JSON.stringify({ cache: 'tok_session_1' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

const snapshot: HeartbeatSnapshot = {
  miConnected: true,
  miRegion: 'sg',
  deviceModel: 'miwear.watch.q66gln',
  workouts7d: 3,
  hasHrv: true,
};
const umamiEvents = (calls: Call[]) =>
  calls
    .filter((c) => c.url === UMAMI_ENDPOINT)
    .map((c) => c.body.payload as Record<string, unknown>);

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 4, 0, 0);

function registerAndroid() {
  registerLocalApiAdapter({
    mode: 'mobile',
    platform: 'android',
    ping: async () => ({
      ok: true,
      service: 'miband-pulse',
      authRequired: false,
      hasPasswordAuth: false,
      authenticated: true,
      multiUser: false,
      userCount: 1,
      user: null,
    }),
    request: async () => ({}) as never,
  });
}

describe('Umami cookieless anonymous app analytics', () => {
  const storage = new MemoryStorage();

  beforeEach(() => {
    storage.clear();
    resetAnalyticsFallbackCacheForTests();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
    registerAndroid();
  });

  afterEach(() => {
    registerLocalApiAdapter(null);
  });

  const heartbeat = (fetchImpl: typeof fetch, nowMs: number, token?: string) =>
    trackHeartbeat({
      lang: 'zh-TW',
      theme: 'dark',
      token,
      getSnapshot: async () => snapshot,
      force: true,
      nowMs,
      versionOverride: '0.2.0',
      fetchImpl,
    });

  it('sends install + daily + monthly once with a stable random install UUID and zero PII', async () => {
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    expect(await heartbeat(fetchImpl, NOW)).toEqual(['install', 'daily_active', 'monthly_active']);

    const events = umamiEvents(calls);
    expect(events).toHaveLength(4);
    expect(calls[0].headers['x-umami-website-id']).toBe(UMAMI_WEBSITE_ID);
    expect(calls[1].headers['x-umami-cache']).toBe('tok_session_1');

    const id = events[0].id as string;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(events.every((e) => e.id === id && e.url === '/app/android')).toBe(true);
    expect(events[0].name).toBeUndefined(); // pageview

    expect(events[1]).toMatchObject({
      name: 'install',
      data: { mode: 'mobile', platform: 'android', version: '0.2.0' },
    });
    expect(events[2]).toMatchObject({
      name: 'daily_active',
      data: {
        mode: 'mobile',
        platform: 'android',
        version: '0.2.0',
        lang: 'zh-TW',
        theme: 'dark',
        mi_region: 'sg',
        device_model: 'miwear.watch.q66gln',
        workouts_7d: 3,
        has_hrv: true,
        install_age: '0d',
      },
    });
    expect((events[2].data as Record<string, unknown>).mi_connected).toBeUndefined();
    expect((events[2].data as Record<string, unknown>).has_workouts).toBeUndefined();
    expect(events[3]).toMatchObject({ name: 'monthly_active' });

    // Same day again: nothing is sent
    calls.length = 0;
    expect(await heartbeat(fetchImpl, NOW + 3_600_000)).toEqual([]);
    expect(calls).toHaveLength(0);

    // Next day: only daily, same install ID, install age advances
    expect(await heartbeat(fetchImpl, NOW + 2 * DAY)).toEqual(['daily_active']);
    const next = umamiEvents(calls);
    expect(next.every((e) => e.id === id)).toBe(true);
    expect((next[1].data as Record<string, unknown>).install_age).toBe('1-7d');
  });

  it('treats devices upgrading from the pre-UUID ping as existing users (app_updated, no install event)', async () => {
    storage.setItem('miband_pulse_analytics_last_ping_v1', String(NOW - 5 * DAY));
    const calls: Call[] = [];
    expect(await heartbeat(createMockFetch(calls), NOW)).toEqual([
      'app_updated',
      'daily_active',
      'monthly_active',
    ]);
    const events = umamiEvents(calls);
    expect(events[1]).toMatchObject({
      name: 'app_updated',
      data: { mode: 'mobile', platform: 'android', from_version: 'legacy', version: '0.2.0' },
    });
  });

  it('uses the server-issued instance UUID and acks only after Umami accepts', async () => {
    registerLocalApiAdapter(null);
    const instanceId = '11111111-2222-4333-8444-555555555555';
    let ackedDaily = false;
    let blockUmami = true;
    const calls: Call[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ url, headers: (init?.headers as Record<string, string>) ?? {}, body });
      if (url === '/api/telemetry/claim') {
        return new Response(
          JSON.stringify({
            ok: true,
            instanceId,
            instanceCreatedAt: Math.floor((NOW - 40 * DAY) / 1000),
            claims: { install: false, daily: !ackedDaily, monthly: false },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/telemetry/ack') {
        if (body.daily) ackedDaily = true;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (blockUmami) throw new Error('ERR_BLOCKED_BY_CLIENT');
      return new Response(JSON.stringify({ cache: 'tok_session_1' }), { status: 200 });
    };

    // First browser is ad-blocked: Umami fails, so ack is NOT sent
    expect(await heartbeat(fetchImpl, NOW, 'mp_tok')).toEqual([]);
    expect(ackedDaily).toBe(false);
    expect(calls.some((c) => c.url === '/api/telemetry/ack')).toBe(false);

    // Second browser without ad-block succeeds and acks
    calls.length = 0;
    blockUmami = false;
    expect(await heartbeat(fetchImpl, NOW, 'mp_tok')).toEqual(['daily_active']);
    expect(ackedDaily).toBe(true);
    expect(calls[0].url).toBe('/api/telemetry/claim');
    expect(calls[0].headers.Authorization).toBe('Bearer mp_tok');
    const ackCall = calls.find((c) => c.url === '/api/telemetry/ack');
    expect(ackCall?.body).toEqual({ install: false, daily: true, monthly: false });
    const events = umamiEvents(calls);
    expect(events.every((e) => e.id === instanceId && e.url === '/app/server')).toBe(true);
    expect((events[1].data as Record<string, unknown>).install_age).toBe('31d+');

    // Third browser: server says already acked -> nothing sent
    calls.length = 0;
    expect(await heartbeat(fetchImpl, NOW, 'mp_tok')).toEqual([]);
    expect(umamiEvents(calls)).toHaveLength(0);

    // Ad-hoc events reuse the instance ID
    calls.length = 0;
    await trackMiLoginResult(
      { status: 'error', step: 'password', error: new Error('Incorrect password for user@example.com') },
      { force: true, fetchImpl, versionOverride: '0.2.0' },
    );
    const [login] = umamiEvents(calls);
    expect(login.id).toBe(instanceId);
    expect(login).toMatchObject({
      name: 'mi_login_result',
      data: { status: 'error', step: 'password', error_code: 'invalid_credentials', mode: 'server' },
    });
    expect(JSON.stringify(login)).not.toContain('example.com');
  });

  it('reports sync failures as coarse codes, once per code per day', async () => {
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);
    const status = {
      lastSyncAt: 1,
      lastSyncStatus: 'error' as const,
      lastSyncError: 'request to https://sg.hlth.io.mi.com failed: HTTP 429 Too Many Requests',
      lastCounts: null,
    };
    const opts = { force: true, fetchImpl, versionOverride: '0.2.0', nowMs: NOW };
    expect(await trackSyncFailure(status, 'sg', opts)).toBe(true);
    expect(await trackSyncFailure(status, 'sg', opts)).toBe(false);
    expect(await trackSyncFailure({ ...status, lastSyncStatus: 'ok' }, 'sg', opts)).toBe(false);
    const events = umamiEvents(calls);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      name: 'sync_error',
      data: { error_code: 'rate_limited', region: 'sg', platform: 'android' },
    });
  });

  it('buckets install age and classifies errors', () => {
    expect(installAgeBucket(NOW, NOW + 1000)).toBe('0d');
    expect(installAgeBucket(NOW, NOW + 7 * DAY)).toBe('1-7d');
    expect(installAgeBucket(NOW, NOW + 30 * DAY)).toBe('8-30d');
    expect(installAgeBucket(NOW, NOW + 31 * DAY)).toBe('31d+');
    expect(classifyErrorMessage('Failed to fetch')).toBe('network');
    expect(classifyErrorMessage('Invalid verification code')).toBe('otp_invalid');
    expect(classifyErrorMessage('OTP verification failed (code 2)')).toBe('otp_invalid');
    expect(classifyErrorMessage('验证码错误 (code 70014)')).toBe('otp_invalid');
    expect(classifyErrorMessage('Xiaomi error 87001')).toBe('captcha');
    expect(classifyErrorMessage('用户名或密码不正确')).toBe('invalid_credentials');
    expect(classifyErrorMessage('Mi session expired, please log in again')).toBe('auth_expired');
    expect(classifyErrorMessage('')).toBe('other');
  });

  it('respects user opt-out toggle and sends zero requests when disabled', async () => {
    expect(isAnalyticsEnabled()).toBe(true);
    setAnalyticsEnabled(false);
    expect(isAnalyticsEnabled()).toBe(false);

    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);
    expect(await heartbeat(fetchImpl, NOW)).toEqual([]);
    expect(
      await trackMiLoginResult({ status: 'success', step: 'otp', region: 'sg' }, { force: true, fetchImpl }),
    ).toBe(false);
    expect(calls).toHaveLength(0);

    setAnalyticsEnabled(true);
    expect(isAnalyticsEnabled()).toBe(true);
  });

  it('defers daily_active and monthly_active during onboarding and active sync without burning the daily claim', async () => {
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    let currentSnapshot: HeartbeatSnapshot = {
      miConnected: false,
      miRegion: null,
      deviceModel: null,
      workouts7d: 0,
      hasHrv: false,
      syncing: false,
    };
    const run = () =>
      trackHeartbeat({
        lang: 'zh-TW',
        theme: 'dark',
        force: true,
        nowMs: NOW,
        versionOverride: '0.1.7',
        fetchImpl,
        getSnapshot: async () => currentSnapshot,
      });

    // 1. Fresh boot before Mi login: sends install only; daily/monthly remain deferred.
    expect(await run()).toEqual(['install']);
    expect(umamiEvents(calls).map((e) => e.name ?? 'pageview')).toEqual(['pageview', 'install']);
    expect(localStorage.getItem('miband_pulse_analytics_daily_v1')).toBeNull();
    expect(localStorage.getItem('miband_pulse_analytics_monthly_v1')).toBeNull();

    // 2. Repeated checks while still unconfigured emit zero HTTP traffic (no wasted pageviews).
    calls.length = 0;
    expect(await run()).toEqual([]);
    expect(calls).toHaveLength(0);

    // 3. Connected but initial backfill sync still running: waits without consuming daily quota.
    currentSnapshot = {
      miConnected: true,
      miRegion: 'sg',
      deviceModel: 'miwear.watch.q66gln',
      workouts7d: 0,
      hasHrv: false,
      syncing: true,
    };
    expect(await run()).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(localStorage.getItem('miband_pulse_analytics_daily_v1')).toBeNull();

    // 4. Sync finished and historical workouts/HRV/device model are ready: daily_active + monthly_active fire!
    currentSnapshot = {
      miConnected: true,
      miRegion: 'sg',
      deviceModel: 'miwear.watch.q66gln',
      workouts7d: 4,
      hasHrv: true,
      syncing: false,
    };
    expect(await run()).toEqual(['daily_active', 'monthly_active']);
    const events = umamiEvents(calls);
    expect(events.map((e) => e.name ?? 'pageview')).toEqual([
      'pageview',
      'daily_active',
      'monthly_active',
    ]);
    expect(events[1]).toMatchObject({
      name: 'daily_active',
      data: {
        mi_region: 'sg',
        device_model: 'miwear.watch.q66gln',
        workouts_7d: 4,
        has_hrv: true,
        lang: 'zh-TW',
        version: '0.1.7',
      },
    });
    expect((events[1].data as Record<string, unknown>).mi_connected).toBeUndefined();

    // 5. Same day after completion is deduped.
    calls.length = 0;
    expect(await run()).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('keeps server daily/monthly telemetry claims pending until setup & sync settle', async () => {
    registerLocalApiAdapter(null);
    let serverClaims = { install: true, daily: true, monthly: true };
    const ackedBodies: Array<{ install: boolean; daily: boolean; monthly: boolean }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (url === '/api/telemetry/claim') {
        return new Response(
          JSON.stringify({
            ok: true,
            instanceId: 'srv-uuid-99',
            instanceCreatedAt: Math.floor(NOW / 1000),
            claims: { ...serverClaims },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/telemetry/ack') {
        const ack = body as { install: boolean; daily: boolean; monthly: boolean };
        ackedBodies.push(ack);
        if (ack.install) serverClaims.install = false;
        if (ack.daily) serverClaims.daily = false;
        if (ack.monthly) serverClaims.monthly = false;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ cache: 'srv-cache-1' }), { status: 200 });
    };

    let currentSnapshot: HeartbeatSnapshot = {
      miConnected: false,
      miRegion: null,
      deviceModel: null,
      workouts7d: 0,
      hasHrv: false,
    };
    const run = () =>
      trackHeartbeat({
        lang: 'zh-TW',
        theme: 'dark',
        force: true,
        token: 'tok',
        nowMs: NOW,
        versionOverride: '0.1.7',
        fetchImpl,
        getSnapshot: async () => currentSnapshot,
      });

    // Boot unconfigured -> acks install only, leaves daily & monthly pending on server
    expect(await run()).toEqual(['install']);
    expect(ackedBodies[0]).toEqual({ install: true, daily: false, monthly: false });
    expect(serverClaims).toEqual({ install: false, daily: true, monthly: true });

    // Setup finished -> acks daily + monthly
    currentSnapshot = {
      miConnected: true,
      miRegion: 'sg',
      deviceModel: 'miwear.watch.q66gln',
      workouts7d: 2,
      hasHrv: true,
      syncing: false,
    };
    expect(await run()).toEqual(['daily_active', 'monthly_active']);
    expect(ackedBodies[1]).toEqual({ install: false, daily: true, monthly: true });
    expect(serverClaims).toEqual({ install: false, daily: false, monthly: false });
  });

  it('does not fabricate mi_connected=false when getSnapshot rejects transiently', async () => {
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    let fail = true;
    const sent = await trackHeartbeat({
      lang: 'en',
      theme: 'light',
      force: true,
      nowMs: NOW,
      versionOverride: '0.1.7',
      fetchImpl,
      getSnapshot: async () => {
        if (fail) throw new Error('temporary db busy');
        return {
          miConnected: true,
          miRegion: 'de',
          deviceModel: 'miwear.watch.m66nfc',
          workouts7d: 1,
          hasHrv: false,
        };
      },
    });
    // Still installs, but daily/monthly remain unclaimed because snapshot failed.
    expect(sent).toEqual(['install']);
    expect(localStorage.getItem('miband_pulse_analytics_daily_v1')).toBeNull();

    fail = false;
    const retry = await trackHeartbeat({
      lang: 'en',
      theme: 'light',
      force: true,
      nowMs: NOW,
      versionOverride: '0.1.7',
      fetchImpl,
      getSnapshot: async () => ({
        miConnected: true,
        miRegion: 'de',
        deviceModel: 'miwear.watch.m66nfc',
        workouts7d: 1,
        hasHrv: false,
      }),
    });
    expect(retry).toEqual(['daily_active', 'monthly_active']);
  });

  it('collectAnalyticsSnapshot handles unconfigured, initial backfill, 7d workouts, HRV, deviceModel, and legacy fallback', async () => {
    const makeStatus = (overrides: Partial<MiStatusResponse> = {}): MiStatusResponse => ({
      connected: true,
      userId: '22739',
      region: 'sg',
      healthHost: 'sg.hlth.io.mi.com',
      syncing: false,
      syncStatus: {
        lastSyncAt: Math.floor(NOW / 1000),
        lastSyncStatus: 'ok',
        lastSyncError: null,
        deviceModel: 'miwear.watch.q66gln',
        lastCounts: { heartRate: 100, restingHr: 1, sleep: 1, spo2: 10, steps: 1, workouts: 0 },
      },
      ...overrides,
    });
    const makeToday = (overrides: Partial<DailyOverview> = {}): DailyOverview =>
      ({
        date: '2026-12-10',
        workouts: [],
        recentWorkouts7d: 0,
        hasRecentHrv: false,
        ...overrides,
      }) as DailyOverview;

    // 1. Unconfigured -> skips getToday, not ready
    let todayCalled = 0;
    const unconfiguredApi: AnalyticsApiSource = {
      getMiStatus: async () => makeStatus({ connected: false, region: null }),
      getToday: async () => {
        todayCalled += 1;
        return makeToday();
      },
      getTrends: async () => ({ workouts: [] }) as unknown as TrendsResponse,
    };
    expect(await collectAnalyticsSnapshot(unconfiguredApi)).toEqual({
      miConnected: false,
      miRegion: null,
      deviceModel: null,
      workouts7d: 0,
      hasHrv: false,
      syncing: false,
      readyForDaily: false,
    });
    expect(todayCalled).toBe(0);

    // 2. Just connected, first sync still pending (lastSyncAt === null) -> not ready even with busy fallback
    const pendingInitialApi: AnalyticsApiSource = {
      getMiStatus: async () =>
        makeStatus({
          syncing: true,
          syncStatus: { lastSyncAt: null, lastSyncStatus: 'syncing', lastSyncError: null, lastCounts: null },
        }),
      getToday: async () => makeToday(),
      getTrends: async () => ({ workouts: [] }) as unknown as TrendsResponse,
    };
    expect(
      await collectAnalyticsSnapshot(pendingInitialApi, { allowBusyReturningFallback: true }),
    ).toMatchObject({
      miConnected: true,
      miRegion: 'sg',
      syncing: true,
      readyForDaily: false,
    });

    // 3. Returning session idle: 3 workouts in past 7d (0 today), HRV available, band model populated
    const historicalWorkoutApi: AnalyticsApiSource = {
      getMiStatus: async () => makeStatus(),
      getToday: async () => makeToday({ workouts: [], recentWorkouts7d: 3, hasRecentHrv: true }),
      getTrends: async () => ({ workouts: [] }) as unknown as TrendsResponse,
    };
    expect(await collectAnalyticsSnapshot(historicalWorkoutApi)).toEqual({
      miConnected: true,
      miRegion: 'sg',
      deviceModel: 'miwear.watch.q66gln',
      workouts7d: 3,
      hasHrv: true,
      syncing: false,
      readyForDaily: true,
    });

    // 4. Older server missing recentWorkouts7d & hasRecentHrv falls back cleanly to getTrends(14)
    const legacyServerApi: AnalyticsApiSource = {
      getMiStatus: async () => makeStatus(),
      getToday: async () => ({ date: '2026-12-10', workouts: [] }) as unknown as DailyOverview,
      getTrends: async (days) => {
        expect(days).toBe(14);
        return {
          hrvBaselineMean: 58,
          workouts: [
            { date: '2026-12-09', sportKey: 'running' },
            { date: '2026-12-05', sportKey: 'running' },
            { date: '2026-12-01', sportKey: 'running' }, // outside 7d window
          ],
        } as unknown as TrendsResponse;
      },
    };
    expect(await collectAnalyticsSnapshot(legacyServerApi)).toMatchObject({
      miConnected: true,
      miRegion: 'sg',
      deviceModel: 'miwear.watch.q66gln',
      workouts7d: 2,
      hasHrv: true,
      readyForDaily: true,
    });

    // 5. Returning user offline (lastSyncAt present, auto-sync hanging) uses fallback once grace elapses
    const offlineReturningApi: AnalyticsApiSource = {
      getMiStatus: async () => makeStatus({ syncing: true }),
      getToday: async () => makeToday({ recentWorkouts7d: 2, hasRecentHrv: true }),
      getTrends: async () => ({ workouts: [] }) as unknown as TrendsResponse,
    };
    expect(await collectAnalyticsSnapshot(offlineReturningApi)).toMatchObject({
      readyForDaily: false,
      syncing: true,
    });
    expect(
      await collectAnalyticsSnapshot(offlineReturningApi, { allowBusyReturningFallback: true }),
    ).toMatchObject({
      miConnected: true,
      miRegion: 'sg',
      deviceModel: 'miwear.watch.q66gln',
      workouts7d: 2,
      hasHrv: true,
      readyForDaily: true,
    });
  });

  it('tracks manual Mi region switches and sanitizes device models strictly against PII', async () => {
    expect(sanitizeAnalyticsDeviceModel('Xiaomi Smart Band 11 NFC')).toBe('Xiaomi Smart Band 11 NFC');
    expect(sanitizeAnalyticsDeviceModel('Redmi Watch 5 Lite')).toBe('Redmi Watch 5 Lite');
    expect(sanitizeAnalyticsDeviceModel('miwear.watch.q66gln')).toBe('miwear.watch.q66gln');
    expect(sanitizeAnalyticsDeviceModel("Chieh-Min's Band")).toBe('unknown');
    expect(sanitizeAnalyticsDeviceModel('mihlth.xiaomi.fitness.phone')).toBe('unknown');
    expect(sanitizeAnalyticsDeviceModel('9876543210')).toBe('unknown');
    expect(sanitizeAnalyticsDeviceModel('AA:BB:CC:DD:EE:FF')).toBe('unknown');
    expect(sanitizeAnalyticsDeviceModel(null)).toBe('unknown');

    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);
    expect(
      await trackMiRegionChanged('cn', 'cn', { force: true, fetchImpl, versionOverride: '0.1.7' }),
    ).toBe(false);
    expect(
      await trackMiRegionChanged('cn', 'sg', { force: true, fetchImpl, versionOverride: '0.1.7' }),
    ).toBe(true);
    const [evt] = umamiEvents(calls);
    expect(evt).toMatchObject({
      name: 'mi_region_changed',
      data: { from: 'cn', to: 'sg', mode: 'mobile', platform: 'android', version: '0.1.7' },
    });
  });

  it('speaks valid Umami v2 HTTP protocol over real fetch() and chains x-umami-cache across events', async () => {
    const received: Array<{
      headers: http.IncomingHttpHeaders;
      body: { type?: string; payload?: Record<string, unknown> };
    }> = [];

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = JSON.parse(raw) as { type?: string; payload?: Record<string, unknown> };
        const idx = received.length;
        received.push({ headers: req.headers, body });

        // Validate real Umami Gateway contract: website & hostname headers must match payload
        if (
          req.url !== '/api/send' ||
          req.method !== 'POST' ||
          body.type !== 'event' ||
          req.headers['x-umami-website-id'] !== UMAMI_WEBSITE_ID ||
          req.headers['x-umami-hostname'] !== UMAMI_HOSTNAME ||
          body.payload?.website !== UMAMI_WEBSITE_ID ||
          body.payload?.hostname !== UMAMI_HOSTNAME
        ) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid umami payload' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            cache: idx === 0 ? 'umami_cache_token_1' : 'umami_cache_token_2',
            sessionId: 'sess-1',
            visitId: 'visit-1',
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const sent = await trackHeartbeat({
        lang: 'zh-TW',
        theme: 'dark',
        force: true,
        nowMs: NOW,
        versionOverride: '0.1.7',
        endpointOverride: `http://127.0.0.1:${port}/api/send`,
        getSnapshot: async () => ({
          miConnected: true,
          miRegion: 'sg',
          deviceModel: 'miwear.watch.q66gln',
          workouts7d: 3,
          hasHrv: true,
          syncing: false,
        }),
      });

      expect(sent).toEqual(['install', 'daily_active', 'monthly_active']);
      expect(received).toHaveLength(4);
      // 1st hit = pageview (no cache token yet) -> subsequent events must send x-umami-cache
      expect(received[0].body.payload?.name).toBeUndefined();
      expect(received[0].headers['x-umami-cache']).toBeUndefined();
      expect(received[1].body.payload?.name).toBe('install');
      expect(received[1].headers['x-umami-cache']).toBe('umami_cache_token_1');
      expect(received[2].body.payload?.name).toBe('daily_active');
      expect(received[2].headers['x-umami-cache']).toBe('umami_cache_token_2');
      expect(received[2].body.payload?.data).toMatchObject({
        mi_region: 'sg',
        device_model: 'miwear.watch.q66gln',
        workouts_7d: 3,
        has_hrv: true,
      });
      expect(received[3].body.payload?.name).toBe('monthly_active');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('treats missing syncStatus/lastSyncAt (undefined) as not ready for daily_active', async () => {
    const api: AnalyticsApiSource = {
      getMiStatus: async () =>
        ({
          connected: true,
          userId: '12345',
          region: 'sg',
          healthHost: 'sg.hlth.io.mi.com',
          syncing: false,
          syncStatus: undefined,
        }) as unknown as MiStatusResponse,
      getToday: async () => {
        throw new Error('getToday should not be called before initial sync');
      },
      getTrends: async () => {
        throw new Error('getTrends should not be called');
      },
    };
    const snap = await collectAnalyticsSnapshot(api);
    expect(snap.readyForDaily).toBe(false);
  });

  it('queues a follow-up heartbeat when triggered while another heartbeat is in flight', async () => {
    let resolveFirst!: (val: HeartbeatSnapshot) => void;
    const firstSnapshotPromise = new Promise<HeartbeatSnapshot>((r) => {
      resolveFirst = r;
    });
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    // 1st heartbeat runs while sync hasn't settled -> sends only `install`
    const p1 = trackHeartbeat({
      lang: 'en',
      theme: 'dark',
      force: true,
      nowMs: NOW,
      versionOverride: '0.1.7',
      fetchImpl,
      getSnapshot: () => firstSnapshotPromise,
    });

    // 2nd heartbeat arrives mid-flight right as sync finishes -> gets queued and sends daily + monthly
    const p2 = trackHeartbeat({
      lang: 'en',
      theme: 'dark',
      force: true,
      nowMs: NOW,
      versionOverride: '0.1.7',
      fetchImpl,
      getSnapshot: async () => snapshot,
    });

    resolveFirst({
      miConnected: true,
      miRegion: 'sg',
      workouts7d: 0,
      hasHrv: false,
      syncing: true,
      readyForDaily: false,
    });

    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1).toEqual(['install', 'daily_active', 'monthly_active']);
    expect(res2).toEqual(['install', 'daily_active', 'monthly_active']);
  });

  it('acks already-sent server periods even if a later event throws a network error', async () => {
    registerLocalApiAdapter(null);
    const ackPayloads: Array<Record<string, unknown>> = [];
    let umamiSendCount = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (url === '/api/telemetry/claim') {
        return new Response(
          JSON.stringify({
            ok: true,
            instanceId: '22222222-3333-4444-8555-666666666666',
            instanceCreatedAt: Math.floor((NOW - 10 * DAY) / 1000),
            claims: { install: false, daily: true, monthly: true },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/telemetry/ack') {
        ackPayloads.push(body);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      umamiSendCount++;
      // 1 = pageview (ok), 2 = daily_active (ok), 3+ = monthly_active primary & fallback drop!
      if (umamiSendCount >= 3) {
        throw new Error('network dropped mid-batch');
      }
      return new Response(JSON.stringify({ cache: 'tok_partial' }), { status: 200 });
    };

    const sent = await heartbeat(fetchImpl, NOW, 'mp_tok');
    expect(sent).toEqual(['daily_active']);
    expect(ackPayloads).toEqual([{ install: false, daily: true, monthly: false }]);
  });

  it('does not mint a local UUID or emit duplicate install on server /api/telemetry/claim 503/401 errors', async () => {
    registerLocalApiAdapter(null);
    const umamiCalls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url === '/api/telemetry/claim') {
        return new Response(JSON.stringify({ error: 'temporary outage' }), { status: 503 });
      }
      umamiCalls.push(url);
      return new Response(JSON.stringify({ cache: 'should-not-run' }), { status: 200 });
    };

    const sent = await heartbeat(fetchImpl, NOW, 'mp_tok');
    expect(sent).toEqual([]);
    expect(umamiCalls).toHaveLength(0);
    expect(localStorage.getItem('miband_pulse_analytics_install_v1')).toBeNull();
  });

  it('drains a 3rd heartbeat trigger arriving while the 2nd queued heartbeat is running', async () => {
    let resolveFirst!: (val: HeartbeatSnapshot) => void;
    const firstSnapshotPromise = new Promise<HeartbeatSnapshot>((r) => {
      resolveFirst = r;
    });
    let resolveSecond!: (val: HeartbeatSnapshot) => void;
    const secondSnapshotPromise = new Promise<HeartbeatSnapshot>((r) => {
      resolveSecond = r;
    });
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    const p1 = trackHeartbeat({
      lang: 'en',
      theme: 'dark',
      force: true,
      nowMs: NOW,
      versionOverride: '0.1.8',
      fetchImpl,
      getSnapshot: () => firstSnapshotPromise,
    });

    // 2nd trigger queued while 1st is running (still syncing)
    void trackHeartbeat({
      lang: 'en',
      theme: 'dark',
      force: true,
      nowMs: NOW,
      versionOverride: '0.1.8',
      fetchImpl,
      getSnapshot: () => {
        // 3rd trigger arrives mid-flight while 2nd is running and now sync is ready!
        void trackHeartbeat({
          lang: 'en',
          theme: 'dark',
          force: true,
          nowMs: NOW,
          versionOverride: '0.1.8',
          fetchImpl,
          getSnapshot: async () => snapshot,
        });
        return secondSnapshotPromise;
      },
    });

    resolveFirst({
      miConnected: true,
      miRegion: 'sg',
      workouts7d: 0,
      hasHrv: false,
      syncing: true,
      readyForDaily: false,
    });

    await new Promise((r) => setTimeout(r, 10));
    resolveSecond({
      miConnected: true,
      miRegion: 'sg',
      workouts7d: 0,
      hasHrv: false,
      syncing: true,
      readyForDaily: false,
    });

    const sent = await p1;
    expect(sent).toEqual(['install', 'daily_active', 'monthly_active']);
  });

  it('sends directly to Umami Cloud first and never touches fallback proxy when primary succeeds', async () => {
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    const sent = await heartbeat(fetchImpl, NOW);
    expect(sent).toEqual(['install', 'daily_active', 'monthly_active']);
    expect(calls.every((c) => c.url === UMAMI_ENDPOINT)).toBe(true);
    expect(calls.some((c) => c.url === UMAMI_FALLBACK_ENDPOINT)).toBe(false);
  });

  it('falls back to the edge proxy on DNS/network failure and stays sticky for the rest of the batch', async () => {
    const attemptedUrls: string[] = [];
    const deliveredEvents: Array<string | undefined> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      attemptedUrls.push(url);
      if (url === UMAMI_ENDPOINT) {
        throw new TypeError('Failed to fetch');
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { payload?: { name?: string } };
      deliveredEvents.push(parsed.payload?.name);
      return new Response(JSON.stringify({ cache: 'tok_proxy_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const sent = await heartbeat(fetchImpl, NOW);
    expect(sent).toEqual(['install', 'daily_active', 'monthly_active']);
    // Only the initial pageview attempted primary; subsequent events went straight to fallback.
    expect(attemptedUrls).toEqual([
      UMAMI_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
    ]);
    expect(deliveredEvents).toEqual([undefined, 'install', 'daily_active', 'monthly_active']);
  });

  it('falls back to the edge proxy on upstream 5xx errors', async () => {
    const attemptedUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      attemptedUrls.push(url);
      if (url === UMAMI_ENDPOINT) {
        return new Response('upstream unavailable', { status: 503 });
      }
      return new Response(JSON.stringify({ cache: 'tok_503_fb' }), { status: 200 });
    };

    const ok = await trackMiLoginResult(
      { status: 'success', step: 'password', region: 'sg' },
      { force: true, versionOverride: '0.2.2', fetchImpl },
    );
    expect(ok).toBe(true);
    expect(attemptedUrls).toEqual([UMAMI_ENDPOINT, UMAMI_FALLBACK_ENDPOINT]);
  });

  it('does not retry on fallback proxy when primary returns 400', async () => {
    const attemptedUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      attemptedUrls.push(url);
      return new Response('bad request', { status: 400 });
    };

    const ok = await trackMiLoginResult(
      { status: 'success', step: 'password', region: 'sg' },
      { force: true, versionOverride: '0.2.2', fetchImpl },
    );
    expect(ok).toBe(false);
    expect(attemptedUrls).toEqual([UMAMI_ENDPOINT]);
  });

  it('falls back to the edge proxy when primary returns synthetic 403 or 451 blocker responses', async () => {
    for (const status of [403, 451]) {
      resetAnalyticsFallbackCacheForTests();
      const attemptedUrls: string[] = [];
      const fetchImpl: typeof fetch = async (input) => {
        const url = String(input);
        attemptedUrls.push(url);
        if (url === UMAMI_ENDPOINT) {
          return new Response('blocked', { status });
        }
        return new Response(JSON.stringify({ cache: `tok_${status}_fb` }), { status: 200 });
      };

      const ok = await trackMiLoginResult(
        { status: 'success', step: 'password', region: 'sg' },
        { force: true, versionOverride: '0.2.2', fetchImpl },
      );
      expect(ok).toBe(true);
      expect(attemptedUrls).toEqual([UMAMI_ENDPOINT, UMAMI_FALLBACK_ENDPOINT]);
    }
  });

  it('disables default production fallback when endpointOverride is explicitly provided', async () => {
    const attemptedUrls: string[] = [];
    const customEndpoint = 'http://127.0.0.1:3999/api/send';
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      attemptedUrls.push(url);
      throw new TypeError('connection refused');
    };

    const ok = await trackMiLoginResult(
      { status: 'success', step: 'password', region: 'sg' },
      { force: true, versionOverride: '0.2.2', endpointOverride: customEndpoint, fetchImpl },
    );
    expect(ok).toBe(false);
    expect(attemptedUrls).toEqual([customEndpoint]);
  });

  it('landing page loads Umami Cloud directly first with a guarded fallback to the edge proxy', () => {
    const siteHtmlPath = fileURLToPath(new URL('../../../../site/index.html', import.meta.url));
    const html = fs.readFileSync(siteHtmlPath, 'utf8');
    expect(html).toContain('src="https://cloud.umami.is/script.js"');
    expect(html).toContain(`data-website-id="${UMAMI_WEBSITE_ID}"`);
    expect(html).toContain('onerror="window.__mpUmamiFallback&&window.__mpUmamiFallback()"');
    expect(html).toContain('window.__mpUmamiFallbackLoaded');
    expect(html).toContain('https://mp-edge.chiehmin18.workers.dev/np/x.js');
    expect(html).toContain('https://mp-edge.chiehmin18.workers.dev/np');
  });

  it('normalizes Nightly versions to X.Y.Z-nightly and emits app_updated once per version transition', async () => {
    expect(normalizeAnalyticsVersion('0.2.2-nightly+91.ce72315')).toBe('0.2.2-nightly');
    expect(normalizeAnalyticsVersion('v0.2.2-nightly+abc1234')).toBe('0.2.2-nightly');
    expect(normalizeAnalyticsVersion('v0.2.2')).toBe('0.2.2');

    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    // 1. Fresh install on 0.2.2 emits install (no app_updated)
    const s1 = await trackHeartbeat({
      lang: 'zh-TW',
      theme: 'dark',
      getSnapshot: async () => snapshot,
      force: true,
      nowMs: NOW,
      versionOverride: '0.2.2',
      fetchImpl,
    });
    expect(s1).toEqual(['install', 'daily_active', 'monthly_active']);

    // 2. Same-day upgrade to 0.2.2-nightly+91.ce72315 emits app_updated immediately with normalized version
    calls.length = 0;
    const s2 = await trackHeartbeat({
      lang: 'zh-TW',
      theme: 'dark',
      getSnapshot: async () => snapshot,
      force: true,
      nowMs: NOW + 60_000,
      versionOverride: '0.2.2-nightly+91.ce72315',
      fetchImpl,
    });
    expect(s2).toEqual(['app_updated']);
    const upd1 = umamiEvents(calls).find((e) => e.name === 'app_updated');
    expect(upd1).toMatchObject({
      name: 'app_updated',
      data: {
        mode: 'mobile',
        platform: 'android',
        from_version: '0.2.2',
        version: '0.2.2-nightly',
      },
    });

    // 3. Consecutive Nightly build on the same base (0.2.2-nightly+92.def5678) does NOT re-fire app_updated
    calls.length = 0;
    const s3 = await trackHeartbeat({
      lang: 'zh-TW',
      theme: 'dark',
      getSnapshot: async () => snapshot,
      force: true,
      nowMs: NOW + 120_000,
      versionOverride: '0.2.2-nightly+92.def5678',
      fetchImpl,
    });
    expect(s3).toEqual([]);

    // 4. Upgrading from 0.2.2-nightly to stable 0.2.3 emits app_updated with from_version='0.2.2-nightly'
    calls.length = 0;
    const s4 = await trackHeartbeat({
      lang: 'zh-TW',
      theme: 'dark',
      getSnapshot: async () => snapshot,
      force: true,
      nowMs: NOW + 180_000,
      versionOverride: '0.2.3',
      fetchImpl,
    });
    expect(s4).toEqual(['app_updated']);
    const upd2 = umamiEvents(calls).find((e) => e.name === 'app_updated');
    expect(upd2).toMatchObject({
      name: 'app_updated',
      data: {
        mode: 'mobile',
        platform: 'android',
        from_version: '0.2.2-nightly',
        version: '0.2.3',
      },
    });
  });

  it('keeps fallback proxy sticky across calls in the same session after primary fails', async () => {
    const attemptedUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      attemptedUrls.push(url);
      if (url === UMAMI_ENDPOINT) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ cache: 'tok_sticky' }), { status: 200 });
    };

    const ok1 = await trackMiLoginResult(
      { status: 'success', step: 'password', region: 'sg' },
      { force: true, versionOverride: '0.2.2-nightly+91.ce72315', fetchImpl },
    );
    const ok2 = await trackMiRegionChanged('cn', 'sg', {
      force: true,
      versionOverride: '0.2.2-nightly+91.ce72315',
      fetchImpl,
    });
    expect(ok1).toBe(true);
    expect(ok2).toBe(true);
    // Primary failed once on first call; second call skipped primary and hit fallback directly.
    expect(attemptedUrls).toEqual([
      UMAMI_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
    ]);
  });

  it('only emits app_updated on forward version upgrades (never downgrades) and falls back to primary if sticky relay fails', async () => {
    expect(isAnalyticsVersionUpgrade(null, '0.2.3')).toBe(true);
    expect(isAnalyticsVersionUpgrade('0.2.2', '0.2.2-nightly')).toBe(true);
    expect(isAnalyticsVersionUpgrade('0.2.2-nightly', '0.2.3')).toBe(true);
    expect(isAnalyticsVersionUpgrade('0.2.3', '0.2.2')).toBe(false);
    expect(isAnalyticsVersionUpgrade('0.2.3-nightly', '0.2.3')).toBe(false);

    // Sticky fallback recovers to primary when fallback relay fails
    let failPrimary = true;
    let failFallback = false;
    const attempted: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      attempted.push(url);
      if (url === UMAMI_ENDPOINT && failPrimary) throw new TypeError('blocked');
      if (url === UMAMI_FALLBACK_ENDPOINT && failFallback) throw new TypeError('relay down');
      return new Response(JSON.stringify({ cache: 'tok_rec' }), { status: 200 });
    };

    const ok1 = await trackMiLoginResult(
      { status: 'success', step: 'password', region: 'sg' },
      { force: true, versionOverride: '0.2.3', fetchImpl },
    );
    expect(ok1).toBe(true);

    // Now relay fails while primary is reachable again -> must recover to primary!
    failPrimary = false;
    failFallback = true;
    const ok2 = await trackMiRegionChanged('sg', 'cn', {
      force: true,
      versionOverride: '0.2.3',
      fetchImpl,
    });
    expect(ok2).toBe(true);
    expect(attempted).toEqual([
      UMAMI_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
      UMAMI_FALLBACK_ENDPOINT,
      UMAMI_ENDPOINT,
    ]);
  });
});
