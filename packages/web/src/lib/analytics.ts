import { compareSemver, getCurrentAppVersion, isNightlyVersion } from './appUpdate';
import { IS_DEMO_MODE } from './demoMode';
import { Lang } from './i18n';
import { getLocalApiAdapter } from './localAdapter';
import type { Theme } from './theme';
import type { DailyOverview, MiStatusResponse, SyncStatusInfo, TrendsResponse } from './types';

function readEnvString(key: string): string | undefined {
  if (typeof import.meta === 'undefined') return undefined;
  const val = (import.meta.env as Record<string, unknown> | undefined)?.[key];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

export const UMAMI_ENDPOINT =
  readEnvString('VITE_UMAMI_ENDPOINT') ?? 'https://gateway.umami.is/api/send';
export const UMAMI_FALLBACK_ENDPOINT =
  readEnvString('VITE_UMAMI_FALLBACK_ENDPOINT') ??
  'https://mp-edge.chiehmin18.workers.dev/np/api/send';
export const UMAMI_WEBSITE_ID =
  readEnvString('VITE_UMAMI_WEBSITE_ID') ?? 'ce747077-7657-4d7a-bb01-34db0f8cce28';
export const UMAMI_HOSTNAME = readEnvString('VITE_UMAMI_HOSTNAME') ?? 'chiehmin.github.io';

const PRIMARY_REQUEST_TIMEOUT_MS = 3500;
const FALLBACK_REQUEST_TIMEOUT_MS = 5000;
const SERVER_CLAIM_TIMEOUT_MS = 5000;
const SESSION_FALLBACK_TTL_MS = 20 * 60 * 1000;

let sessionPreferFallbackUntilMs = 0;

/** Test helper to clear the in-memory session fallback TTL between isolated unit tests. */
export function resetAnalyticsFallbackCacheForTests(): void {
  sessionPreferFallbackUntilMs = 0;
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

const OPT_OUT_KEY = 'miband_pulse_analytics_opt_out_v1';
/** Written by pre-UUID builds; its presence means this device is an upgrade, not a new install. */
const LEGACY_LAST_PING_KEY = 'miband_pulse_analytics_last_ping_v1';
const INSTALL_ID_KEY = 'miband_pulse_install_id_v1';
const FIRST_SEEN_KEY = 'miband_pulse_install_first_seen_v1';
const INSTALL_SENT_KEY = 'miband_pulse_analytics_install_v1';
const LAST_DAILY_KEY = 'miband_pulse_analytics_daily_v1';
const LAST_MONTHLY_KEY = 'miband_pulse_analytics_monthly_v1';
const LAST_VERSION_KEY = 'miband_pulse_analytics_version_v1';
const SERVER_INSTANCE_KEY = 'miband_pulse_analytics_instance_v1';
const SERVER_CLAIMED_DAY_KEY = 'miband_pulse_analytics_server_day_v1';
const SERVER_CLAIMED_MONTH_KEY = 'miband_pulse_analytics_server_month_v1';
const SERVER_VERSION_KEY = 'miband_pulse_analytics_server_version_v1';
const SYNC_ERROR_KEY = 'miband_pulse_analytics_sync_error_v1';

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
}

function removeStorage(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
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
function canSend(force?: boolean): boolean {
  if (IS_DEMO_MODE) return false;
  if (!isAnalyticsEnabled()) return false;
  return Boolean(force) || isProdBuild();
}

export function resolveAnalyticsContext(): {
  mode: 'demo' | 'mobile' | 'server';
  platform: 'android' | 'ios' | 'web';
  url: string;
} {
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

// --- Anonymous install identity -------------------------------------------------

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
function currentDistinctId(mode: 'demo' | 'mobile' | 'server'): string {
  if (mode === 'server') {
    const instance = readStorage(SERVER_INSTANCE_KEY);
    if (instance) return instance;
  }
  return getLocalInstallIdentity().id;
}

// --- Error classification (never forwards raw messages, which may contain PII) ---

export type AnalyticsErrorCode =
  | 'network'
  | 'timeout'
  | 'rate_limited'
  | 'invalid_credentials'
  | 'otp_invalid'
  | 'captcha'
  | 'auth_expired'
  | 'region'
  | 'server_error'
  | 'other';

export function classifyErrorMessage(message: string | null | undefined): AnalyticsErrorCode {
  const m = (message ?? '').toLowerCase();
  if (!m) return 'other';
  if (/timed? ?out|timeout|etimedout|abort/.test(m)) return 'timeout';
  if (/failed to fetch|network|enotfound|econnre|econnrefused|offline|load failed|socket/.test(m)) {
    return 'network';
  }
  if (/429|too many|rate.?limit|frequent|频繁|頻繁/.test(m)) return 'rate_limited';
  if (/captcha|87001|图形验证|圖形驗證|图片验证|圖片驗證/.test(m)) return 'captcha';
  if (/otp|verification code|ticket|70014|code 2\b|验证码|驗證碼|短信|简讯|簡訊|校验失败|校驗失敗|验证失败|驗證失敗/.test(m)) {
    return 'otp_invalid';
  }
  if (/password|credential|70016|incorrect|wrong|invalid user|密码|密碼|用户名|帳號|账号/.test(m)) {
    return 'invalid_credentials';
  }
  if (/401|403|unauthori|expired|token|login again|re-?login|servicetoken|ssecurity|过期|過期|失效/.test(m)) {
    return 'auth_expired';
  }
  if (/region|host/.test(m)) return 'region';
  if (/\b5\d\d\b|internal server|bad gateway|unavailable/.test(m)) return 'server_error';
  return 'other';
}

// --- Transport -------------------------------------------------------------------

type UmamiData = Record<string, string | number | boolean>;

interface UmamiTargetConfig {
  endpoint?: string;
  fallbackEndpoint?: string | null;
  websiteId?: string;
  hostname?: string;
}

/**
 * Always invoke global `fetch` with `globalThis` binding so strict browser engines
 * (Chrome, Safari, WKWebView) never throw `TypeError: Illegal invocation`.
 */
function callFetch(fetchFn: typeof fetch, input: string, init: RequestInit): Promise<Response> {
  if (typeof globalThis.fetch === 'function' && fetchFn === globalThis.fetch) {
    return globalThis.fetch(input, init);
  }
  return fetchFn(input, init);
}

function basePayload(
  ctx: ReturnType<typeof resolveAnalyticsContext>,
  distinctId: string,
  target?: UmamiTargetConfig,
) {
  return {
    website: target?.websiteId ?? UMAMI_WEBSITE_ID,
    hostname: target?.hostname ?? UMAMI_HOSTNAME,
    url: ctx.url,
    title: `MiBand Pulse (${ctx.mode})`,
    language:
      typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en',
    screen:
      typeof window !== 'undefined' && window.screen
        ? `${window.screen.width}x${window.screen.height}`
        : '0x0',
    referrer: '',
    id: distinctId,
  };
}

class UmamiSender {
  private cacheToken: string | undefined;
  private preferFallback = false;
  private readonly useSessionFallback: boolean;
  private readonly endpoint: string;
  private readonly fallbackEndpoint: string | null;
  private readonly websiteId: string;
  private readonly hostname: string;

  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly base: ReturnType<typeof basePayload>,
    target?: UmamiTargetConfig,
  ) {
    this.endpoint = target?.endpoint ?? UMAMI_ENDPOINT;
    this.fallbackEndpoint =
      target?.fallbackEndpoint !== undefined
        ? target.fallbackEndpoint
        : target?.endpoint
          ? null
          : UMAMI_FALLBACK_ENDPOINT;
    this.useSessionFallback = !target?.endpoint && Boolean(this.fallbackEndpoint);
    if (this.useSessionFallback && Date.now() < sessionPreferFallbackUntilMs) {
      this.preferFallback = true;
    }
    this.websiteId = target?.websiteId ?? base.website;
    this.hostname = target?.hostname ?? base.hostname;
  }

  private async postAndParse(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; status: number }> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await callFetch(this.fetchFn, url, {
        method: 'POST',
        credentials: 'omit',
        headers,
        body,
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      try {
        const parsed = (await res.json()) as { cache?: string; disabled?: boolean };
        if (parsed?.disabled) return { ok: false, status: res.status };
        if (typeof parsed?.cache === 'string') this.cacheToken = parsed.cache;
      } catch {
        // ignore non-JSON body
      }
      return { ok: true, status: res.status };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  /**
   * Sends a pageview (no name) or a named event directly to Umami Cloud first
   * (zero proxy usage for normal networks), falling back to the edge proxy only on
   * network/DNS/timeout failure or upstream 5xx.
   */
  async send(name?: string, data?: UmamiData): Promise<boolean> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-umami-website-id': this.websiteId,
      'x-umami-hostname': this.hostname,
    };
    if (this.cacheToken) headers['x-umami-cache'] = this.cacheToken;
    const payload = name ? { ...this.base, name, data } : this.base;
    const body = JSON.stringify({ type: 'event', payload });

    const canFallback = Boolean(
      this.fallbackEndpoint && this.fallbackEndpoint !== this.endpoint,
    );

    if (this.preferFallback && canFallback && this.fallbackEndpoint) {
      try {
        const res = await this.postAndParse(
          this.fallbackEndpoint,
          headers,
          body,
          FALLBACK_REQUEST_TIMEOUT_MS,
        );
        if (res.ok) return true;
      } catch {
        // Fallback relay failed; clear sticky cache and try primary directly once.
      }
      this.preferFallback = false;
      if (this.useSessionFallback) {
        sessionPreferFallbackUntilMs = 0;
      }
      const retryPrimary = await this.postAndParse(
        this.endpoint,
        headers,
        body,
        PRIMARY_REQUEST_TIMEOUT_MS,
      );
      return retryPrimary.ok;
    }

    let primaryErr: unknown = null;
    try {
      const primary = await this.postAndParse(
        this.endpoint,
        headers,
        body,
        PRIMARY_REQUEST_TIMEOUT_MS,
      );
      if (primary.ok) {
        return true;
      }
      // Retry via edge proxy on upstream 5xx or synthetic 403/451 blocks from ad-blockers/VPNs;
      // do not retry other 4xx client rejections (e.g. 400 malformed payload).
      const shouldRetryOnFallback =
        primary.status >= 500 || primary.status === 403 || primary.status === 451;
      if (!shouldRetryOnFallback || !canFallback) {
        return false;
      }
    } catch (err) {
      primaryErr = err;
      if (!canFallback) {
        throw err;
      }
    }

    if (canFallback && this.fallbackEndpoint) {
      const fallback = await this.postAndParse(
        this.fallbackEndpoint,
        headers,
        body,
        FALLBACK_REQUEST_TIMEOUT_MS,
      );
      if (fallback.ok) {
        this.preferFallback = true;
        if (this.useSessionFallback) {
          sessionPreferFallbackUntilMs = Date.now() + SESSION_FALLBACK_TTL_MS;
        }
      }
      return fallback.ok;
    }

    if (primaryErr) throw primaryErr;
    return false;
  }
}

// --- Heartbeats ------------------------------------------------------------------

export interface HeartbeatSnapshot {
  miConnected: boolean;
  miRegion: string | null;
  /** Sanitized public Xiaomi wearable model slug (e.g. `miwear.watch.q66gln`), or null if unknown. */
  deviceModel?: string | null;
  /** Number of synced workouts in the rolling 7-day window. */
  workouts7d: number;
  /** True when recent sleep data includes overnight HRV. */
  hasHrv: boolean;
  /** True while initial/background sync is still in progress; defers daily_active until settled. */
  syncing?: boolean;
  /** Explicit readiness gate override (defaults to `miConnected && !syncing`). */
  readyForDaily?: boolean;
}

const PUBLIC_WEARABLE_MODEL_RE =
  /^[a-z][a-z0-9_-]{1,20}\.[a-z][a-z0-9_-]{1,20}\.[a-z0-9_-]{1,32}$/;
const KNOWN_WEARABLE_NAME_RE = /^(?:Xiaomi|Redmi|Mi|POCO) [A-Za-z0-9][A-Za-z0-9 .+-]{1,40}$/;

/**
 * Ensures only a verified Xiaomi/Redmi wearable marketing name (e.g. `Xiaomi Smart Band 11 NFC`)
 * or a clean public model slug (`miwear.watch.*`) — never SN, MAC, DID, phone mirror, or
 * free-form user alias — can ever be transmitted to Umami.
 */
export function sanitizeAnalyticsDeviceModel(raw: string | null | undefined): string {
  if (!raw) return 'unknown';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 48) return 'unknown';
  if (KNOWN_WEARABLE_NAME_RE.test(trimmed)) return trimmed;

  const cleaned = trimmed.toLowerCase();
  if (
    cleaned.startsWith('mihlth.xiaomi.fitness.') ||
    cleaned.startsWith('hlth.gen_') ||
    cleaned.endsWith('.phone') ||
    cleaned.endsWith('.app') ||
    cleaned.endsWith('.manually') ||
    !PUBLIC_WEARABLE_MODEL_RE.test(cleaned)
  ) {
    return 'unknown';
  }
  return cleaned;
}

function shiftIsoDateLocal(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function isDailySnapshotReady(snapshot: HeartbeatSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  if (typeof snapshot.readyForDaily === 'boolean') return snapshot.readyForDaily;
  return snapshot.miConnected && !snapshot.syncing;
}

export interface AnalyticsApiSource {
  getMiStatus(): Promise<MiStatusResponse>;
  getToday(): Promise<DailyOverview>;
  getTrends(days?: number): Promise<TrendsResponse>;
}

/**
 * Resolves the current app telemetry snapshot safely from status + dashboard/trends.
 * Holds back `readyForDaily` until Xiaomi setup + initial/active sync have settled so
 * `daily_active` never locks in empty onboarding values or misses synced workouts/HRV/device model.
 */
export async function collectAnalyticsSnapshot(
  api: AnalyticsApiSource,
  options: {
    isSyncingLocally?: boolean;
    cachedToday?: DailyOverview | null;
    cachedTrends?: TrendsResponse | null;
    allowBusyReturningFallback?: boolean;
  } = {},
): Promise<HeartbeatSnapshot> {
  const status = await api.getMiStatus();
  if (!status.connected) {
    return {
      miConnected: false,
      miRegion: null,
      deviceModel: null,
      workouts7d: 0,
      hasHrv: false,
      syncing: false,
      readyForDaily: false,
    };
  }

  const activeSync =
    Boolean(status.syncing) ||
    status.syncStatus?.lastSyncStatus === 'syncing' ||
    Boolean(options.isSyncingLocally);
  const hasCompletedInitialSync =
    status.syncStatus?.lastSyncAt != null || status.syncStatus?.lastSyncStatus === 'error';
  const statusDeviceModel = status.deviceModelName ?? status.syncStatus?.deviceModel ?? null;

  if (!hasCompletedInitialSync || (activeSync && !options.allowBusyReturningFallback)) {
    return {
      miConnected: true,
      miRegion: status.region,
      deviceModel: statusDeviceModel,
      workouts7d: 0,
      hasHrv: false,
      syncing: activeSync || !hasCompletedInitialSync,
      readyForDaily: false,
    };
  }

  const cachedToday = options.cachedToday;
  const canReuseCachedToday =
    cachedToday != null &&
    cachedToday.miConnected === true &&
    !cachedToday.syncing &&
    cachedToday.syncStatus?.lastSyncAt === status.syncStatus?.lastSyncAt;
  const today = canReuseCachedToday ? cachedToday : await api.getToday();
  if (today.syncing && !options.allowBusyReturningFallback) {
    return {
      miConnected: true,
      miRegion: status.region,
      deviceModel: statusDeviceModel ?? today.syncStatus?.deviceModel ?? null,
      workouts7d: typeof today.recentWorkouts7d === 'number' ? today.recentWorkouts7d : 0,
      hasHrv: Boolean(today.hasRecentHrv || today.hrvMs != null),
      syncing: true,
      readyForDaily: false,
    };
  }

  let fallbackTrends: TrendsResponse | null = options.cachedTrends ?? null;
  if (
    (today.recentWorkouts7d === undefined || today.hasRecentHrv === undefined) &&
    !fallbackTrends
  ) {
    // Fallback for older servers that don't expose `recentWorkouts7d` / `hasRecentHrv` yet.
    fallbackTrends = await api.getTrends(14).catch(() => null);
  }

  let workouts7d: number;
  if (typeof today.recentWorkouts7d === 'number') {
    workouts7d = Math.max(0, Math.round(today.recentWorkouts7d));
  } else if (fallbackTrends?.workouts && today.date) {
    const start7d = shiftIsoDateLocal(today.date, -6);
    workouts7d = fallbackTrends.workouts.filter(
      (w) => w.date >= start7d && w.date <= today.date,
    ).length;
  } else {
    workouts7d = today.workouts?.length ?? 0;
  }

  const hasHrv =
    typeof today.hasRecentHrv === 'boolean'
      ? today.hasRecentHrv
      : Boolean(
          today.hrvMs != null ||
            today.recovery?.hrvBaseline != null ||
            fallbackTrends?.hrvBaselineMean != null,
        );

  return {
    miConnected: true,
    miRegion: status.region,
    deviceModel: statusDeviceModel ?? today.syncStatus?.deviceModel ?? null,
    workouts7d,
    hasHrv,
    syncing: activeSync || Boolean(today.syncing),
    readyForDaily: true,
  };
}

export type HeartbeatEvent = 'install' | 'app_updated' | 'daily_active' | 'monthly_active';

interface HeartbeatPlan {
  distinctId: string;
  firstSeenMs: number;
  claims: { install: boolean; appUpdated: boolean; daily: boolean; monthly: boolean };
  fromVersion: string | null;
  /** Local claims must be persisted after a successful send; server claims are already stored. */
  persistLocally: boolean;
  periods: { day: string; month: string };
  localPeriods: { day: string; month: string };
  serverSupportsVersionAck: boolean;
}

async function fetchJsonWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ res: Response; json: unknown }> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await callFetch(fetchFn, url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const json = res.ok ? await res.json().catch(() => null) : null;
    return { res, json };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function planHeartbeat(
  mode: 'demo' | 'mobile' | 'server',
  token: string | undefined,
  nowMs: number,
  currentVersion: string,
  fetchFn: typeof fetch,
  force?: boolean,
): Promise<HeartbeatPlan> {
  const localPeriods = localPeriodKeys(nowMs);

  if (mode === 'server') {
    const cachedInstance = readStorage(SERVER_INSTANCE_KEY);
    if (
      !force &&
      cachedInstance &&
      readStorage(SERVER_CLAIMED_DAY_KEY) === localPeriods.day &&
      readStorage(SERVER_CLAIMED_MONTH_KEY) === localPeriods.month &&
      readStorage(SERVER_VERSION_KEY) === currentVersion
    ) {
      return {
        distinctId: cachedInstance,
        firstSeenMs: nowMs,
        claims: { install: false, appUpdated: false, daily: false, monthly: false },
        fromVersion: null,
        persistLocally: false,
        periods: localPeriods,
        localPeriods,
        serverSupportsVersionAck: true,
      };
    }

    // Self-hosted: one random UUID per deployment, and the server hands out each
    // period once so N browsers on the same instance still count as one.
    let allowLocalFallback = false;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const { res, json } = await fetchJsonWithTimeout(
        fetchFn,
        '/api/telemetry/claim',
        { method: 'POST', headers },
        SERVER_CLAIM_TIMEOUT_MS,
      );
      if (res.ok && json && typeof json === 'object') {
        const body = json as {
          instanceId?: string;
          instanceCreatedAt?: number;
          periodDay?: string;
          periodMonth?: string;
          lastVersion?: string | null;
          claims?: { install: boolean; daily: boolean; monthly: boolean };
        };
        if (body.instanceId && body.claims) {
          const serverPeriods = {
            day: body.periodDay ?? localPeriods.day,
            month: body.periodMonth ?? localPeriods.month,
          };
          const hasServerVersion = 'lastVersion' in body;
          const prevServerVersion = hasServerVersion ? (body.lastVersion ?? null) : undefined;
          const appUpdated =
            !body.claims.install &&
            hasServerVersion &&
            isAnalyticsVersionUpgrade(prevServerVersion ?? null, currentVersion);
          writeStorage(SERVER_INSTANCE_KEY, body.instanceId);
          if (!body.claims.install && !appUpdated && !body.claims.daily) {
            writeStorage(SERVER_CLAIMED_DAY_KEY, localPeriods.day);
          }
          if (!body.claims.install && !appUpdated && !body.claims.monthly) {
            writeStorage(SERVER_CLAIMED_MONTH_KEY, localPeriods.month);
          }
          if (!body.claims.install && !appUpdated && hasServerVersion) {
            writeStorage(SERVER_VERSION_KEY, currentVersion);
          }
          return {
            distinctId: body.instanceId,
            firstSeenMs: Number(body.instanceCreatedAt ?? 0) * 1000 || nowMs,
            claims: { ...body.claims, appUpdated },
            fromVersion: appUpdated ? (prevServerVersion ?? 'legacy') : null,
            persistLocally: false,
            periods: serverPeriods,
            localPeriods,
            serverSupportsVersionAck: hasServerVersion,
          };
        }
      } else if (res.status === 404 || res.status === 405) {
        // Older server without the claim endpoint: fall back to per-browser identity.
        allowLocalFallback = true;
      }
    } catch {
      // Transient network error or auth failure: never mint a duplicate per-browser UUID.
    }

    if (!allowLocalFallback) {
      return {
        distinctId: readStorage(SERVER_INSTANCE_KEY) ?? '',
        firstSeenMs: nowMs,
        claims: { install: false, appUpdated: false, daily: false, monthly: false },
        fromVersion: null,
        persistLocally: false,
        periods: localPeriods,
        localPeriods,
        serverSupportsVersionAck: false,
      };
    }
  }

  const identity = getLocalInstallIdentity(nowMs);
  const installPending = readStorage(INSTALL_SENT_KEY) === null;
  const prevVersion = readStorage(LAST_VERSION_KEY);
  const appUpdated = !installPending && isAnalyticsVersionUpgrade(prevVersion, currentVersion);
  return {
    distinctId: identity.id,
    firstSeenMs: identity.firstSeenMs,
    claims: {
      install: installPending,
      appUpdated,
      daily: readStorage(LAST_DAILY_KEY) !== localPeriods.day,
      monthly: readStorage(LAST_MONTHLY_KEY) !== localPeriods.month,
    },
    fromVersion: appUpdated ? (prevVersion ?? 'legacy') : null,
    persistLocally: true,
    periods: localPeriods,
    localPeriods,
    serverSupportsVersionAck: false,
  };
}

/**
 * Sends anonymous, cookieless usage heartbeats to Umami Cloud's collector endpoint
 * (no third-party JavaScript is loaded): `install` once per install, then at most one
 * `daily_active` per day and one `monthly_active` per month. Events carry a random
 * install/instance UUID, platform, version, UI language/theme, Mi connection state,
 * Mi region and a coarse install-age bucket — never Mi identifiers or health data.
 * Returns the events that were delivered.
 */
export async function trackHeartbeat(options: {
  lang: Lang;
  theme: Theme;
  token?: string;
  getSnapshot: () => Promise<HeartbeatSnapshot>;
  force?: boolean;
  nowMs?: number;
  versionOverride?: string;
  fetchImpl?: typeof fetch;
  endpointOverride?: string;
  fallbackEndpointOverride?: string | null;
  websiteIdOverride?: string;
  hostnameOverride?: string;
}): Promise<HeartbeatEvent[]> {
  if (!canSend(options.force)) return [];
  if (heartbeatInFlight) {
    // Queue the latest options so sync-completion triggers arriving during an in-flight
    // check aren't silently dropped.
    queuedHeartbeatOptions = options;
    return heartbeatInFlight;
  }
  const run = (async (): Promise<HeartbeatEvent[]> => {
    const allSent: HeartbeatEvent[] = [...(await runHeartbeat(options))];
    let followUps = 0;
    while (queuedHeartbeatOptions && followUps < 5) {
      const next = queuedHeartbeatOptions;
      queuedHeartbeatOptions = null;
      followUps += 1;
      if (canSend(next.force)) {
        const followSent = await runHeartbeat(next);
        allSent.push(...followSent);
      }
    }
    return allSent;
  })();
  heartbeatInFlight = run.finally(() => {
    heartbeatInFlight = null;
    queuedHeartbeatOptions = null;
  });
  return heartbeatInFlight;
}

let heartbeatInFlight: Promise<HeartbeatEvent[]> | null = null;
let queuedHeartbeatOptions: Parameters<typeof trackHeartbeat>[0] | null = null;

async function runHeartbeat(options: Parameters<typeof trackHeartbeat>[0]): Promise<HeartbeatEvent[]> {
  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchImpl ?? fetch;
  const ctx = resolveAnalyticsContext();
  const sent: HeartbeatEvent[] = [];

  try {
    const rawVersion = options.versionOverride ?? (await getCurrentAppVersion());
    const version = normalizeAnalyticsVersion(rawVersion);
    const plan = await planHeartbeat(
      ctx.mode,
      options.token,
      nowMs,
      version,
      fetchFn,
      options.force,
    );
    const { claims } = plan;
    if (!claims.install && !claims.appUpdated && !claims.daily && !claims.monthly) return [];

    let snapshot: HeartbeatSnapshot | null = null;
    if (claims.daily || claims.monthly) {
      try {
        snapshot = await options.getSnapshot();
      } catch {
        // Leave daily/monthly unclaimed when local status cannot be read yet.
        snapshot = null;
      }
    }

    const dailyReady = isDailySnapshotReady(snapshot);
    const shouldSendInstall = claims.install;
    const shouldSendAppUpdated = claims.appUpdated;
    const shouldSendDaily = claims.daily && dailyReady && snapshot !== null;
    const shouldSendMonthly = claims.monthly && dailyReady;
    if (!shouldSendInstall && !shouldSendAppUpdated && !shouldSendDaily && !shouldSendMonthly) {
      return [];
    }

    const target: UmamiTargetConfig = {
      endpoint: options.endpointOverride,
      fallbackEndpoint: options.fallbackEndpointOverride,
      websiteId: options.websiteIdOverride,
      hostname: options.hostnameOverride,
    };
    const sender = new UmamiSender(fetchFn, basePayload(ctx, plan.distinctId, target), target);
    const common = { mode: ctx.mode, platform: ctx.platform, version };

    // Pageview keeps Umami's Pages / Devices / Countries panels populated.
    if (!(await sender.send())) return [];

    try {
      if (shouldSendInstall) {
        if (await sender.send('install', common)) {
          sent.push('install');
          if (plan.persistLocally) {
            writeStorage(INSTALL_SENT_KEY, plan.periods.day);
            writeStorage(LAST_VERSION_KEY, version);
          }
        }
      }

      if (shouldSendAppUpdated) {
        if (
          await sender.send('app_updated', {
            ...common,
            from_version: plan.fromVersion ?? 'legacy',
          })
        ) {
          sent.push('app_updated');
          if (plan.persistLocally) {
            writeStorage(LAST_VERSION_KEY, version);
          }
        }
      }

      if (shouldSendDaily && snapshot) {
        const ok = await sender.send('daily_active', {
          ...common,
          lang: options.lang,
          theme: options.theme,
          mi_region: snapshot.miRegion ?? 'none',
          device_model: sanitizeAnalyticsDeviceModel(snapshot.deviceModel),
          workouts_7d: Math.max(0, Math.round(snapshot.workouts7d)),
          has_hrv: Boolean(snapshot.hasHrv),
          install_age: installAgeBucket(plan.firstSeenMs, nowMs),
        });
        if (ok) {
          sent.push('daily_active');
          if (plan.persistLocally) writeStorage(LAST_DAILY_KEY, plan.periods.day);
        }
      }

      if (shouldSendMonthly) {
        if (await sender.send('monthly_active', common)) {
          sent.push('monthly_active');
          if (plan.persistLocally) writeStorage(LAST_MONTHLY_KEY, plan.periods.month);
        }
      }
    } finally {
      // Always ack any periods that succeeded even if a subsequent event threw a network error.
      if (!plan.persistLocally && sent.length > 0) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (options.token) headers.Authorization = `Bearer ${options.token}`;
        const ackPayload: Record<string, unknown> = {
          install: sent.includes('install'),
          daily: sent.includes('daily_active'),
          monthly: sent.includes('monthly_active'),
        };
        if (plan.serverSupportsVersionAck) {
          ackPayload.day = plan.periods.day;
          ackPayload.month = plan.periods.month;
          if (sent.includes('install') || sent.includes('app_updated')) {
            ackPayload.appVersion = version;
          }
        }
        await fetchJsonWithTimeout(
          fetchFn,
          '/api/telemetry/ack',
          {
            method: 'POST',
            headers,
            body: JSON.stringify(ackPayload),
          },
          SERVER_CLAIM_TIMEOUT_MS,
        )
          .then(({ res }) => {
            if (res.ok) {
              if (sent.includes('daily_active')) {
                writeStorage(SERVER_CLAIMED_DAY_KEY, plan.localPeriods.day);
              }
              if (sent.includes('monthly_active')) {
                writeStorage(SERVER_CLAIMED_MONTH_KEY, plan.localPeriods.month);
              }
              if (sent.includes('install') || sent.includes('app_updated')) {
                writeStorage(SERVER_VERSION_KEY, version);
              }
            }
          })
          .catch(() => undefined);
      }
    }
  } catch {
    // Analytics must never break the app
  }
  return sent;
}

