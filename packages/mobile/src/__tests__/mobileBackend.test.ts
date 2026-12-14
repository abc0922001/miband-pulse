import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  computeSignedNonce,
  DailyOverview,
  formatDateInTz,
  MiHttpRequest,
  MiHttpResponse,
  MiHttpTransport,
  rc4Transform,
  TrendsResponse,
  utf8ToBytes,
} from '@miband-pulse/core';
import {
  collectAnalyticsSnapshot,
  registerLocalApiAdapter,
  trackHeartbeat,
  UMAMI_ENDPOINT,
} from '@miband-pulse/web';
import { createMobileBackendAdapter } from '../native/mobileBackend.js';
import { InMemoryCredentialStore } from '../native/secureCredentials.js';
import { InMemoryHealthStore } from '../native/sqliteStore.js';

function createMockMiTransport(nowSec: number): MiHttpTransport {
  const ssecurity = bytesToBase64(utf8ToBytes('mobile-test-ssecurity-key-01'));
  const bedtime = nowSec - 9 * 3600;
  const wakeTime = nowSec - 1 * 3600;

  return {
    async request(req: MiHttpRequest): Promise<MiHttpResponse> {
      if (req.url.includes('/pass/serviceLogin?')) {
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: ['sdkRev=1; Domain=.xiaomi.com; Path=/'],
          text: '&&&START&&&{"_sign":"sig_m","qs":"?sid=miothealth","callback":"https://sts-hlth.io.mi.com/healthapp/sts"}',
        };
      }

      if (req.url.includes('/pass/serviceLoginAuth2')) {
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [
            'passToken=mobile_pass_tok; Domain=.xiaomi.com; Expires=Fri, 10 Dec 2027 00:00:00 GMT; Path=/, userId=880011; Domain=.xiaomi.com; Path=/',
          ],
          text:
            '&&&START&&&' +
            JSON.stringify({
              code: 0,
              userId: '880011',
              ssecurity,
              nonce: 1077953830783154176,
              location: 'https://sts-hlth.io.mi.com/healthapp/sts?p_idc=Singapore',
              cUserId: 'enc_880011',
            }),
        };
      }

      if (req.url.startsWith('https://sts-hlth.io.mi.com/healthapp/sts')) {
        return {
          status: 302,
          ok: false,
          headers: { location: 'https://sg.hlth.io.mi.com/healthapp/sts' },
          setCookies: ['miothealth_serviceToken=mobile_svc_tok; Domain=.io.mi.com; Path=/'],
          text: '',
        };
      }

      // Encrypted Mi Health API calls
      if (req.url.includes('.hlth.io.mi.com') || req.url.includes('hlth.io.mi.com')) {
        const isSg = req.url.startsWith('https://sg.hlth.io.mi.com');
        const params = new URLSearchParams(req.body ?? '');
        const nonce = params.get('_nonce')!;
        const data = params.get('data')!;
        const signedNonce = computeSignedNonce(ssecurity, nonce);
        const payload = JSON.parse(bytesToUtf8(rc4Transform(signedNonce, base64ToBytes(data)))) as {
          key?: string;
        };

        let resultObj: Record<string, unknown> = { data_list: [], has_more: false };

        if (isSg) {
          if (req.url.includes('get_source_list')) {
            resultObj = {
              list: [
                {
                  sid: '123456789',
                  model: 'miwear.watch.q66gln',
                  status: 1,
                  update_time: nowSec * 1_000_000_000,
                },
                {
                  sid: 'hlth.gen_1',
                  model: 'mihlth.xiaomi.fitness.phone',
                  status: 2,
                  update_time: (nowSec + 10) * 1_000_000_000,
                },
              ],
            };
          } else if (req.url.includes('get_latest_fitness_data')) {
            resultObj = {
              data_list: [
                {
                  key: 'resting_heart_rate',
                  time: wakeTime,
                  value: JSON.stringify({ bpm: 51, date_time: wakeTime }),
                },
              ],
            };
          } else if (req.url.includes('get_sport_records_by_time')) {
            resultObj = {
              sport_records: [
                {
                  key: 'outdoor_running',
                  category: 'outdoor_running',
                  time: nowSec - 3600,
                  value: JSON.stringify({
                    start_time: nowSec - 3600,
                    end_time: nowSec - 1200,
                    duration: 2400,
                    distance: 6200,
                    calories: 420,
                    avg_hrm: 152,
                    max_hrm: 171,
                    avg_pace: 387,
                    rise_height: 42.5,
                    fall_height: 41.0,
                    train_effect: 3.5,
                    anaerobic_effect: 1.1,
                    recover_time: 20,
                    avg_stride: 1.07,
                    avg_ground_contact_time: 245,
                    timezone: 32,
                  }),
                },
              ],
              has_more: false,
            };
          } else if (payload.key === 'sleep') {
            resultObj = {
              data_list: [
                {
                  key: 'sleep',
                  time: wakeTime,
                  sid: 'xiaomi.watch.miband11',
                  zone_offset: 28800,
                  value: JSON.stringify({
                    bedtime,
                    wake_up_time: wakeTime,
                    bed_timestamp: bedtime - 12 * 60,
                    out_bed_timestamp: wakeTime + 5 * 60,
                    duration: 460,
                    sleep_deep_duration: 100,
                    sleep_light_duration: 250,
                    sleep_rem_duration: 110,
                    sleep_awake_duration: 15,
                    sleep_efficiency: 96,
                    avg_hrv: 66,
                    min_hrv: 49,
                    max_hrv: 85,
                    avg_hr: 51,
                    avg_breath_rate: 15.1,
                    breath_quality: 91,
                    timezone: 32,
                  }),
                },
              ],
              has_more: false,
            };
          } else if (payload.key === 'heart_rate') {
            resultObj = {
              data_list: Array.from({ length: 30 }, (_, idx) => ({
                key: 'heart_rate',
                time: nowSec - 3600 + idx * 60,
                value: JSON.stringify({ bpm: 150, time: nowSec - 3600 + idx * 60 }),
              })),
              has_more: false,
            };
          } else if (payload.key === 'spo2') {
            resultObj = {
              data_list: [
                { key: 'spo2', time: wakeTime, value: JSON.stringify({ spo2: 98, time: wakeTime }) },
              ],
              has_more: false,
            };
          } else if (payload.key === 'steps') {
            resultObj = {
              data_list: [
                { key: 'steps', time: nowSec - 1800, value: JSON.stringify({ steps: 6400, time: nowSec - 1800 }) },
              ],
              has_more: false,
            };
          } else if (payload.key === 'calories') {
            resultObj = {
              data_list: [
                {
                  key: 'calories',
                  time: nowSec - 1800,
                  value: JSON.stringify({ calories: 480, time: nowSec - 1800 }),
                },
              ],
              has_more: false,
            };
          } else if (payload.key === 'stress') {
            resultObj = {
              data_list: [
                {
                  key: 'stress',
                  time: nowSec - 1500,
                  sid: 'xiaomi.watch.miband11',
                  value: JSON.stringify({ stress: 32, time: nowSec - 1500 }),
                },
                {
                  key: 'stress',
                  time: nowSec - 1200,
                  sid: 'xiaomi.watch.miband11',
                  value: JSON.stringify({ stress: 58, time: nowSec - 1200 }),
                },
              ],
              has_more: false,
            };
          }
        }

        const respPlain = JSON.stringify({ code: 0, result: resultObj });
        const encryptedResp = bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain)));
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: encryptedResp,
        };
      }

      throw new Error(`Unexpected request: ${req.url}`);
    },
  };
}

