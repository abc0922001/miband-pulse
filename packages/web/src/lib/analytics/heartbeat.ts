import { getCurrentAppVersion } from '../appUpdate';
import { shiftIsoDate } from '../format';
import type { Lang } from '../i18n';
import type { Theme } from '../theme';
import type { DailyOverview, MiStatusResponse, SyncStatusInfo, TrendsResponse } from '../types';
import { classifyErrorMessage, sanitizeAnalyticsDeviceModel } from './errorClassifier';
import {
  canSendAnalytics,
  currentDistinctId,
  getLocalInstallIdentity,
  INSTALL_SENT_KEY,
  installAgeBucket,
  isAnalyticsVersionUpgrade,
  LAST_DAILY_KEY,
  LAST_MONTHLY_KEY,
  LAST_VERSION_KEY,
  localPeriodKeys,
  normalizeAnalyticsVersion,
  readStorage,
  resolveAnalyticsContext,
  SERVER_CLAIMED_DAY_KEY,
  SERVER_CLAIMED_MONTH_KEY,
  SERVER_INSTANCE_KEY,
  SERVER_VERSION_KEY,
  SYNC_ERROR_KEY,
  writeStorage,
} from './identity';
import {
  basePayload,
  fetchJsonWithTimeout,
  type UmamiData,
  UmamiSender,
  type UmamiTargetConfig,
} from './umamiTransport';

const SERVER_CLAIM_TIMEOUT_MS = 5000;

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
    const start7d = shiftIsoDate(today.date, -6);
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

let heartbeatInFlight: Promise<HeartbeatEvent[]> | null = null;
let queuedHeartbeatOptions: Parameters<typeof trackHeartbeat>[0] | null = null;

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
  if (!canSendAnalytics(options.force)) return [];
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
      if (canSendAnalytics(next.force)) {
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

async function runHeartbeat(
  options: Parameters<typeof trackHeartbeat>[0],
): Promise<HeartbeatEvent[]> {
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

async function sendAdHocEvent(
  name: string,
  data: UmamiData,
  options: AdHocTrackOptions,
): Promise<boolean> {
  if (!canSendAnalytics(options.force)) return false;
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
