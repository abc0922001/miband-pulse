import { DatabaseSync } from 'node:sqlite';
import {
  buildMetricUpsertSpecs,
  type CaloriesRecord,
  DEFAULT_USER_ID,
  encodeCaloriesParams,
  encodeHeartRateParams,
  encodeRestingHrParams,
  encodeSleepParams,
  encodeSpO2Params,
  encodeStepsParams,
  encodeStressParams,
  encodeWorkoutParams,
  type HeartRateSample,
  mapSleepRow,
  mapWorkoutRow,
  type MiCredentials,
  type RawSleepSqlRow,
  type RawWorkoutSqlRow,
  type RestingHrSample,
  type SleepSession,
  type SpO2Sample,
  type StepsRecord,
  type StoredSleepRow,
  type StoredWorkoutRow,
  type StressSample,
  type SyncStatusInfo,
  type WorkoutRecord,
} from '@miband-pulse/core';
import type { CredentialsRepository } from './credentialsRepo.js';
import type { KvRepository } from './kvRepo.js';

const SERVER_UPSERTS = buildMetricUpsertSpecs(true);

const METRIC_TABLES = [
  'heart_rate_samples',
  'resting_hr_daily',
  'sleep_sessions',
  'spo2_samples',
  'stress_samples',
  'steps_hourly',
  'calories_hourly',
  'workouts',
] as const;

