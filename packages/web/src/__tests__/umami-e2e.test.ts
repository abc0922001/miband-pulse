import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  trackHeartbeat,
  trackMiLoginResult,
  trackMiRegionChanged,
  trackSyncFailure,
} from '../lib/analytics';
import { registerLocalApiAdapter, type LocalApiAdapter } from '../lib/localAdapter';

const BASE_URL = (process.env.UMAMI_E2E_BASE_URL || '').replace(/\/+$/, '');
const ADMIN_USER = process.env.UMAMI_E2E_USERNAME || 'admin';
const ADMIN_PASS = process.env.UMAMI_E2E_PASSWORD || 'umami';
const TEST_HOSTNAME = 'chiehmin.github.io';
const MOBILE_WEBVIEW_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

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

function readStatNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && 'value' in value) {
    const v = (value as { value: unknown }).value;
    if (typeof v === 'number') return v;
  }
  return 0;
}

async function umamiApi<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Umami API ${init?.method ?? 'GET'} ${path} failed (${res.status}): ${text}`);
  }
  return JSON.parse(text) as T;
}

describe.skipIf(!BASE_URL)('Umami Real Server E2E (Docker PostgreSQL + official Umami)', () => {
  const origLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    const storage = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
    registerLocalApiAdapter({
      mode: 'mobile',
      platform: 'android',
    } as LocalApiAdapter);
  });

  afterEach(() => {
    registerLocalApiAdapter(null);
    Object.defineProperty(globalThis, 'localStorage', {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it(
    'delivers real heartbeats & ad-hoc events to Umami /api/send and persists queryable event properties',
    async () => {
      // 1. Authenticate against the ephemeral Umami instance
      const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
      });
      expect(loginRes.status, await loginRes.clone().text()).toBe(200);
      const { token } = (await loginRes.json()) as { token: string };
      expect(token).toBeTruthy();

      // 2. Provision a clean website matching MiBand Pulse's hostname
      const website = await umamiApi<{ id: string }>('/api/websites', token, {
        method: 'POST',
        body: JSON.stringify({ name: 'MiBand Pulse CI E2E', domain: TEST_HOSTNAME }),
      });
      expect(website.id).toMatch(/^[0-9a-f-]{36}$/i);

      // 3. Verify CORS preflight on /api/send for Android, iOS, and Server origins
      const endpoint = `${BASE_URL}/api/send`;
      for (const origin of ['https://localhost', 'capacitor://localhost', 'http://localhost:3000']) {
        const preflight = await fetch(endpoint, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers':
              'content-type,x-umami-website-id,x-umami-hostname,x-umami-cache',
          },
        });
        expect(preflight.status).toBeGreaterThanOrEqual(200);
        expect(preflight.status).toBeLessThan(300);
      }

      // 4. Wrap fetch with a realistic Android WebView UA so Umami's real isbot check accepts events,
      //    and assert every /api/send call returns HTTP 200 without bot/disabled rejection.
      const collectorBodies: Array<Record<string, unknown>> = [];
      const webViewFetch: typeof fetch = async (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set('User-Agent', MOBILE_WEBVIEW_UA);
        headers.set('Origin', 'https://localhost');
        const res = await fetch(input, { ...init, headers });
        const cloned = res.clone();
        const text = await cloned.text();
        expect(res.status, `Umami /api/send failed: ${text}`).toBe(200);
        const parsed = JSON.parse(text) as Record<string, unknown>;
        expect(parsed.beep, `Umami rejected UA as bot: ${text}`).toBeUndefined();
        expect(parsed.disabled, `Umami collector disabled: ${text}`).not.toBe(true);
        expect(typeof parsed.cache, `Umami response missing cache token: ${text}`).toBe('string');
        collectorBodies.push(parsed);
        return res;
      };

      const targetOpts = {
        force: true,
        fetchImpl: webViewFetch,
        versionOverride: '0.2.1',
        endpointOverride: endpoint,
        websiteIdOverride: website.id,
        hostnameOverride: TEST_HOSTNAME,
      };
      const startAt = Date.now() - 60_000;

      // 5a. Pre-onboarding boot: only `install` must fire (daily/monthly held back)
      const onboardingSent = await trackHeartbeat({
        ...targetOpts,
        lang: 'zh-TW',
        theme: 'dark',
        getSnapshot: async () => ({
          miConnected: false,
          miRegion: null,
          deviceModel: null,
          workouts7d: 0,
          hasHrv: false,
          syncing: false,
          readyForDaily: false,
        }),
      });
      expect(onboardingSent).toEqual(['install']);

      // 5b. Post-sync steady state: `daily_active` + `monthly_active` fire (install deduplicated)
      const activeSent = await trackHeartbeat({
        ...targetOpts,
        lang: 'zh-TW',
        theme: 'dark',
        getSnapshot: async () => ({
          miConnected: true,
          miRegion: 'sg',
          deviceModel: 'Redmi Watch 6 NFC',
          workouts7d: 3,
          hasHrv: true,
          syncing: false,
          readyForDaily: true,
        }),
      });
      expect(activeSent).toEqual(['daily_active', 'monthly_active']);

      // 5c. Ad-hoc events
      expect(
        await trackMiLoginResult(
          { status: 'success', step: 'password', region: 'sg' },
          targetOpts,
        ),
      ).toBe(true);
      expect(await trackMiRegionChanged('cn', 'sg', targetOpts)).toBe(true);
      expect(
        await trackSyncFailure(
          {
            lastSyncAt: null,
            lastSyncStatus: 'error',
            lastSyncError: 'Request timed out',
            lastCounts: null,
          },
          'sg',
          targetOpts,
        ),
      ).toBe(true);
      expect(collectorBodies.length).toBeGreaterThanOrEqual(8);

      const endAt = Date.now() + 60_000;
      const range = `startAt=${startAt}&endAt=${endAt}`;

      // 6. Query Umami's own PostgreSQL-backed REST API to verify real ingestion & indexing
      const stats = await umamiApi<Record<string, unknown>>(
        `/api/websites/${website.id}/stats?${range}`,
        token,
      );
      expect(readStatNumber(stats.pageviews)).toBeGreaterThanOrEqual(2);
      expect(readStatNumber(stats.visitors)).toBeGreaterThanOrEqual(1);

      const eventsResp = await umamiApi<
        | Array<{ eventName?: string; name?: string }>
        | { data?: Array<{ eventName?: string; name?: string }> }
      >(`/api/websites/${website.id}/events?${range}&pageSize=50`, token);
      const eventRows = Array.isArray(eventsResp) ? eventsResp : (eventsResp.data ?? []);
      const recordedNames = new Set(
        eventRows.map((r) => r.eventName ?? r.name ?? '').filter(Boolean),
      );
      for (const expected of [
        'install',
        'daily_active',
        'monthly_active',
        'mi_login_result',
        'mi_region_changed',
        'sync_error',
      ]) {
        expect(
          recordedNames.has(expected),
          `Expected Umami DB to record event '${expected}', found: ${[...recordedNames].join(', ')}`,
        ).toBe(true);
      }

      // 7. Verify event-data properties & values (including device_model!) are indexed cleanly
      const fields = await umamiApi<Array<{ propertyName?: string; dataKey?: string; total?: number }>>(
        `/api/websites/${website.id}/event-data/fields?${range}`,
        token,
      );
      const fieldNames = new Set(
        fields.map((f) => f.propertyName ?? f.dataKey ?? '').filter(Boolean),
      );
      for (const prop of [
        'device_model',
        'mi_region',
        'workouts_7d',
        'has_hrv',
        'platform',
        'version',
        'install_age',
      ]) {
        expect(
          fieldNames.has(prop),
          `Expected Umami event-data property '${prop}', found: ${[...fieldNames].join(', ')}`,
        ).toBe(true);
      }

      const deviceValues = await umamiApi<Array<{ value?: string; total?: number }>>(
        `/api/websites/${website.id}/event-data/values?${range}&event=daily_active&propertyName=device_model`,
        token,
      );
      expect(
        deviceValues.some((v) => v.value === 'Redmi Watch 6 NFC' && Number(v.total ?? 0) >= 1),
        `Expected device_model='Redmi Watch 6 NFC' in Umami values: ${JSON.stringify(deviceValues)}`,
      ).toBe(true);

      const regionValues = await umamiApi<Array<{ value?: string; total?: number }>>(
        `/api/websites/${website.id}/event-data/values?${range}&event=daily_active&propertyName=mi_region`,
        token,
      );
      expect(
        regionValues.some((v) => v.value === 'sg' && Number(v.total ?? 0) >= 1),
        `Expected mi_region='sg' in Umami values: ${JSON.stringify(regionValues)}`,
      ).toBe(true);
    },
    30_000,
  );
});
