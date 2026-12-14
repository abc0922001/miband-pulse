import { discoverRegion, refreshSession } from '../miclient/auth.js';
import { MiAuthExpiredError, MiDataClient } from '../miclient/client.js';
import { fetchHttpTransport, MiHttpTransport } from '../miclient/http.js';
import {
  parseCaloriesRecords,
  parseHeartRateSamples,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSpO2Samples,
  parseSportRecords,
  parseStepsRecords,
  parseStressSamples,
} from '../miclient/parsers.js';
import { MiCredentials, normalizeMiRegion } from '../miclient/types.js';
import { ParsedSyncBatch } from '../storage/types.js';
import { floorToLocalHourSec, formatDateInTz } from '../time/index.js';

const INCREMENTAL_OVERLAP_SEC = 6 * 3600;
const LOW_FREQ_MIN_WINDOW_SEC = 2 * 86_400;

export interface PullSyncOptions {
  /**
   * Unix timestamp (seconds) of the last successful sync. When provided, dense streams
   * (`heart_rate`, `spo2`, `stress`) narrow to `sinceSec - 6h`, hourly rollups (`steps`, `calories`)
   * align cleanly to full-hour boundaries (covering at least today), and low-frequency
   * streams (`sleep`, `resting_heart_rate`, `workouts`) keep at least a 48h window.
   */
  sinceSec?: number;
  /**
   * Optional high-water mark (unix timestamp in seconds) of the latest stored HR sample.
   * When older than `sinceSec`, dense streams extend back to `lastHrDataSec - 6h` so
   * delayed band uploads are never permanently skipped after empty scheduled syncs.
   */
  lastHrDataSec?: number;
  /**
   * Already-known sanitized wearable model slug. When set on an incremental sync,
   * skips the redundant `/app/v1/source/get_source_list` round-trip.
   */
  knownDeviceModel?: string | null;
  /**
   * Called immediately when `passToken` refresh rotates credentials — before retrying
   * the data pull — so newly issued tokens are persisted even if the retry batch fails.
   */
  onCredentialsRefreshed?: (credentials: MiCredentials) => Promise<void> | void;
}

export function startOfLocalDaySec(nowSec: number, timeZone: string): number {
  const todayIso = formatDateInTz(nowSec, timeZone);
  // Step in 15-minute increments (900s) to support UTC+X:30 (e.g. Asia/Kolkata) and UTC+X:45 zones.
  let cursor = Math.floor(nowSec / 900) * 900;
  for (let i = 0; i < 112; i++) {
    const prev = cursor - 900;
    if (formatDateInTz(prev, timeZone) !== todayIso) {
      return cursor;
    }
    cursor = prev;
  }
  return cursor - 24 * 3600;
}

interface StreamOutcome<T> {
  name: string;
  critical: boolean;
  value: T;
  error: Error | null;
}

async function runStream<T>(
  name: string,
  promise: Promise<T>,
  fallback: T,
  critical: boolean,
): Promise<StreamOutcome<T>> {
  try {
    const value = await promise;
    return { name, critical, value, error: null };
  } catch (err) {
    if (err instanceof MiAuthExpiredError) throw err;
    const error = err instanceof Error ? err : new Error(String(err));
    return { name, critical, value: fallback, error };
  }
}