export class MetricsRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly kv: KvRepository,
    private readonly creds: CredentialsRepository,
    private readonly onMutate: (userId: string) => void,
  ) {}

  getLatestHeartRateTimestamp(userId = DEFAULT_USER_ID): number | null {
    const row = this.db
      .prepare('SELECT MAX(ts) AS max_ts FROM heart_rate_samples WHERE user_id = ?')
      .get(userId) as { max_ts: number | null } | undefined;
    return row?.max_ts != null ? Number(row.max_ts) : null;
  }

  private upsertTableInTx<T>(
    sql: string,
    items: readonly T[],
    userId: string,
    encode: (item: T) => unknown[],
  ): void {
    if (items.length === 0) return;
    const stmt = this.db.prepare(sql);
    for (const item of items) {
      const params = encode(item) as Array<string | number | null>;
      stmt.run(userId, ...params);
    }
  }

  upsertHeartRateSamples(
    samples: HeartRateSample[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (samples.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.heartRate.singleRowSql, samples, userId, (s) =>
        encodeHeartRateParams(s, timeZone),
      );
    });
    this.onMutate(userId);
    return samples.length;
  }

  upsertRestingHr(samples: RestingHrSample[], userId = DEFAULT_USER_ID): number {
    if (samples.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.restingHr.singleRowSql, samples, userId, (s) =>
        encodeRestingHrParams(s),
      );
    });
    this.onMutate(userId);
    return samples.length;
  }

  upsertSleepSessions(
    sessions: SleepSession[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (sessions.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.sleep.singleRowSql, sessions, userId, (s) =>
        encodeSleepParams(s, timeZone),
      );
    });
    this.onMutate(userId);
    return sessions.length;
  }

  upsertSpO2(samples: SpO2Sample[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (samples.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.spo2.singleRowSql, samples, userId, (s) =>
        encodeSpO2Params(s, timeZone),
      );
    });
    this.onMutate(userId);
    return samples.length;
  }

  upsertStressSamples(
    samples: StressSample[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (samples.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.stress.singleRowSql, samples, userId, (s) =>
        encodeStressParams(s, timeZone),
      );
    });
    this.onMutate(userId);
    return samples.length;
  }

  upsertSteps(records: StepsRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.steps.singleRowSql, records, userId, (r) =>
        encodeStepsParams(r, timeZone),
      );
    });
    this.onMutate(userId);
    return records.length;
  }

  upsertWorkouts(records: WorkoutRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.workouts.singleRowSql, records, userId, (w) =>
        encodeWorkoutParams(w, timeZone),
      );
    });
    this.onMutate(userId);
    return records.length;
  }

  upsertCalories(records: CaloriesRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    this.kv.runInTransaction(() => {
      this.upsertTableInTx(SERVER_UPSERTS.calories.singleRowSql, records, userId, (r) =>
        encodeCaloriesParams(r, timeZone),
      );
    });
    this.onMutate(userId);
    return records.length;
  }

  /**
   * Atomically persists a full synced metric batch + sync status (+ optional refreshed
   * credentials) in a single SQLite transaction so crashes/SIGTERM never leave partial data.
   */
  commitSyncBatch(
    batch: {
      heartRate: HeartRateSample[];
      restingHr: RestingHrSample[];
      sleep: SleepSession[];
      spo2: SpO2Sample[];
      stress?: StressSample[];
      steps: StepsRecord[];
      calories: CaloriesRecord[];
      workouts: WorkoutRecord[];
    },
    timeZone: string,
    userId: string,
    doneStatus: SyncStatusInfo,
    updatedCreds?: MiCredentials,
  ): void {
    this.kv.runInTransaction(() => {
      if (updatedCreds) {
        this.creds.saveMiCredentialsInTx(updatedCreds, userId);
      }
      this.upsertTableInTx(SERVER_UPSERTS.heartRate.singleRowSql, batch.heartRate, userId, (s) =>
        encodeHeartRateParams(s, timeZone),
      );
      this.upsertTableInTx(SERVER_UPSERTS.restingHr.singleRowSql, batch.restingHr, userId, (s) =>
        encodeRestingHrParams(s),
      );
      this.upsertTableInTx(SERVER_UPSERTS.sleep.singleRowSql, batch.sleep, userId, (s) =>
        encodeSleepParams(s, timeZone),
      );
      this.upsertTableInTx(SERVER_UPSERTS.spo2.singleRowSql, batch.spo2, userId, (s) =>
        encodeSpO2Params(s, timeZone),
      );
      this.upsertTableInTx(
        SERVER_UPSERTS.stress.singleRowSql,
        batch.stress ?? [],
        userId,
        (s) => encodeStressParams(s, timeZone),
      );
      this.upsertTableInTx(SERVER_UPSERTS.steps.singleRowSql, batch.steps, userId, (r) =>
        encodeStepsParams(r, timeZone),
      );
      this.upsertTableInTx(SERVER_UPSERTS.calories.singleRowSql, batch.calories, userId, (r) =>
        encodeCaloriesParams(r, timeZone),
      );
      this.upsertTableInTx(SERVER_UPSERTS.workouts.singleRowSql, batch.workouts, userId, (w) =>
        encodeWorkoutParams(w, timeZone),
      );
      this.kv.setUserKv(userId, 'sync_status', JSON.stringify(doneStatus));
    });
    this.onMutate(userId);
  }

  /**
   * Deletes all stored physiological metrics for `userId` (used when connecting a different
   * Xiaomi account so two people's telemetry never mix). Preserves user account & profile.
   */
  clearHealthMetrics(userId = DEFAULT_USER_ID): void {
    this.kv.runInTransaction(() => {
      for (const table of METRIC_TABLES) {
        this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
      }
    });
    this.onMutate(userId);
  }

  /**
   * Prunes physiological metric rows older than `cutoffDate` (`YYYY-MM-DD`, exclusive) for `userId`.
   */
  pruneOldMetrics(cutoffDate: string, userId = DEFAULT_USER_ID): number {
    let totalChanges = 0;
    this.kv.runInTransaction(() => {
      for (const table of METRIC_TABLES) {
        const res = this.db
          .prepare(`DELETE FROM ${table} WHERE user_id = ? AND date < ?`)
          .run(userId, cutoffDate);
        totalChanges += Number(res.changes ?? 0);
      }
    });
    if (totalChanges > 0) {
      this.onMutate(userId);
    }
    return totalChanges;
  }

  // --- Read Queries ---

  getHeartRateByDate(date: string, userId = DEFAULT_USER_ID): HeartRateSample[] {
    const rows = this.db
      .prepare(
        'SELECT ts, bpm, source FROM heart_rate_samples WHERE user_id = ? AND date = ? ORDER BY ts ASC',
      )
      .all(userId, date) as Array<{ ts: number; bpm: number; source: string }>;
    return rows.map((r) => ({ timestamp: r.ts, bpm: r.bpm, source: r.source }));
  }

  getHeartRateByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, HeartRateSample[]> {
    const rows = this.db
      .prepare(
        'SELECT ts, date, bpm, source FROM heart_rate_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      )
      .all(userId, startDate, endDate) as Array<{
      ts: number;
      date: string;
      bpm: number;
      source: string;
    }>;
    const map = new Map<string, HeartRateSample[]>();
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ timestamp: r.ts, bpm: r.bpm, source: r.source });
    }
    return map;
  }

  getRestingHrRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT date, bpm FROM resting_hr_daily WHERE user_id = ? AND date >= ? AND date <= ?',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; bpm: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, r.bpm);
    return map;
  }

  getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): StoredSleepRow[] {
    const rows = this.db
      .prepare(
        `SELECT start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
                efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr,
                in_bed_start_ts, in_bed_end_ts, breath_rate, breath_quality, tz_offset_min
         FROM sleep_sessions WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, start_ts ASC`,
      )
      .all(userId, startDate, endDate) as unknown as RawSleepSqlRow[];
    return rows.map(mapSleepRow);
  }

  getSpO2ByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number[]> {
    const rows = this.db
      .prepare(
        'SELECT date, value FROM spo2_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; value: number }>;
    const map = new Map<string, number[]>();
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push(r.value);
    }
    return map;
  }

  getStressByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, StressSample[]> {
    const rows = this.db
      .prepare(
        'SELECT ts, date, value, source FROM stress_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      )
      .all(userId, startDate, endDate) as Array<{
      ts: number;
      date: string;
      value: number;
      source: string;
    }>;
    const map = new Map<string, StressSample[]>();
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ timestamp: r.ts, value: r.value, source: r.source });
    }
    return map;
  }

  getStepsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT date, SUM(steps) as total FROM steps_hourly WHERE user_id = ? AND date >= ? AND date <= ? GROUP BY date',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; total: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, Number(r.total ?? 0));
    return map;
  }

  getHourlyStepsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, Array<{ ts: number; steps: number }>> {
    const rows = this.db
      .prepare(
        'SELECT date, ts, steps FROM steps_hourly WHERE user_id = ? AND date >= ? AND date <= ? AND steps > 0 ORDER BY date ASC, ts ASC',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; ts: number; steps: number }>;
    const map = new Map<string, Array<{ ts: number; steps: number }>>();
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ ts: Number(r.ts), steps: Number(r.steps) });
    }
    return map;
  }

  getWorkoutsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): StoredWorkoutRow[] {
    const rows = this.db
      .prepare(
        `SELECT start_ts, end_ts, date, sport_key, category, sport_type,
                duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
                avg_pace, max_speed, steps, avg_cadence, zones_json,
                elevation_gain_m, elevation_loss_m, aerobic_effect, anaerobic_effect,
                recovery_time_hours, avg_stride_cm, avg_ground_contact_ms, tz_offset_min
         FROM workouts
         WHERE user_id = ? AND date >= ? AND date <= ?
         ORDER BY date DESC, start_ts DESC`,
      )
      .all(userId, startDate, endDate) as unknown as RawWorkoutSqlRow[];
    return rows.map(mapWorkoutRow);
  }

  getSpO2SamplesByTimestampRange(
    startTs: number,
    endTs: number,
    userId = DEFAULT_USER_ID,
  ): number[] {
    const rows = this.db
      .prepare(
        'SELECT value FROM spo2_samples WHERE user_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC',
      )
      .all(userId, Math.floor(startTs), Math.floor(endTs)) as Array<{ value: number }>;
    return rows.map((r) => r.value);
  }

  getSpO2SamplesWithTimestampsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): SpO2Sample[] {
    const rows = this.db
      .prepare(
        'SELECT ts, value FROM spo2_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      )
      .all(userId, startDate, endDate) as Array<{ ts: number; value: number }>;
    const samples = rows.map((r) => ({ timestamp: r.ts, value: r.value }));
    // Ensure monotonic timestamp order even across rare timezone offset changes
    for (let i = 1; i < samples.length; i++) {
      if (samples[i].timestamp < samples[i - 1].timestamp) {
        samples.sort((a, b) => a.timestamp - b.timestamp);
        break;
      }
    }
    return samples;
  }

  getCaloriesByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT date, SUM(calories) as total FROM calories_hourly WHERE user_id = ? AND date >= ? AND date <= ? GROUP BY date',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; total: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, Number(r.total ?? 0));
    return map;
  }
}