// --- Ad-hoc events -----------------------------------------------------------------

async function sendAdHocEvent(
  name: string,
  data: UmamiData,
  options: {
    force?: boolean;
    fetchImpl?: typeof fetch;
    versionOverride?: string;
    endpointOverride?: string;
    fallbackEndpointOverride?: string | null;
    websiteIdOverride?: string;
    hostnameOverride?: string;
  },
): Promise<boolean> {
  if (!canSend(options.force)) return false;
  try {
    const ctx = resolveAnalyticsContext();
    const version = normalizeAnalyticsVersion(
      options.versionOverride ?? (await getCurrentAppVersion()),
    );
    const target: UmamiTargetConfig = {
      endpoint: options.endpointOverride,
      fallbackEndpoint: options.fallbackEndpointOverride,
      websiteId: options.websiteIdOverride,
      hostname: options.hostnameOverride,
    };
    const sender = new UmamiSender(
      options.fetchImpl ?? fetch,
      basePayload(ctx, currentDistinctId(ctx.mode), target),
      target,
    );
    return await sender.send(name, { mode: ctx.mode, platform: ctx.platform, version, ...data });
  } catch {
    return false;
  }
}

export type MiLoginStep = 'password' | 'captcha' | 'otp';

export interface AdHocTrackOptions {
  force?: boolean;
  fetchImpl?: typeof fetch;
  versionOverride?: string;
  endpointOverride?: string;
  fallbackEndpointOverride?: string | null;
  websiteIdOverride?: string;
  hostnameOverride?: string;
}

