import { compareSemver, isNightlyVersion } from '../appUpdate';
import { IS_DEMO_MODE } from '../demoMode';
import { getLocalApiAdapter } from '../localAdapter';

export const OPT_OUT_KEY = 'miband_pulse_analytics_opt_out_v1';
/** Written by pre-UUID builds; its presence means this device is an upgrade, not a new install. */
export const LEGACY_LAST_PING_KEY = 'miband_pulse_analytics_last_ping_v1';
export const INSTALL_ID_KEY = 'miband_pulse_install_id_v1';
export const FIRST_SEEN_KEY = 'miband_pulse_install_first_seen_v1';
export const INSTALL_SENT_KEY = 'miband_pulse_analytics_install_v1';
export const LAST_DAILY_KEY = 'miband_pulse_analytics_daily_v1';
export const LAST_MONTHLY_KEY = 'miband_pulse_analytics_monthly_v1';
export const LAST_VERSION_KEY = 'miband_pulse_analytics_version_v1';
export const SERVER_INSTANCE_KEY = 'miband_pulse_analytics_instance_v1';
export const SERVER_CLAIMED_DAY_KEY = 'miband_pulse_analytics_server_day_v1';
export const SERVER_CLAIMED_MONTH_KEY = 'miband_pulse_analytics_server_month_v1';
export const SERVER_VERSION_KEY = 'miband_pulse_analytics_server_version_v1';
export const SYNC_ERROR_KEY = 'miband_pulse_analytics_sync_error_v1';

export function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
}

export function removeStorage(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Normalizes an app version for Umami reporting by stripping leading `v` and `+build` metadata
 * (e.g. `0.2.2-nightly+91.ce72315` -> `0.2.2-nightly`, `0.2.2` -> `0.2.2`) so all Nightly builds
 * on the same base version aggregate cleanly under one row while Settings still shows the full SHA.
 */
export function normalizeAnalyticsVersion(raw: string): string {
  const cleaned = raw.trim().replace(/^[vV]/, '').split('+')[0].trim();
  return cleaned || '0.0.0';
}

/**
 * Returns true only when transitioning from an untracked legacy version (`null`) or to a
 * strictly newer version (treating `X.Y.Z-nightly` as ahead of stable `X.Y.Z`, and newer
 * stable `X.Y.Z+1` as ahead of `X.Y.Z-nightly`). Prevents downgrades or stale multi-tab
 * clients from firing bogus `app_updated` events or rewinding server `telemetry_version`.
 */
export function isAnalyticsVersionUpgrade(
  prevVersion: string | null,
  currentVersion: string,
): boolean {
  if (prevVersion === null) return true;
  const prev = normalizeAnalyticsVersion(prevVersion);
  const cur = normalizeAnalyticsVersion(currentVersion);
  if (prev === cur) return false;
  const prevBase = prev.split('-')[0];
  const curBase = cur.split('-')[0];
  const baseCmp = compareSemver(curBase, prevBase);
  if (baseCmp > 0) return true;
  if (baseCmp < 0) return false;
  // Same base X.Y.Z: stable -> nightly is forward, nightly -> stable is a downgrade
  const prevNightly = isNightlyVersion(prev);
  const curNightly = isNightlyVersion(cur);
  if (curNightly && !prevNightly) return true;
  if (!curNightly && prevNightly) return false;
  return compareSemver(cur, prev) > 0;
}

export function isAnalyticsBuildEnabled(): boolean {
  return !(
    typeof import.meta !== 'undefined' &&
    import.meta.env?.VITE_DISABLE_ANALYTICS === 'true'
  );
}

export function isAnalyticsEnabled(): boolean {
  if (!isAnalyticsBuildEnabled()) return false;
  return readStorage(OPT_OUT_KEY) !== '1';
}

export function setAnalyticsEnabled(enabled: boolean): void {
  if (enabled) {
    removeStorage(OPT_OUT_KEY);
  } else {
    writeStorage(OPT_OUT_KEY, '1');
  }
}

function isProdBuild(): boolean {
  return typeof import.meta !== 'undefined' && Boolean(import.meta.env?.PROD);
}

/** Demo builds never report; dev builds only report when explicitly forced (tests). */
export function canSendAnalytics(force?: boolean): boolean {
  if (IS_DEMO_MODE) return false;
  if (!isAnalyticsEnabled()) return false;
  return Boolean(force) || isProdBuild();
}

export interface AnalyticsContext {
  mode: 'demo' | 'mobile' | 'server';
  platform: 'android' | 'ios' | 'web';
  url: string;
}

export function resolveAnalyticsContext(): AnalyticsContext {
  if (IS_DEMO_MODE) {
    return { mode: 'demo', platform: 'web', url: '/miband-pulse/demo/' };
  }
  const adapter = getLocalApiAdapter();
  if (adapter) {
    const platform = adapter.platform;
    const url =
      platform === 'android'
        ? '/app/android'
        : platform === 'ios'
          ? '/app/ios'
          : '/app/mobile-web';
    return { mode: 'mobile', platform, url };
  }
  return { mode: 'server', platform: 'web', url: '/app/server' };
}

export type InstallAgeBucket = '0d' | '1-7d' | '8-30d' | '31d+';

export function installAgeBucket(firstSeenMs: number, nowMs: number): InstallAgeBucket {
  const days = Math.floor(Math.max(0, nowMs - firstSeenMs) / 86_400_000);
  if (days < 1) return '0d';
  if (days <= 7) return '1-7d';
  if (days <= 30) return '8-30d';
  return '31d+';
}

/** Device-local calendar keys used to throttle heartbeats (YYYY-MM-DD / YYYY-MM). */
export function localPeriodKeys(nowMs: number): { day: string; month: string } {
  const d = new Date(nowMs);
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return { day: `${month}-${String(d.getDate()).padStart(2, '0')}`, month };
}

function randomUuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Random per-install UUID kept only in this app's local storage. It is never derived
 * from the Mi account, device hardware, or health data, and is reset by reinstalling
 * the app or clearing its data.
 */
export function getLocalInstallIdentity(nowMs = Date.now()): { id: string; firstSeenMs: number } {
  let id = readStorage(INSTALL_ID_KEY);
  let firstSeenMs = Number(readStorage(FIRST_SEEN_KEY) ?? 0);
  if (!id) {
    id = randomUuid();
    writeStorage(INSTALL_ID_KEY, id);
    // Devices upgrading from pre-UUID builds already counted as users: skip `install`.
    if (readStorage(LEGACY_LAST_PING_KEY) !== null && readStorage(INSTALL_SENT_KEY) === null) {
      writeStorage(INSTALL_SENT_KEY, 'upgraded');
    }
  }
  if (!Number.isFinite(firstSeenMs) || firstSeenMs <= 0) {
    firstSeenMs = nowMs;
    writeStorage(FIRST_SEEN_KEY, String(firstSeenMs));
  }
  return { id, firstSeenMs };
}

/** ID attached to ad-hoc events: the self-hosted instance ID when known, else this install's ID. */
export function currentDistinctId(mode: 'demo' | 'mobile' | 'server'): string {
  if (mode === 'server') {
    const instance = readStorage(SERVER_INSTANCE_KEY);
    if (instance) return instance;
  }
  return getLocalInstallIdentity().id;
}