export async function pullMiFitnessBatch(
  creds: MiCredentials,
  days: number,
  timeZone: string,
  transport: MiHttpTransport = fetchHttpTransport,
  options: PullSyncOptions = {},
): Promise<ParsedSyncBatch> {
  const client = new MiDataClient(creds, transport);
  const nowSec = Math.floor(Date.now() / 1000);
  const fullStartSec = nowSec - days * 86_400;

  const isIncremental =
    typeof options.sinceSec === 'number' &&
    Number.isFinite(options.sinceSec) &&
    options.sinceSec > 0 &&
    options.sinceSec < nowSec;

  const effectiveHrAnchor =
    isIncremental &&
    typeof options.lastHrDataSec === 'number' &&
    Number.isFinite(options.lastHrDataSec) &&
    options.lastHrDataSec > 0 &&
    options.lastHrDataSec < options.sinceSec!
      ? options.lastHrDataSec
      : options.sinceSec;

  const hrStartSec = isIncremental
    ? Math.max(fullStartSec, Math.floor(effectiveHrAnchor!) - INCREMENTAL_OVERLAP_SEC)
    : fullStartSec;

  const rawHourlyStartSec = isIncremental
    ? Math.max(
        fullStartSec,
        Math.min(startOfLocalDaySec(nowSec, timeZone), hrStartSec),
      )
    : fullStartSec;
  // Align hourly rollups to a local-hour boundary and query 1h earlier because Xiaomi's
  // `start_time` filter can clip the opening minutes of a day/hour; then discard buckets < aligned.
  const alignedHourlyStartSec = floorToLocalHourSec(rawHourlyStartSec, timeZone);
  const hourlyQueryStartSec = alignedHourlyStartSec - 3600;

  const lowFreqStartSec = isIncremental
    ? Math.max(fullStartSec, Math.min(hrStartSec, nowSec - LOW_FREQ_MIN_WINDOW_SEC))
    : fullStartSec;

  // Fetch metrics concurrently (bounded inside MiDataClient to <= 6 in-flight requests);
  // chunk dense multi-day streams for ~4x faster backfills.
  const [
    hrMain,
    hrSingle,
    sleepMain,
    sleepWatch,
    sleepDaytime,
    restingByTime,
    restingLatest,
    spo2Raw,
    stressMain,
    stressSingle,
    stepsRaw,
    caloriesRaw,
    sportRaw,
    deviceModel,
  ] = await Promise.all([
    runStream(
      'heart_rate',
      client.fetchAllByTimeChunked('heart_rate', hrStartSec, nowSec, {
        chunkSec: 86_400,
        overlapSec: 300,
        concurrency: 4,
      }),
      [],
      true,
    ),
    runStream(
      'single_heart_rate',
      client.fetchAllByTime('single_heart_rate', hrStartSec, nowSec),
      [],
      false,
    ),
    runStream('sleep', client.fetchAllByTime('sleep', lowFreqStartSec, nowSec), [], true),
    runStream(
      'watch_night_sleep',
      client.fetchAllByTime('watch_night_sleep', lowFreqStartSec, nowSec),
      [],
      true,
    ),
    runStream(
      'watch_daytime_sleep',
      client.fetchAllByTime('watch_daytime_sleep', lowFreqStartSec, nowSec),
      [],
      false,
    ),
    runStream(
      'resting_heart_rate',
      client.fetchAllByTime('resting_heart_rate', lowFreqStartSec, nowSec),
      [],
      false,
    ),
    runStream(
      'resting_latest',
      client.fetchLatest(['resting_heart_rate'], isIncremental ? 7 : Math.max(days + 5, 60)),
      [],
      false,
    ),
    runStream(
      'spo2',
      client.fetchAllByTimeChunked('spo2', hrStartSec, nowSec, {
        chunkSec: 3 * 86_400,
        overlapSec: 300,
        concurrency: 4,
      }),
      [],
      false,
    ),
    runStream(
      'stress',
      client.fetchAllByTimeChunked('stress', hrStartSec, nowSec, {
        chunkSec: 3 * 86_400,
        overlapSec: 300,
        concurrency: 4,
      }),
      [],
      false,
    ),
    runStream(
      'single_stress',
      client.fetchAllByTime('single_stress', hrStartSec, nowSec),
      [],
      false,
    ),
    runStream(
      'steps',
      client.fetchAllByTimeChunked('steps', hourlyQueryStartSec, nowSec, {
        chunkSec: 3 * 86_400,
        overlapSec: 3600,
        concurrency: 4,
      }),
      [],
      true,
    ),
    runStream(
      'calories',
      client.fetchAllByTimeChunked('calories', hourlyQueryStartSec, nowSec, {
        chunkSec: 3 * 86_400,
        overlapSec: 3600,
        concurrency: 4,
      }),
      [],
      false,
    ),
    runStream('sport_records', client.fetchSportRecords(lowFreqStartSec, nowSec), [], false),
    runStream(
      'device_model',
      isIncremental && options.knownDeviceModel
        ? Promise.resolve(options.knownDeviceModel)
        : client.fetchWearableModel(),
      null,
      false,
    ),
  ]);

  const outcomes: Array<StreamOutcome<unknown>> = [
    hrMain,
    hrSingle,
    sleepMain,
    sleepWatch,
    sleepDaytime,
    restingByTime,
    restingLatest,
    spo2Raw,
    stressMain,
    stressSingle,
    stepsRaw,
    caloriesRaw,
    sportRaw,
    deviceModel,
  ];
  const criticalFailures = outcomes.filter((o) => o.critical && o.error != null);
  if (criticalFailures.length > 0) {
    const names = criticalFailures.map((f) => f.name).join(', ');
    throw new Error(
      `Mi Fitness sync failed on ${names}: ${criticalFailures[0].error?.message ?? 'unknown error'}`,
    );
  }

  const failedStreams = outcomes
    .filter((o) => !o.critical && o.error != null && o.name !== 'device_model')
    .map((o) => ({ name: o.name, error: o.error?.message ?? 'unknown error' }));

  return {
    heartRate: parseHeartRateSamples([...hrMain.value, ...hrSingle.value]),
    restingHr: parseRestingHeartRateSamples([...restingByTime.value, ...restingLatest.value], timeZone),
    sleep: parseSleepSessions([...sleepMain.value, ...sleepWatch.value, ...sleepDaytime.value]),
    spo2: parseSpO2Samples(spo2Raw.value),
    stress: parseStressSamples([...stressMain.value, ...stressSingle.value]),
    steps: parseStepsRecords(stepsRaw.value, timeZone).filter(
      (r) => r.timestamp >= alignedHourlyStartSec,
    ),
    calories: parseCaloriesRecords(caloriesRaw.value, timeZone).filter(
      (r) => r.timestamp >= alignedHourlyStartSec,
    ),
    workouts: parseSportRecords(sportRaw.value),
    deviceModel: deviceModel.value,
    ...(failedStreams.length > 0 ? { failedStreams } : {}),
  };
}