/** Reports the outcome of a Mi Fitness login step. Raw error text is reduced to a coarse code. */
export function trackMiLoginResult(
  result:
    | { status: 'success'; step: MiLoginStep; region?: string | null }
    | { status: 'challenge'; step: MiLoginStep; challenge: 'otp' | 'captcha' }
    | { status: 'error'; step: MiLoginStep; error: unknown },
  options: AdHocTrackOptions = {},
): Promise<boolean> {
  const data: UmamiData = { status: result.status, step: result.step };
  if (result.status === 'success') data.region = result.region ?? 'unknown';
  if (result.status === 'challenge') data.challenge = result.challenge;
  if (result.status === 'error') {
    const message = result.error instanceof Error ? result.error.message : String(result.error ?? '');
    data.error_code = classifyErrorMessage(message);
  }
  return sendAdHocEvent('mi_login_result', data, options);
}

/**
 * Reports when a user manually overrides the Xiaomi cloud region in Settings, helping
 * detect regressions in automatic region discovery.
 */
export function trackMiRegionChanged(
  fromRegion: string | null | undefined,
  toRegion: string,
  options: AdHocTrackOptions = {},
): Promise<boolean> {
  const from = fromRegion?.trim() || 'unknown';
  const to = toRegion.trim();
  if (!to || from === to) return Promise.resolve(false);
  return sendAdHocEvent('mi_region_changed', { from, to }, options);
}

/**
 * Reports a failed Mi Fitness sync (manual or background) seen in the sync status.
 * Deduplicated to one event per error code per local day per install.
 */
export function trackSyncFailure(
  syncStatus: SyncStatusInfo | null | undefined,
  region: string | null | undefined,
  options: AdHocTrackOptions & { nowMs?: number } = {},
): Promise<boolean> {
  if (!syncStatus || syncStatus.lastSyncStatus !== 'error') return Promise.resolve(false);
  const code = classifyErrorMessage(syncStatus.lastSyncError);
  const dedupeKey = `${localPeriodKeys(options.nowMs ?? Date.now()).day}|${code}`;
  if (readStorage(SYNC_ERROR_KEY) === dedupeKey) return Promise.resolve(false);
  return sendAdHocEvent('sync_error', { error_code: code, region: region ?? 'unknown' }, options).then(
    (ok) => {
      if (ok) writeStorage(SYNC_ERROR_KEY, dedupeKey);
      return ok;
    },
  );
}