describe('Standalone Mobile Backend Adapter (Zero-Server E2E)', () => {
  beforeEach(() => {
    // Pin wall clock to 14:00 Asia/Taipei so `nowSec - 3600` stays on today's local date regardless of CI time.
    vi.useFakeTimers({ now: Date.parse('2026-12-10T06:00:00Z'), shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('signs into Xiaomi, persists tokens securely, syncs metrics locally, and computes Today & Trends', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const tz = 'Asia/Taipei';
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const transport = createMockMiTransport(nowSec);

    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport,
      getTimeZone: () => tz,
      platform: 'android',
    });

    // 1. Ping boots directly into standalone mode without password gate
    const ping = await adapter.ping();
    expect(ping.ok).toBe(true);
    expect(ping.authRequired).toBe(false);
    expect(ping.authenticated).toBe(true);

    // 2. Initially disconnected
    const beforeStatus = await adapter.request<{ connected: boolean }>('/api/mi/status');
    expect(beforeStatus.connected).toBe(false);

    // 3. Sign in to Mi Fitness directly via native HTTP transport
    const loginRes = await adapter.request<{ ok: boolean; userId: string; region: string }>(
      '/api/mi/login/password',
      {
        method: 'POST',
        body: JSON.stringify({ email: 'runner@example.com', password: 'pw123' }),
      },
    );
    expect(loginRes.ok).toBe(true);
    expect(loginRes.userId).toBe('880011');
    expect(loginRes.region).toBe('sg');

    // Verify credentials stored in secure credential store
    const storedCreds = await credentials.loadCredentials();
    expect(storedCreds?.serviceToken).toBe('mobile_svc_tok');
    expect(storedCreds?.passToken).toBe('mobile_pass_tok');

    // 4. Sync now (awaits in-flight initial sync or runs cleanly)
    const syncRes = await adapter.request<{ ok: boolean; result: Record<string, number> }>(
      '/api/sync/now',
      { method: 'POST', body: JSON.stringify({ days: 7 }) },
    );
    expect(syncRes.ok).toBe(true);
    expect(syncRes.result.heartRate).toBe(30);
    expect(syncRes.result.sleep).toBe(1);
    expect(syncRes.result.hrvSessionsFound).toBe(1);
    expect(syncRes.result.stress).toBe(2);
    expect(syncRes.result.workouts).toBe(1);

    // 5. Update physiology profile (height/weight for TDEE + sync interval)
    const settingsRes = await adapter.request<{ ok: boolean; profile: { heightCm: number; weightKg: number } }>(
      '/api/settings',
      {
        method: 'PUT',
        body: JSON.stringify({ age: 30, sex: 'male', heightCm: 176, weightKg: 70, syncIntervalMinutes: 30 }),
      },
    );
    expect(settingsRes.ok).toBe(true);
    expect(settingsRes.profile.heightCm).toBe(176);

    // 6. Query Today dashboard directly from on-device store
    const today = await adapter.request<DailyOverview & { miConnected: boolean }>('/api/dashboard/today');
    expect(today.miConnected).toBe(true);
    expect(today.date).toBe(formatDateInTz(nowSec, tz));
    expect(today.hrvMs).toBe(66);
    expect(today.restingHrBpm).toBe(51);
    expect(today.spo2Avg).toBe(98);
    expect(today.steps).toBe(6400);
    expect(today.activeCalories).toBe(480);
    expect(today.bmrCalories).toBeGreaterThan(1500);
    expect(today.totalCalories).toBe((today.bmrCalories ?? 0) + 480);
    expect(today.workouts).toHaveLength(1);
    expect(today.workouts[0].elevationGainM).toBe(42.5);
    expect(today.workouts[0].elevationLossM).toBe(41);
    expect(today.workouts[0].aerobicEffect).toBe(3.5);
    expect(today.workouts[0].anaerobicEffect).toBe(1.1);
    expect(today.workouts[0].recoveryTimeHours).toBe(20);
    expect(today.workouts[0].avgStrideCm).toBe(107);
    expect(today.workouts[0].avgGroundContactMs).toBe(245);
    expect(today.workouts[0].tzOffsetMin).toBe(480);
    expect(today.workouts[0].vo2ExcludedByElevation).toBe(false);
    expect(today.workouts[0].vo2MaxEstimate).toBeGreaterThan(30);
    expect(today.travelStatus.active).toBe(false);
    expect(today.recovery.score).toBeGreaterThan(0);
    expect(today.strain.strainPct).toBeGreaterThan(0);
    expect(today.sleep.sleepLatencyMin).toBe(12);
    expect(today.sleep.breathRate).toBe(15.1);
    expect(today.sleep.breathQuality).toBe(91);
    expect(today.healthMonitor.status).toBe('normal');
    expect(today.stress.sampleCount).toBe(2);
    expect(today.stress.avg).toBe(45);
    expect(today.stressSeries).toHaveLength(2);

    // 7. Query Trends directly from on-device store
    const trends = await adapter.request<TrendsResponse>('/api/dashboard/trends?days=14');
    expect(trends.days).toBe(14);
    expect(trends.points).toHaveLength(14);
    expect(trends.workouts).toHaveLength(1);
    expect(trends.avgStress).toBe(45);

    // 8. Auto-sync should be throttled immediately after a successful sync
    expect(await syncManager.isSyncDue(nowSec)).toBe(false);
    expect(await syncManager.isSyncDue(nowSec + 35 * 60)).toBe(true);

    // 9. Region override updates secure credential store
    const regRes = await adapter.request<{ ok: boolean; region: string; healthHost: string }>(
      '/api/mi/region',
      { method: 'PUT', body: JSON.stringify({ region: 'de' }) },
    );
    expect(regRes.region).toBe('de');
    expect(regRes.healthHost).toBe('de.hlth.io.mi.com');

    // 10. Clearing local cache removes health metrics while keeping Mi account connected
    await adapter.clearLocalData?.();
    const afterClear = await adapter.request<DailyOverview & { miConnected: boolean }>('/api/dashboard/today');
    expect(afterClear.miConnected).toBe(true);
    expect(afterClear.steps).toBe(0);
    expect(afterClear.hrvMs).toBeNull();

    // 11. Logout removes tokens from secure credential store
    await adapter.request('/api/mi/logout', { method: 'POST' });
    expect(await credentials.loadCredentials()).toBeNull();
  });

  it('runs two-phase initial sync (quick 3d then 60d backfill) and exposes live sync phases', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const tz = 'Asia/Taipei';
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const transport = createMockMiTransport(nowSec);

    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport,
      getTimeZone: () => tz,
      platform: 'android',
    });

    const observedStates: Array<{ syncing: boolean; phase: string | null; days: number | null }> = [];
    const unsubscribe = adapter.subscribeDataUpdated?.(() => {
      const state = adapter.getSyncState?.();
      if (state) observedStates.push(state);
    });

    await credentials.saveCredentials({
      userId: '880011',
      ssecurity: bytesToBase64(utf8ToBytes('mobile-test-ssecurity-key-01')),
      serviceToken: 'mobile_svc_tok',
      passToken: 'mobile_pass_tok',
      deviceId: 'wb_test',
      region: 'sg',
    });

    await syncManager.syncInitial();
    unsubscribe?.();

    expect(observedStates).toEqual([
      { syncing: true, phase: 'quick', days: 3 },
      { syncing: false, phase: null, days: null },
      { syncing: true, phase: 'backfill', days: 60 },
      { syncing: false, phase: null, days: null },
    ]);
    expect(adapter.getSyncState?.()).toEqual({ syncing: false, phase: null, days: null });
  });

  it('defers daily_active across login & 60d backfill, then sends mi_connected=true, region, and has_workouts=true for past workouts', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const fiveDaysAgoSec = nowSec - 5 * 86_400;
    const tz = 'Asia/Taipei';
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();

    // Base mock transport whose ONLY workout happened 5 days ago (not today, outside quick 3d window!)
    const baseTransport = createMockMiTransport(nowSec);
    let releaseBackfill!: () => void;
    const backfillStarted = new Promise<void>((res) => {
      // resolved when backfill calls get_sport_records_by_time with a >7d start range
      releaseBackfill = res;
    });
    let allowBackfillResolve!: () => void;
    const backfillGate = new Promise<void>((res) => {
      allowBackfillResolve = res;
    });

    const transport: MiHttpTransport = {
      async request(req) {
        if (req.url.includes('get_sport_records_by_time')) {
          const params = new URLSearchParams(req.body ?? '');
          const ssecurity = bytesToBase64(utf8ToBytes('mobile-test-ssecurity-key-01'));
          const signedNonce = computeSignedNonce(ssecurity, params.get('_nonce')!);
          const payload = JSON.parse(
            bytesToUtf8(rc4Transform(signedNonce, base64ToBytes(params.get('data')!))),
          ) as { start_time?: number; end_time?: number };
          const spanDays = ((payload.end_time ?? 0) - (payload.start_time ?? 0)) / 86_400;
          if (spanDays > 10) {
            releaseBackfill();
            await backfillGate;
            const respPlain = JSON.stringify({
              code: 0,
              result: {
                sport_records: [
                  {
                    key: 'outdoor_running',
                    category: 'outdoor_running',
                    time: fiveDaysAgoSec,
                    value: JSON.stringify({
                      start_time: fiveDaysAgoSec,
                      end_time: fiveDaysAgoSec + 1800,
                      duration: 1800,
                      distance: 4500,
                      calories: 320,
                      avg_hrm: 148,
                      max_hrm: 168,
                    }),
                  },
                ],
                has_more: false,
              },
            });
            return {
              status: 200,
              ok: true,
              headers: {},
              setCookies: [],
              text: bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain))),
            };
          }
          // Quick 3-day sync sees 0 workouts today/past 3d
          const respPlain = JSON.stringify({ code: 0, result: { sport_records: [], has_more: false } });
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain))),
          };
        }
        return baseTransport.request(req);
      },
    };

    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport,
      getTimeZone: () => tz,
      platform: 'android',
    });

    const storageMap = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, v),
        removeItem: (k: string) => storageMap.delete(k),
      },
    });
    registerLocalApiAdapter(adapter);

    try {
      const api = {
        getMiStatus: () => adapter.request('/api/mi/status') as Promise<never>,
        getToday: () => adapter.request('/api/dashboard/today') as Promise<never>,
        getTrends: (d = 60) => adapter.request(`/api/dashboard/trends?days=${d}`) as Promise<never>,
      };

      const umamiPayloads: Array<Record<string, unknown>> = [];
      const fetchImpl: typeof fetch = async (input, init) => {
        if (String(input) === UMAMI_ENDPOINT) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { payload: Record<string, unknown> };
          umamiPayloads.push(body.payload);
        }
        return new Response(JSON.stringify({ cache: 'mob_cache_1' }), { status: 200 });
      };

      const fireHeartbeat = () =>
        trackHeartbeat({
          lang: 'zh-TW',
          theme: 'dark',
          force: true,
          versionOverride: '0.1.7',
          fetchImpl,
          getSnapshot: () => collectAnalyticsSnapshot(api),
        });

      // Step 1: Launch before Xiaomi login -> only `install` sends; `daily_active` waits!
      expect(await fireHeartbeat()).toEqual(['install']);
      expect(umamiPayloads.map((p) => p.name ?? 'pageview')).toEqual(['pageview', 'install']);

      // Step 2: Sign in; `syncInitial()` runs quick (0 workouts) then blocks in 60d backfill
      await adapter.request('/api/mi/login/password', {
        method: 'POST',
        body: JSON.stringify({ email: 'runner@example.com', password: 'secret' }),
      });
      await backfillStarted;
      expect((await api.getMiStatus() as { syncing: boolean }).syncing).toBe(true);
      expect(await fireHeartbeat()).toEqual([]);

      // Step 3: Release 60d backfill -> Wait for initial sync completion
      allowBackfillResolve();
      while (syncManager.isInitialSyncing()) {
        await new Promise((r) => setTimeout(r, 5));
      }

      // Today has 0 workouts, yet 5-day-old workout synced via 60d backfill populates recentWorkouts7d=1!
      const todayAfter = (await api.getToday()) as DailyOverview & {
        hasRecentWorkouts?: boolean;
        recentWorkouts7d?: number;
        hasRecentHrv?: boolean;
      };
      expect(todayAfter.workouts).toEqual([]);
      expect(todayAfter.hasRecentWorkouts).toBe(true);
      expect(todayAfter.recentWorkouts7d).toBe(1);
      expect(todayAfter.hasRecentHrv).toBe(true);

      umamiPayloads.length = 0;
      expect(await fireHeartbeat()).toEqual(['daily_active', 'monthly_active']);
      const daily = umamiPayloads.find((p) => p.name === 'daily_active');
      expect(daily?.data).toMatchObject({
        mode: 'mobile',
        platform: 'android',
        mi_region: 'sg',
        device_model: 'Xiaomi Smart Band 11 NFC',
        workouts_7d: 1,
        has_hrv: true,
        lang: 'zh-TW',
      });
      expect((daily?.data as Record<string, unknown>).mi_connected).toBeUndefined();
      expect((daily?.data as Record<string, unknown>).has_workouts).toBeUndefined();
    } finally {
      registerLocalApiAdapter(null);
      if (prevStorage === undefined) {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
      }
    }
  });

  it('resets incremental cursor on region switch, rejects empty captcha, and clears metrics when switching Mi accounts', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const transport = createMockMiTransport(nowSec);
    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport,
      getTimeZone: () => 'Asia/Taipei',
      platform: 'ios',
    });

    // Reject empty captcha when challengeId is present
    await expect(
      adapter.request('/api/mi/login/password', {
        method: 'POST',
        body: JSON.stringify({ challengeId: 'cap_1', captchaCode: '   ' }),
      }),
    ).rejects.toThrow(/Captcha code is required/i);

    // Seed account A and complete sync
    await store.setLastMiUserId('user_A');
    await store.upsertBatch(
      {
        heartRate: [{ timestamp: nowSec - 60, bpm: 72 }],
        restingHr: [],
        sleep: [],
        spo2: [],
        steps: [{ timestamp: Math.floor(nowSec / 3600) * 3600, steps: 4500 }],
        calories: [],
        workouts: [],
      },
      'Asia/Taipei',
    );
    await credentials.saveCredentials({
      userId: 'user_A',
      ssecurity: 'ssec',
      serviceToken: 'svc',
      passToken: 'pt',
      deviceId: 'dev_a',
      region: 'sg',
    });
    await store.saveSyncStatus({
      lastSyncAt: nowSec - 60,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      lastCounts: null,
    });

    // Historical day route includes miConnected & syncStatus
    const todayIso = formatDateInTz(nowSec, 'Asia/Taipei');
    const histDay = await adapter.request<DailyOverview & { miConnected?: boolean }>(
      `/api/dashboard/day/${todayIso}`,
    );
    expect(histDay.miConnected).toBe(true);
    expect(histDay.steps).toBe(4500);

    // Region switch resets incremental cursor (lastSyncAt -> null) so next sync pulls full 7d
    await adapter.request('/api/mi/region', {
      method: 'PUT',
      body: JSON.stringify({ region: 'de' }),
    });
    expect((await store.getSyncStatus()).lastSyncAt).toBeNull();

    // Signing in as a different Mi user (880011 != user_A) clears user_A's metrics first
    await adapter.request('/api/mi/login/password', {
      method: 'POST',
      body: JSON.stringify({ email: 'other@example.com', password: 'secret' }),
    });
    while (syncManager.isInitialSyncing()) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(await store.getLastMiUserId()).toBe('880011');
    const afterSwitch = await adapter.request<DailyOverview>('/api/dashboard/today');
    expect(afterSwitch.steps).not.toBe(4500);
  });

  it('never deadlocks dbWriteChain on cancellation, restores syncStatus on mid-upsert cancel, and clears v0.1.7 upgraded data on account switch', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const baseTransport = createMockMiTransport(nowSec);

    // 1. Simulate mid-upsert cancellation: ensure dbWriteChain does not deadlock & status resets cleanly
    let startedUpsert!: () => void;
    const upsertStarted = new Promise<void>((r) => {
      startedUpsert = r;
    });
    let releaseUpsert!: () => void;
    const upsertGate = new Promise<void>((r) => {
      releaseUpsert = r;
    });

    const origUpsert = store.upsertBatch.bind(store);
    let interceptOnce = true;
    store.upsertBatch = async (batch, tz, shouldCancel) => {
      if (interceptOnce) {
        interceptOnce = false;
        startedUpsert();
        await upsertGate;
      }
      return origUpsert(batch, tz, shouldCancel);
    };

    // Seed v0.1.7 upgraded credentials WITHOUT `last_mi_user_id` persisted in kv_store
    await credentials.saveCredentials({
      userId: 'legacy_user_A',
      ssecurity: bytesToBase64(utf8ToBytes('mobile-test-ssecurity-key-01')),
      serviceToken: 'svc_a',
      passToken: 'pt_a',
      deviceId: 'dev_a',
      region: 'sg',
    });
    await origUpsert(
      {
        heartRate: [{ timestamp: nowSec - 60, bpm: 75 }],
        restingHr: [],
        sleep: [],
        spo2: [],
        steps: [{ timestamp: Math.floor(nowSec / 3600) * 3600, steps: 6200 }],
        calories: [],
        workouts: [],
      },
      'Asia/Taipei',
    );

    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport: baseTransport,
      getTimeZone: () => 'Asia/Taipei',
      platform: 'android',
    });

    // Trigger sync that pauses inside enqueueDbOp(upsertBatch), then cancel mid-write
    const syncPromise = syncManager.syncNow(7, 'manual', { incremental: false });
    await upsertStarted;
    syncManager.cancelPending();
    releaseUpsert();
    await syncPromise;

    // Status must NOT be stuck on 'syncing', and subsequent enqueueDbOp (resetSyncCursor) must not deadlock!
    const statusAfterCancel = await store.getSyncStatus();
    expect(statusAfterCancel.lastSyncStatus).not.toBe('syncing');
    await expect(
      Promise.race([
        syncManager.resetSyncCursor().then(() => 'ok'),
        new Promise<string>((_, reject) => setTimeout(() => reject(new Error('deadlock')), 500)),
      ]),
    ).resolves.toBe('ok');

    // 2. Logout after v0.1.7 upgrade records legacy_user_A into last_mi_user_id,
    // so logging in as a different user (880011) wipes legacy_user_A's 6200 steps!
    await store.setLastMiUserId(null);
    await adapter.request('/api/mi/logout', { method: 'POST' });
    expect(await store.getLastMiUserId()).toBe('legacy_user_A');

    await adapter.request('/api/mi/login/password', {
      method: 'POST',
      body: JSON.stringify({ email: 'newuser@example.com', password: 'secret' }),
    });
    while (syncManager.isInitialSyncing()) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(await store.getLastMiUserId()).toBe('880011');
    const todayAfterNewLogin = await adapter.request<DailyOverview>('/api/dashboard/today');
    expect(todayAfterNewLogin.steps).not.toBe(6200);
  });

  it('applies failure backoff on partial stream failures so auto-sync does not storm every 60s', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const baseTransport = createMockMiTransport(nowSec);
    // Simulate a non-critical stream (`get_sport_records_by_time`) failing persistently
    const partialFailTransport: MiHttpTransport = {
      async request(req) {
        if (req.url.includes('get_sport_records_by_time')) {
          return { status: 500, ok: false, headers: {}, setCookies: [], text: 'upstream 500' };
        }
        return baseTransport.request(req);
      },
    };
    await credentials.saveCredentials({
      userId: '880011',
      ssecurity: bytesToBase64(utf8ToBytes('mobile-test-ssecurity-key-01')),
      serviceToken: 'mobile_svc_tok',
      passToken: 'mobile_pass_tok',
      deviceId: 'dev_1',
      region: 'sg',
    });

    const { syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport: partialFailTransport,
      getTimeZone: () => 'Asia/Taipei',
      platform: 'android',
    });

    await syncManager.syncNow(7, 'auto', { incremental: false });
    const status = await store.getSyncStatus();
    expect(status.lastSyncStatus).toBe('ok');
    expect(status.lastSyncAt).toBeNull();
    expect(status.consecutiveFailures).toBe(1);

    // 60 seconds later: must NOT be due (backed off 5 minutes!)
    expect(await syncManager.isSyncDue(nowSec + 60)).toBe(false);
    // 5 minutes + 5 seconds later: eligible to retry
    expect(await syncManager.isSyncDue(nowSec + 5 * 60 + 5)).toBe(true);
  });

  it('caches dashboard reads by dataVersion and invalidates immediately on settings update', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const transport = createMockMiTransport(nowSec);
    const hrSpy = vi.spyOn(store, 'getHeartRateByDateRange');

    const { adapter } = createMobileBackendAdapter({
      store,
      credentials,
      transport,
      getTimeZone: () => 'Asia/Taipei',
      platform: 'ios',
    });

    // First read queries SQLite
    const first = await adapter.request<DailyOverview>('/api/dashboard/today');
    const callsAfterFirst = hrSpy.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Second read hits LRU cache with zero additional SQLite queries
    const second = await adapter.request<DailyOverview>('/api/dashboard/today');
    expect(hrSpy.mock.calls.length).toBe(callsAfterFirst);
    expect(second.date).toBe(first.date);

    // Updating body weight invalidates cache and recalculates real BMR
    await adapter.request('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ heightCm: 180, weightKg: 80 }),
    });
    const afterSettings = await adapter.request<DailyOverview>('/api/dashboard/today');
    expect(hrSpy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    expect(afterSettings.bmrCalories).toBeGreaterThan(1600);

    // Advancing wall clock into the next hour busts the hourBucket cache key (M-MOB-4)
    const callsBeforeNextHour = hrSpy.mock.calls.length;
    vi.setSystemTime(Date.now() + 3600 * 1000);
    await adapter.request<DailyOverview>('/api/dashboard/today');
    expect(hrSpy.mock.calls.length).toBeGreaterThan(callsBeforeNextHour);

    // Out-of-range days query clamps to [7, 90] matching server parity
    const clampedLow = await adapter.request<TrendsResponse>('/api/dashboard/trends?days=2');
    expect(clampedLow.days).toBe(7);
    const clampedHigh = await adapter.request<TrendsResponse>('/api/dashboard/trends?days=365');
    expect(clampedHigh.days).toBe(90);
  });

  it('saves new credentials before clearing local data on account switch and preserves consecutiveFailures/authExpired while syncing', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const transport = createMockMiTransport(nowSec);

    // Seed account A with local steps
    await store.setLastMiUserId('user_A');
    await store.upsertBatch(
      {
        heartRate: [{ timestamp: nowSec - 60, bpm: 68 }],
        restingHr: [],
        sleep: [],
        spo2: [],
        steps: [{ timestamp: Math.floor(nowSec / 3600) * 3600, steps: 5123 }],
        calories: [],
        workouts: [],
      },
      'Asia/Taipei',
    );
    await credentials.saveCredentials({
      userId: 'user_A',
      ssecurity: bytesToBase64(utf8ToBytes('mobile-test-ssecurity-key-01')),
      serviceToken: 'svc_a',
      passToken: 'pt_a',
      deviceId: 'dev_a',
      region: 'sg',
    });

    // Fail saveCredentials once during account switch to 880011 -> user_A data must NOT be wiped! (M-MOB-3)
    const origSave = credentials.saveCredentials.bind(credentials);
    const saveSpy = vi
      .spyOn(credentials, 'saveCredentials')
      .mockRejectedValueOnce(new Error('Keystore locked'));

    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport,
      getTimeZone: () => 'Asia/Taipei',
      platform: 'android',
    });

    await expect(
      adapter.request('/api/mi/login/password', {
        method: 'POST',
        body: JSON.stringify({ email: 'other@example.com', password: 'secret' }),
      }),
    ).rejects.toThrow(/Keystore locked/);

    const preserved = await adapter.request<DailyOverview>('/api/dashboard/today');
    expect(preserved.steps).toBe(5123);
    saveSpy.mockImplementation(origSave);

    // While executeSync is in flight, the persisted 'syncing' status must preserve prior consecutiveFailures & authExpired (M-MOB-2)
    await store.saveSyncStatus({
      lastSyncAt: nowSec - 3600,
      lastSyncStatus: 'error',
      lastSyncError: 'token expired',
      lastCounts: null,
      consecutiveFailures: 3,
      authExpired: true,
    });
    const savedStatuses: Array<{
      lastSyncStatus: string;
      consecutiveFailures?: number;
      authExpired?: boolean;
    }> = [];
    const origSaveStatus = store.saveSyncStatus.bind(store);
    vi.spyOn(store, 'saveSyncStatus').mockImplementation(async (st) => {
      savedStatuses.push({
        lastSyncStatus: st.lastSyncStatus,
        consecutiveFailures: st.consecutiveFailures,
        authExpired: st.authExpired,
      });
      return origSaveStatus(st);
    });

    await syncManager.syncNow(3, 'manual', { incremental: false });
    const syncingWrite = savedStatuses.find((s) => s.lastSyncStatus === 'syncing');
    expect(syncingWrite).toBeDefined();
    expect(syncingWrite?.consecutiveFailures).toBe(3);
    expect(syncingWrite?.authExpired).toBe(true);

    // Wave 2.5 (NEW-MOB-1): If account A logged out (existingCreds === null) and clearLocalData fails
    // while signing into account B, account B's newly saved credentials MUST be cleared on rollback.
    await adapter.request('/api/mi/logout', { method: 'POST' });
    await store.setLastMiUserId('user_A');
    expect(await credentials.loadCredentials()).toBeNull();
    const clearSpy = vi
      .spyOn(syncManager, 'clearLocalData')
      .mockRejectedValueOnce(new Error('SQLite disk I/O error'));
    await expect(
      adapter.request('/api/mi/login/password', {
        method: 'POST',
        body: JSON.stringify({ email: 'other@example.com', password: 'secret' }),
      }),
    ).rejects.toThrow(/SQLite disk I\/O error/);
    expect(await credentials.loadCredentials()).toBeNull();
    clearSpy.mockRestore();
  });
});