export interface PullWithAutoRefreshResult {
  batch: ParsedSyncBatch;
  credentials: MiCredentials;
  credentialsUpdated: boolean;
}

/**
 * Pulls Mi Fitness cloud metrics with automatic session refresh (`passToken`) and
 * regional shard auto-discovery when zero records are returned.
 */
export async function pullMiFitnessWithAutoRefresh(
  creds: MiCredentials,
  days: number,
  timeZone: string,
  transport: MiHttpTransport = fetchHttpTransport,
  options: PullSyncOptions = {},
): Promise<PullWithAutoRefreshResult> {
  let activeCreds = creds;
  let credentialsUpdated = false;
  let batch: ParsedSyncBatch;

  try {
    batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport, options);
  } catch (err) {
    if (err instanceof MiAuthExpiredError && activeCreds.passToken) {
      const refreshed = await refreshSession(activeCreds, transport);
      // Preserve the already-known regional shard on token refresh instead of probing all 6 global hosts.
      const region = activeCreds.region || (await discoverRegion(refreshed, transport));
      activeCreds = { ...refreshed, region };
      credentialsUpdated = true;
      await options.onCredentialsRefreshed?.(activeCreds);
      batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport, options);
    } else {
      throw err;
    }
  }

  // Exclude arbitrarily old unbounded `resting_latest` records when deciding whether the
  // current regional shard has any data in the requested window.
  const windowStartSec = Math.floor(Date.now() / 1000) - days * 86_400;
  const recentRestingCount = batch.restingHr.filter((r) => r.timestamp >= windowStartSec).length;
  const recentTotal =
    batch.heartRate.length +
    batch.sleep.length +
    recentRestingCount +
    batch.spo2.length +
    (batch.stress?.length ?? 0) +
    batch.steps.length +
    batch.calories.length +
    batch.workouts.length;

  // Only probe other regions on full (non-incremental) syncs returning zero recent records;
  // an incremental sync shortly after a prior sync can legitimately have 0 new records.
  if (recentTotal === 0 && !options.sinceSec) {
    const detected = await discoverRegion(activeCreds, transport);
    if (normalizeMiRegion(detected) !== normalizeMiRegion(activeCreds.region)) {
      activeCreds = { ...activeCreds, region: normalizeMiRegion(detected) };
      credentialsUpdated = true;
      await options.onCredentialsRefreshed?.(activeCreds);
      batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport, options);
    }
  }

  return { batch, credentials: activeCreds, credentialsUpdated };
}
