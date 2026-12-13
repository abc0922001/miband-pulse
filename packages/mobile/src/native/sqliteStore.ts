import { Capacitor } from '@capacitor/core';
import {
  CapacitorSQLite,
  capSQLiteSet,
  SQLiteConnection,
  SQLiteDBConnection,
} from '@capacitor-community/sqlite';
import {
  AsyncPulseDataReader,
  DEFAULT_USER_PROFILE,
  EMPTY_SYNC_STATUS,
  formatDateInTz,
  formatDateWithTzOffset,
  HeartRateSample,
  normalizeUserProfilePatch,
  ParsedSyncBatch,
  shiftIsoDate,
  SleepStage,
  SpO2Sample,
  STANDALONE_SQLITE_SCHEMA_STATEMENTS,
  StoredSleepRow,
  StoredWorkoutRow,
  StressSample,
  SyncResult,
  SyncStatusInfo,
  UserProfileSettings,
  WorkoutHrZonesSec,
} from '@miband-pulse/core';

const DB_NAME = 'miband_pulse';
const TARGET_SCHEMA_VERSION = 5;
/** Keep 120d of dense HR/SpO2/Stress samples so 60D Trends + 60d rolling baselines have full server parity. */
const SAMPLE_RETENTION_DAYS = 120;
/** Keep 365d of lightweight daily/summary tables (sleep, RHR, workouts, hourly steps/calories). */
const DAILY_RETENTION_DAYS = 365;
/** Max SQLite bind parameters per multi-row INSERT statement (SQLite limit is 999). */
const MAX_SQL_VARS = 850;
const STATEMENTS_PER_TX = 8;

export interface MobileHealthStore extends AsyncPulseDataReader {
  init(): Promise<void>;
  saveUserProfile(partial: Partial<UserProfileSettings>): Promise<UserProfileSettings>;
  getSyncStatus(): Promise<SyncStatusInfo>;
  saveSyncStatus(status: SyncStatusInfo): Promise<void>;
  getLastMiUserId(): Promise<string | null>;
  setLastMiUserId(userId: string | null): Promise<void>;
  getLatestHeartRateTimestamp(): Promise<number | null>;
  upsertBatch(
    batch: ParsedSyncBatch,
    timeZone: string,
    shouldCancel?: () => boolean,
  ): Promise<SyncResult>;
  pruneOldData(timeZone: string, retentionDays?: number): Promise<void>;
  clearHealthMetrics(): Promise<void>;
}

function buildMultiRowUpsertStatements(
  prefixSql: string,
  suffixSql: string,
  colsPerRow: number,
  rows: unknown[][],
): capSQLiteSet[] {
  if (rows.length === 0) return [];
  const rowsPerStmt = Math.max(1, Math.floor(MAX_SQL_VARS / colsPerRow));
  const rowPlaceholder = `(${Array(colsPerRow).fill('?').join(',')})`;
  const out: capSQLiteSet[] = [];
  for (let i = 0; i < rows.length; i += rowsPerStmt) {
    const slice = rows.slice(i, i + rowsPerStmt);
    const placeholders = Array(slice.length).fill(rowPlaceholder).join(',');
    const values: unknown[] = [];
    for (const r of slice) {
      for (const v of r) values.push(v);
    }
    out.push({
      statement: `${prefixSql} ${placeholders} ${suffixSql}`,
      values,
    });
  }
  return out;
}

async function runBatchedStatements(
  db: SQLiteDBConnection,
  statements: capSQLiteSet[],
  shouldCancel?: () => boolean,
): Promise<boolean> {
  for (let i = 0; i < statements.length; i += STATEMENTS_PER_TX) {
    if (shouldCancel?.()) return false;
    const chunk = statements.slice(i, i + STATEMENTS_PER_TX);
    await db.executeSet(chunk, true);
    // Yield between chunks so concurrent UI reads aren't starved during 60-day backfills
    if (i + STATEMENTS_PER_TX < statements.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return true;
}

/**
 * On-device SQLite persistence store backed by `@capacitor-community/sqlite`.
 * Uses WAL mode and multi-row parameterized upserts for fast, non-blocking 60-day syncs.
 */
export class CapacitorSqliteHealthStore implements MobileHealthStore {
  private readonly sqlite: SQLiteConnection;
  private db: SQLiteDBConnection | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(sqlite: SQLiteConnection = new SQLiteConnection(CapacitorSQLite)) {
    this.sqlite = sqlite;
  }

  async init(): Promise<void> {
    if (this.db) return;
    if (!this.initPromise) {
      this.initPromise = this.openAndMigrate().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async openAndMigrate(): Promise<void> {
    const consistency = await this.sqlite.checkConnectionsConsistency();
    const isConn = (await this.sqlite.isConnection(DB_NAME, false)).result;

    // Hold connection in a local variable and assign `this.db` ONLY after open + schema succeed
    // so concurrent init() callers or retries after failure never observe an unopened DB.
    const conn =
      consistency.result && isConn
        ? await this.sqlite.retrieveConnection(DB_NAME, false)
        : await this.sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);

    const isOpen = (await conn.isDBOpen()).result;
    if (!isOpen) {
      await conn.open();
    }

    // Enable WAL mode, busy_timeout & NORMAL sync for non-blocking UI reads and faster batched writes.
    // On Android (`sqlcipher-android`), PRAGMAs that return a result row (`journal_mode`, `busy_timeout`)
    // throw if executed via `execSQL()` (`conn.execute()`), so they MUST use `conn.query()`.
    try {
      await conn.query('PRAGMA journal_mode = WAL;', []);
    } catch (err) {
      console.warn('[MiBand Pulse Mobile] Failed to enable WAL journal mode:', err);
    }
    try {
      await conn.query('PRAGMA busy_timeout = 5000;', []);
    } catch (err) {
      console.warn('[MiBand Pulse Mobile] Failed to set busy_timeout:', err);
    }
    try {
      await conn.execute('PRAGMA synchronous = NORMAL;', false);
    } catch (err) {
      console.warn('[MiBand Pulse Mobile] Failed to set synchronous = NORMAL:', err);
    }

    // Fast-path cold boot: skip 14+ DDL statements when schema_version is already current.
    let currentVer = 0;
    try {
      const verRes = await conn.query("SELECT value FROM kv_store WHERE key = 'schema_version'", []);
      currentVer = Number((verRes.values?.[0] as { value?: string } | undefined)?.value ?? 0);
    } catch {
      currentVer = 0;
    }

    if (!Number.isFinite(currentVer) || currentVer < TARGET_SCHEMA_VERSION) {
      await conn.execute(STANDALONE_SQLITE_SCHEMA_STATEMENTS.join('\n'));
      // On upgrades (or unversioned pre-existing DBs), add nullable v4/v5 columns to existing
      // sleep_sessions & workouts tables. MUST inspect columns via `conn.query('PRAGMA table_info(...)')`
      // (never `conn.execute()` on Android), wrapped defensively so PRAGMA quirks never block boot.
      if (!Number.isFinite(currentVer) || currentVer < TARGET_SCHEMA_VERSION) {
        try {
          const sleepInfoRes = await conn.query('PRAGMA table_info(sleep_sessions);', []);
          const existingSleepCols = new Set(
            ((sleepInfoRes.values ?? []) as Array<{ name?: string }>)
              .map((r) => r.name)
              .filter((n): n is string => typeof n === 'string'),
          );
          const sleepAdditions: Array<[string, string]> = [
            ['in_bed_start_ts', 'INTEGER'],
            ['in_bed_end_ts', 'INTEGER'],
            ['breath_rate', 'REAL'],
            ['breath_quality', 'INTEGER'],
            ['tz_offset_min', 'INTEGER'],
          ];

          const workoutInfoRes = await conn.query('PRAGMA table_info(workouts);', []);
          const existingWorkoutCols = new Set(
            ((workoutInfoRes.values ?? []) as Array<{ name?: string }>)
              .map((r) => r.name)
              .filter((n): n is string => typeof n === 'string'),
          );
          const workoutAdditions: Array<[string, string]> = [
            ['elevation_gain_m', 'REAL'],
            ['elevation_loss_m', 'REAL'],
            ['aerobic_effect', 'REAL'],
            ['anaerobic_effect', 'REAL'],
            ['recovery_time_hours', 'INTEGER'],
            ['avg_stride_cm', 'INTEGER'],
            ['avg_ground_contact_ms', 'INTEGER'],
            ['tz_offset_min', 'INTEGER'],
          ];

          const alterStmts = [
            ...(existingSleepCols.size > 0
              ? sleepAdditions
                  .filter(([col]) => !existingSleepCols.has(col))
                  .map(([col, type]) => `ALTER TABLE sleep_sessions ADD COLUMN ${col} ${type};`)
              : []),
            ...(existingWorkoutCols.size > 0
              ? workoutAdditions
                  .filter(([col]) => !existingWorkoutCols.has(col))
                  .map(([col, type]) => `ALTER TABLE workouts ADD COLUMN ${col} ${type};`)
              : []),
          ];
          if (alterStmts.length > 0) {
            await conn.execute(alterStmts.join('\n'));
          }
        } catch {
          // Fresh DBs already include all columns from CREATE TABLE IF NOT EXISTS above
        }
      }
      await conn.execute(
        [
          'CREATE INDEX IF NOT EXISTS idx_hr_date_ts ON heart_rate_samples(date, ts);',
          'CREATE INDEX IF NOT EXISTS idx_sleep_date_ts ON sleep_sessions(date, start_ts);',
          'CREATE INDEX IF NOT EXISTS idx_spo2_date_ts ON spo2_samples(date, ts);',
          'CREATE INDEX IF NOT EXISTS idx_stress_date_ts ON stress_samples(date, ts);',
          'CREATE INDEX IF NOT EXISTS idx_workouts_date_ts ON workouts(date, start_ts);',
          'CREATE INDEX IF NOT EXISTS idx_steps_date_val ON steps_hourly(date, steps);',
          'CREATE INDEX IF NOT EXISTS idx_calories_date_val ON calories_hourly(date, calories);',
          'DROP INDEX IF EXISTS idx_hr_date;',
          'DROP INDEX IF EXISTS idx_sleep_date;',
          'DROP INDEX IF EXISTS idx_spo2_date;',
          'DROP INDEX IF EXISTS idx_workouts_date;',
          'DROP INDEX IF EXISTS idx_steps_date;',
          'DROP INDEX IF EXISTS idx_calories_date;',
        ].join('\n'),
      );
      await conn.run(
        `INSERT INTO kv_store (key, value, updated_at) VALUES ('schema_version', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [String(TARGET_SCHEMA_VERSION), Math.floor(Date.now() / 1000)],
      );
    }

    this.db = conn;
  }

  private async ensureDb(): Promise<SQLiteDBConnection> {
    await this.init();
    if (!this.db) {
      throw new Error('SQLite database failed to initialize.');
    }
    return this.db;
  }

  private async getKv(key: string): Promise<string | null> {
    const db = await this.ensureDb();
    const res = await db.query('SELECT value FROM kv_store WHERE key = ?', [key]);
    const row = res.values?.[0] as { value?: string } | undefined;
    return row?.value ?? null;
  }

  private async setKv(key: string, value: string): Promise<void> {
    const db = await this.ensureDb();
    await db.run(
      `INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, Math.floor(Date.now() / 1000)],
    );
  }

  async getUserProfile(): Promise<UserProfileSettings> {
    const raw = await this.getKv('user_profile');
    if (!raw) return { ...DEFAULT_USER_PROFILE };
    try {
      return { ...DEFAULT_USER_PROFILE, ...(JSON.parse(raw) as Partial<UserProfileSettings>) };
    } catch {
      return { ...DEFAULT_USER_PROFILE };
    }
  }

  private profileWriteChain: Promise<unknown> = Promise.resolve();

  async saveUserProfile(partial: Partial<UserProfileSettings>): Promise<UserProfileSettings> {
    const next = this.profileWriteChain.then(
      async () => {
        const current = await this.getUserProfile();
        const updated = normalizeUserProfilePatch(current, partial);
        await this.setKv('user_profile', JSON.stringify(updated));
        return updated;
      },
      async () => {
        const current = await this.getUserProfile();
        const updated = normalizeUserProfilePatch(current, partial);
        await this.setKv('user_profile', JSON.stringify(updated));
        return updated;
      },
    );
    this.profileWriteChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async getSyncStatus(): Promise<SyncStatusInfo> {
    const raw = await this.getKv('sync_status');
    if (!raw) return { ...EMPTY_SYNC_STATUS };
    try {
      return JSON.parse(raw) as SyncStatusInfo;
    } catch {
      return { ...EMPTY_SYNC_STATUS };
    }
  }

  async saveSyncStatus(status: SyncStatusInfo): Promise<void> {
    await this.setKv('sync_status', JSON.stringify(status));
  }

  async getLastMiUserId(): Promise<string | null> {
    return this.getKv('last_mi_user_id');
  }

  async setLastMiUserId(userId: string | null): Promise<void> {
    if (!userId) {
      const db = await this.ensureDb();
      await db.run("DELETE FROM kv_store WHERE key = 'last_mi_user_id'", []);
      return;
    }
    await this.setKv('last_mi_user_id', userId);
  }

  async getLatestHeartRateTimestamp(): Promise<number | null> {
    const db = await this.ensureDb();
    const res = await db.query('SELECT MAX(ts) AS max_ts FROM heart_rate_samples', []);
    const row = res.values?.[0] as { max_ts?: number | null } | undefined;
    return row?.max_ts != null ? Number(row.max_ts) : null;
  }

  async upsertBatch(
    batch: ParsedSyncBatch,
    timeZone: string,
    shouldCancel?: () => boolean,
  ): Promise<SyncResult> {
    const db = await this.ensureDb();
    const allStatements: capSQLiteSet[] = [
      ...buildMultiRowUpsertStatements(
        'INSERT INTO heart_rate_samples (ts, date, bpm, source) VALUES',
        'ON CONFLICT(ts) DO UPDATE SET date = excluded.date, bpm = excluded.bpm, source = excluded.source',
        4,
        batch.heartRate.map((s) => [
          s.timestamp,
          formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
          s.bpm,
          s.source ?? 'heart_rate',
        ]),
      ),
      ...buildMultiRowUpsertStatements(
        'INSERT INTO resting_hr_daily (date, ts, bpm) VALUES',
        'ON CONFLICT(date) DO UPDATE SET ts = excluded.ts, bpm = excluded.bpm',
        3,
        batch.restingHr.map((s) => [s.date, s.timestamp, s.bpm]),
      ),
      ...buildMultiRowUpsertStatements(
        `INSERT INTO sleep_sessions (
           start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
           efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr,
           in_bed_start_ts, in_bed_end_ts, breath_rate, breath_quality, tz_offset_min
         ) VALUES`,
        `ON CONFLICT(start_ts) DO UPDATE SET
           end_ts = excluded.end_ts,
           date = CASE WHEN excluded.tz_offset_min IS NOT NULL OR sleep_sessions.tz_offset_min IS NULL THEN excluded.date ELSE sleep_sessions.date END,
           duration_min = excluded.duration_min,
           deep_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 THEN excluded.deep_min ELSE sleep_sessions.deep_min END,
           light_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 THEN excluded.light_min ELSE sleep_sessions.light_min END,
           rem_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 THEN excluded.rem_min ELSE sleep_sessions.rem_min END,
           awake_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 THEN excluded.awake_min ELSE sleep_sessions.awake_min END,
           efficiency = CASE WHEN excluded.efficiency > 0 THEN excluded.efficiency ELSE sleep_sessions.efficiency END,
           stages_json = CASE WHEN excluded.stages_json != '[]' THEN excluded.stages_json ELSE sleep_sessions.stages_json END,
           avg_hrv = COALESCE(excluded.avg_hrv, sleep_sessions.avg_hrv),
           min_hrv = COALESCE(excluded.min_hrv, sleep_sessions.min_hrv),
           max_hrv = COALESCE(excluded.max_hrv, sleep_sessions.max_hrv),
           hrv_ts = COALESCE(excluded.hrv_ts, sleep_sessions.hrv_ts),
           avg_hr = COALESCE(excluded.avg_hr, sleep_sessions.avg_hr),
           in_bed_start_ts = COALESCE(excluded.in_bed_start_ts, sleep_sessions.in_bed_start_ts),
           in_bed_end_ts = COALESCE(excluded.in_bed_end_ts, sleep_sessions.in_bed_end_ts),
           breath_rate = COALESCE(excluded.breath_rate, sleep_sessions.breath_rate),
           breath_quality = COALESCE(excluded.breath_quality, sleep_sessions.breath_quality),
           tz_offset_min = COALESCE(excluded.tz_offset_min, sleep_sessions.tz_offset_min)`,
        20,
        batch.sleep.map((s) => [
          s.startTime,
          s.endTime,
          formatDateWithTzOffset(s.endTime, s.tzOffsetMin, timeZone),
          s.durationMin,
          s.deepMin,
          s.lightMin,
          s.remMin,
          s.awakeMin,
          s.efficiency,
          JSON.stringify(s.stages),
          s.avgHrvMs,
          s.minHrvMs,
          s.maxHrvMs,
          s.hrvAnalysisTimeSec,
          s.avgHr,
          s.inBedStartTs ?? null,
          s.inBedEndTs ?? null,
          s.breathRate ?? null,
          s.breathQuality ?? null,
          s.tzOffsetMin ?? null,
        ]),
      ),
      ...buildMultiRowUpsertStatements(
        'INSERT INTO spo2_samples (ts, date, value) VALUES',
        'ON CONFLICT(ts) DO UPDATE SET date = excluded.date, value = excluded.value',
        3,
        batch.spo2.map((s) => [
          s.timestamp,
          formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
          s.value,
        ]),
      ),
      ...buildMultiRowUpsertStatements(
        'INSERT INTO stress_samples (ts, date, value, source) VALUES',
        'ON CONFLICT(ts) DO UPDATE SET date = excluded.date, value = excluded.value, source = excluded.source',
        4,
        (batch.stress ?? []).map((s) => [
          s.timestamp,
          formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
          s.value,
          s.source ?? 'stress',
        ]),
      ),
      ...buildMultiRowUpsertStatements(
        'INSERT INTO steps_hourly (ts, date, steps) VALUES',
        'ON CONFLICT(ts) DO UPDATE SET date = excluded.date, steps = CASE WHEN excluded.steps > 0 THEN excluded.steps ELSE steps_hourly.steps END',
        3,
        batch.steps.map((r) => [
          r.timestamp,
          formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
          r.steps,
        ]),
      ),
      ...buildMultiRowUpsertStatements(
        'INSERT INTO calories_hourly (ts, date, calories) VALUES',
        'ON CONFLICT(ts) DO UPDATE SET date = excluded.date, calories = CASE WHEN excluded.calories > 0 THEN excluded.calories ELSE calories_hourly.calories END',
        3,
        batch.calories.map((r) => [
          r.timestamp,
          formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
          r.calories,
        ]),
      ),
      ...buildMultiRowUpsertStatements(
        `INSERT INTO workouts (
           start_ts, end_ts, date, sport_key, category, sport_type,
           duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
           avg_pace, max_speed, steps, avg_cadence, zones_json,
           elevation_gain_m, elevation_loss_m, aerobic_effect, anaerobic_effect,
           recovery_time_hours, avg_stride_cm, avg_ground_contact_ms, tz_offset_min
         ) VALUES`,
        `ON CONFLICT(start_ts, sport_key) DO UPDATE SET
           end_ts = excluded.end_ts,
           date = CASE WHEN excluded.tz_offset_min IS NOT NULL OR workouts.tz_offset_min IS NULL THEN excluded.date ELSE workouts.date END,
           category = excluded.category,
           sport_type = excluded.sport_type, duration_sec = excluded.duration_sec,
           distance_m = excluded.distance_m, calories = excluded.calories, avg_hr = excluded.avg_hr,
           max_hr = excluded.max_hr, min_hr = excluded.min_hr, avg_pace = excluded.avg_pace,
           max_speed = excluded.max_speed, steps = excluded.steps, avg_cadence = excluded.avg_cadence,
           zones_json = excluded.zones_json,
           elevation_gain_m = COALESCE(excluded.elevation_gain_m, workouts.elevation_gain_m),
           elevation_loss_m = COALESCE(excluded.elevation_loss_m, workouts.elevation_loss_m),
           aerobic_effect = COALESCE(excluded.aerobic_effect, workouts.aerobic_effect),
           anaerobic_effect = COALESCE(excluded.anaerobic_effect, workouts.anaerobic_effect),
           recovery_time_hours = COALESCE(excluded.recovery_time_hours, workouts.recovery_time_hours),
           avg_stride_cm = COALESCE(excluded.avg_stride_cm, workouts.avg_stride_cm),
           avg_ground_contact_ms = COALESCE(excluded.avg_ground_contact_ms, workouts.avg_ground_contact_ms),
           tz_offset_min = COALESCE(excluded.tz_offset_min, workouts.tz_offset_min)`,
        25,
        batch.workouts.map((w) => [
          w.startTime,
          w.endTime,
          formatDateWithTzOffset(w.startTime, w.tzOffsetMin, timeZone),
          w.sportKey,
          w.category,
          w.sportType,
          w.durationSec,
          w.distanceM,
          w.calories,
          w.avgHr,
          w.maxHr,
          w.minHr,
          w.avgPaceSecPerKm,
          w.maxSpeedKmh,
          w.steps,
          w.avgCadence,
          JSON.stringify(w.zonesSec),
          w.elevationGainM ?? null,
          w.elevationLossM ?? null,
          w.aerobicEffect ?? null,
          w.anaerobicEffect ?? null,
          w.recoveryTimeHours ?? null,
          w.avgStrideCm ?? null,
          w.avgGroundContactMs ?? null,
          w.tzOffsetMin ?? null,
        ]),
      ),
    ];

    const completed = await runBatchedStatements(db, allStatements, shouldCancel);
    if (!completed) {
      return {
        heartRate: 0,
        restingHr: 0,
        sleep: 0,
        spo2: 0,
        steps: 0,
        calories: 0,
        workouts: 0,
        stress: 0,
        hrvSessionsFound: 0,
      };
    }

    return {
      heartRate: batch.heartRate.length,
      restingHr: batch.restingHr.length,
      sleep: batch.sleep.length,
      spo2: batch.spo2.length,
      steps: batch.steps.length,
      calories: batch.calories.length,
      workouts: batch.workouts.length,
      stress: batch.stress?.length ?? 0,
      hrvSessionsFound: batch.sleep.filter((s) => s.avgHrvMs != null).length,
    };
  }

  async pruneOldData(timeZone: string, retentionDays = SAMPLE_RETENTION_DAYS): Promise<void> {
    const db = await this.ensureDb();
    const today = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
    const sampleCutoff = shiftIsoDate(today, -Math.max(120, retentionDays));
    const dailyCutoff = shiftIsoDate(today, -Math.max(DAILY_RETENTION_DAYS, retentionDays));
    const statements: capSQLiteSet[] = [
      { statement: 'DELETE FROM heart_rate_samples WHERE date < ?', values: [sampleCutoff] },
      { statement: 'DELETE FROM spo2_samples WHERE date < ?', values: [sampleCutoff] },
      { statement: 'DELETE FROM stress_samples WHERE date < ?', values: [sampleCutoff] },
      { statement: 'DELETE FROM resting_hr_daily WHERE date < ?', values: [dailyCutoff] },
      { statement: 'DELETE FROM sleep_sessions WHERE date < ?', values: [dailyCutoff] },
      { statement: 'DELETE FROM steps_hourly WHERE date < ?', values: [dailyCutoff] },
      { statement: 'DELETE FROM calories_hourly WHERE date < ?', values: [dailyCutoff] },
      { statement: 'DELETE FROM workouts WHERE date < ?', values: [dailyCutoff] },
    ];
    await db.executeSet(statements, true);
  }

  async clearHealthMetrics(): Promise<void> {
    const db = await this.ensureDb();
    const statements: capSQLiteSet[] = [
      { statement: 'DELETE FROM heart_rate_samples', values: [] },
      { statement: 'DELETE FROM resting_hr_daily', values: [] },
      { statement: 'DELETE FROM sleep_sessions', values: [] },
      { statement: 'DELETE FROM spo2_samples', values: [] },
      { statement: 'DELETE FROM stress_samples', values: [] },
      { statement: 'DELETE FROM steps_hourly', values: [] },
      { statement: 'DELETE FROM calories_hourly', values: [] },
      { statement: 'DELETE FROM workouts', values: [] },
      {
        statement: `INSERT INTO kv_store (key, value, updated_at) VALUES ('sync_status', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        values: [JSON.stringify({ ...EMPTY_SYNC_STATUS }), Math.floor(Date.now() / 1000)],
      },
    ];
    await db.executeSet(statements, true);
  }

  async getHeartRateByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, HeartRateSample[]>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT ts, date, bpm, source FROM heart_rate_samples WHERE date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      [startDate, endDate],
    );
    const map = new Map<string, HeartRateSample[]>();
    for (const r of (res.values ?? []) as Array<{
      ts: number;
      date: string;
      bpm: number;
      source: string;
    }>) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ timestamp: r.ts, bpm: r.bpm, source: r.source });
    }
    return map;
  }

  async getRestingHrRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, bpm FROM resting_hr_daily WHERE date >= ? AND date <= ?',
      [startDate, endDate],
    );
    const map = new Map<string, number>();
    for (const r of (res.values ?? []) as Array<{ date: string; bpm: number }>) {
      map.set(r.date, r.bpm);
    }
    return map;
  }

  async getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<StoredSleepRow[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      `SELECT start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
              efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr,
              in_bed_start_ts, in_bed_end_ts, breath_rate, breath_quality, tz_offset_min
       FROM sleep_sessions WHERE date >= ? AND date <= ? ORDER BY date ASC, start_ts ASC`,
      [startDate, endDate],
    );
    return ((res.values ?? []) as Array<{
      start_ts: number;
      end_ts: number;
      date: string;
      duration_min: number;
      deep_min: number;
      light_min: number;
      rem_min: number;
      awake_min: number;
      efficiency: number;
      stages_json: string;
      avg_hrv: number | null;
      min_hrv: number | null;
      max_hrv: number | null;
      hrv_ts: number | null;
      avg_hr: number | null;
      in_bed_start_ts: number | null;
      in_bed_end_ts: number | null;
      breath_rate: number | null;
      breath_quality: number | null;
      tz_offset_min: number | null;
    }>).map((r) => ({
      startTime: r.start_ts,
      endTime: r.end_ts,
      date: r.date,
      durationMin: r.duration_min,
      deepMin: r.deep_min,
      lightMin: r.light_min,
      remMin: r.rem_min,
      awakeMin: r.awake_min,
      efficiency: r.efficiency,
      stages: (() => {
        try {
          const parsed = JSON.parse(r.stages_json || '[]');
          return Array.isArray(parsed) ? (parsed as SleepStage[]) : [];
        } catch {
          return [];
        }
      })(),
      avgHrvMs: r.avg_hrv,
      minHrvMs: r.min_hrv,
      maxHrvMs: r.max_hrv,
      hrvAnalysisTimeSec: r.hrv_ts,
      avgHr: r.avg_hr,
      inBedStartTs: r.in_bed_start_ts,
      inBedEndTs: r.in_bed_end_ts,
      breathRate: r.breath_rate,
      breathQuality: r.breath_quality,
      tzOffsetMin: r.tz_offset_min,
    }));
  }

  async getSpO2ByDateRange(startDate: string, endDate: string): Promise<Map<string, number[]>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, value FROM spo2_samples WHERE date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      [startDate, endDate],
    );
    const map = new Map<string, number[]>();
    for (const r of (res.values ?? []) as Array<{ date: string; value: number }>) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push(r.value);
    }
    return map;
  }

  async getSpO2SamplesByTimestampRange(startTs: number, endTs: number): Promise<number[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT value FROM spo2_samples WHERE ts >= ? AND ts <= ? ORDER BY ts ASC',
      [Math.floor(startTs), Math.floor(endTs)],
    );
    return ((res.values ?? []) as Array<{ value: number }>).map((r) => r.value);
  }

  async getSpO2SamplesWithTimestampsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<SpO2Sample[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT ts, value FROM spo2_samples WHERE date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      [startDate, endDate],
    );
    const samples = ((res.values ?? []) as Array<{ ts: number; value: number }>).map((r) => ({
      timestamp: r.ts,
      value: r.value,
    }));
    for (let i = 1; i < samples.length; i++) {
      if (samples[i].timestamp < samples[i - 1].timestamp) {
        samples.sort((a, b) => a.timestamp - b.timestamp);
        break;
      }
    }
    return samples;
  }

  async getStressByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, StressSample[]>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT ts, date, value, source FROM stress_samples WHERE date >= ? AND date <= ? ORDER BY date ASC, ts ASC',
      [startDate, endDate],
    );
    const map = new Map<string, StressSample[]>();
    for (const r of (res.values ?? []) as Array<{
      ts: number;
      date: string;
      value: number;
      source: string;
    }>) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ timestamp: r.ts, value: r.value, source: r.source });
    }
    return map;
  }

  async getStepsByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, SUM(steps) as total FROM steps_hourly WHERE date >= ? AND date <= ? GROUP BY date',
      [startDate, endDate],
    );
    const map = new Map<string, number>();
    for (const r of (res.values ?? []) as Array<{ date: string; total: number }>) {
      map.set(r.date, Number(r.total ?? 0));
    }
    return map;
  }

  async getHourlyStepsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, Array<{ ts: number; steps: number }>>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, ts, steps FROM steps_hourly WHERE date >= ? AND date <= ? AND steps > 0 ORDER BY ts ASC',
      [startDate, endDate],
    );
    const map = new Map<string, Array<{ ts: number; steps: number }>>();
    for (const r of (res.values ?? []) as Array<{ date: string; ts: number; steps: number }>) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ ts: Number(r.ts), steps: Number(r.steps) });
    }
    return map;
  }

  async getCaloriesByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, SUM(calories) as total FROM calories_hourly WHERE date >= ? AND date <= ? GROUP BY date',
      [startDate, endDate],
    );
    const map = new Map<string, number>();
    for (const r of (res.values ?? []) as Array<{ date: string; total: number }>) {
      map.set(r.date, Number(r.total ?? 0));
    }
    return map;
  }

  async getWorkoutsByDateRange(startDate: string, endDate: string): Promise<StoredWorkoutRow[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      `SELECT start_ts, end_ts, date, sport_key, category, sport_type,
              duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
              avg_pace, max_speed, steps, avg_cadence, zones_json,
              elevation_gain_m, elevation_loss_m, aerobic_effect, anaerobic_effect,
              recovery_time_hours, avg_stride_cm, avg_ground_contact_ms, tz_offset_min
       FROM workouts WHERE date >= ? AND date <= ? ORDER BY date DESC, start_ts DESC`,
      [startDate, endDate],
    );
    return ((res.values ?? []) as Array<{
      start_ts: number;
      end_ts: number;
      date: string;
      sport_key: string;
      category: string;
      sport_type: number | null;
      duration_sec: number;
      distance_m: number | null;
      calories: number | null;
      avg_hr: number | null;
      max_hr: number | null;
      min_hr: number | null;
      avg_pace: number | null;
      max_speed: number | null;
      steps: number | null;
      avg_cadence: number | null;
      zones_json: string;
      elevation_gain_m: number | null;
      elevation_loss_m: number | null;
      aerobic_effect: number | null;
      anaerobic_effect: number | null;
      recovery_time_hours: number | null;
      avg_stride_cm: number | null;
      avg_ground_contact_ms: number | null;
      tz_offset_min: number | null;
    }>).map((r) => ({
      startTime: r.start_ts,
      endTime: r.end_ts,
      date: r.date,
      sportKey: r.sport_key,
      category: r.category,
      sportType: r.sport_type,
      durationSec: r.duration_sec,
      distanceM: r.distance_m,
      calories: r.calories,
      avgHr: r.avg_hr,
      maxHr: r.max_hr,
      minHr: r.min_hr,
      avgPaceSecPerKm: r.avg_pace,
      maxSpeedKmh: r.max_speed,
      steps: r.steps,
      avgCadence: r.avg_cadence,
      zonesSec: (() => {
        try {
          const parsed = JSON.parse(r.zones_json || '{}') as Partial<WorkoutHrZonesSec>;
          return {
            warmup: Number(parsed?.warmup ?? 0) || 0,
            fatBurn: Number(parsed?.fatBurn ?? 0) || 0,
            aerobic: Number(parsed?.aerobic ?? 0) || 0,
            anaerobic: Number(parsed?.anaerobic ?? 0) || 0,
            extreme: Number(parsed?.extreme ?? 0) || 0,
          };
        } catch {
          return { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 };
        }
      })(),
      elevationGainM: r.elevation_gain_m,
      elevationLossM: r.elevation_loss_m,
      aerobicEffect: r.aerobic_effect,
      anaerobicEffect: r.anaerobic_effect,
      recoveryTimeHours: r.recovery_time_hours,
      avgStrideCm: r.avg_stride_cm,
      avgGroundContactMs: r.avg_ground_contact_ms,
      tzOffsetMin: r.tz_offset_min,
    }));
  }
}

/**
 * Lightweight in-memory store used for non-native browser preview and automated tests.
 */
export class InMemoryHealthStore implements MobileHealthStore {
  private profile: UserProfileSettings = { ...DEFAULT_USER_PROFILE };
  private syncStatus: SyncStatusInfo = { ...EMPTY_SYNC_STATUS };
  private lastMiUserId: string | null = null;
  private readonly hr = new Map<number, { date: string; sample: HeartRateSample }>();
  private readonly rhr = new Map<string, { ts: number; bpm: number }>();
  private readonly sleep = new Map<number, StoredSleepRow>();
  private readonly spo2 = new Map<number, { date: string; value: number }>();
  private readonly stress = new Map<number, { date: string; sample: StressSample }>();
  private readonly steps = new Map<number, { date: string; steps: number }>();
  private readonly calories = new Map<number, { date: string; calories: number }>();
  private readonly workouts = new Map<string, StoredWorkoutRow>();

  async init(): Promise<void> {}

  async getUserProfile(): Promise<UserProfileSettings> {
    return { ...this.profile };
  }

  async saveUserProfile(partial: Partial<UserProfileSettings>): Promise<UserProfileSettings> {
    this.profile = normalizeUserProfilePatch(this.profile, partial);
    return { ...this.profile };
  }

  async getSyncStatus(): Promise<SyncStatusInfo> {
    return { ...this.syncStatus };
  }

  async saveSyncStatus(status: SyncStatusInfo): Promise<void> {
    this.syncStatus = { ...status };
  }

  async getLastMiUserId(): Promise<string | null> {
    return this.lastMiUserId;
  }

  async setLastMiUserId(userId: string | null): Promise<void> {
    this.lastMiUserId = userId;
  }

  async getLatestHeartRateTimestamp(): Promise<number | null> {
    let maxTs: number | null = null;
    for (const ts of this.hr.keys()) {
      if (maxTs == null || ts > maxTs) maxTs = ts;
    }
    return maxTs;
  }

  async upsertBatch(
    batch: ParsedSyncBatch,
    timeZone: string,
    shouldCancel?: () => boolean,
  ): Promise<SyncResult> {
    if (shouldCancel?.()) {
      return {
        heartRate: 0,
        restingHr: 0,
        sleep: 0,
        spo2: 0,
        steps: 0,
        calories: 0,
        workouts: 0,
        stress: 0,
        hrvSessionsFound: 0,
      };
    }
    for (const s of batch.heartRate) {
      this.hr.set(s.timestamp, {
        date: formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
        sample: { ...s },
      });
    }
    for (const s of batch.restingHr) {
      this.rhr.set(s.date, { ts: s.timestamp, bpm: s.bpm });
    }
    for (const s of batch.sleep) {
      const existing = this.sleep.get(s.startTime);
      const hasStages = s.deepMin + s.lightMin + s.remMin > 0;
      const mergedTzOffsetMin = s.tzOffsetMin ?? existing?.tzOffsetMin ?? null;
      this.sleep.set(s.startTime, {
        startTime: s.startTime,
        endTime: s.endTime,
        date: formatDateWithTzOffset(s.endTime, mergedTzOffsetMin, timeZone),
        durationMin: s.durationMin > 0 ? s.durationMin : (existing?.durationMin ?? 0),
        deepMin: hasStages ? s.deepMin : (existing?.deepMin ?? 0),
        lightMin: hasStages ? s.lightMin : (existing?.lightMin ?? 0),
        remMin: hasStages ? s.remMin : (existing?.remMin ?? 0),
        awakeMin: hasStages ? s.awakeMin : (existing?.awakeMin ?? s.awakeMin),
        efficiency: s.efficiency > 0 ? s.efficiency : (existing?.efficiency ?? 0),
        stages: s.stages.length > 0 ? s.stages : (existing?.stages ?? []),
        avgHrvMs: s.avgHrvMs ?? existing?.avgHrvMs ?? null,
        minHrvMs: s.minHrvMs ?? existing?.minHrvMs ?? null,
        maxHrvMs: s.maxHrvMs ?? existing?.maxHrvMs ?? null,
        hrvAnalysisTimeSec: s.hrvAnalysisTimeSec ?? existing?.hrvAnalysisTimeSec ?? null,
        avgHr: s.avgHr ?? existing?.avgHr ?? null,
        inBedStartTs: s.inBedStartTs ?? existing?.inBedStartTs ?? null,
        inBedEndTs: s.inBedEndTs ?? existing?.inBedEndTs ?? null,
        breathRate: s.breathRate ?? existing?.breathRate ?? null,
        breathQuality: s.breathQuality ?? existing?.breathQuality ?? null,
        tzOffsetMin: mergedTzOffsetMin,
      });
    }
    for (const s of batch.spo2) {
      this.spo2.set(s.timestamp, {
        date: formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
        value: s.value,
      });
    }
    for (const s of batch.stress ?? []) {
      this.stress.set(s.timestamp, {
        date: formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
        sample: { ...s },
      });
    }
    for (const r of batch.steps) {
      const prev = this.steps.get(r.timestamp)?.steps ?? 0;
      this.steps.set(r.timestamp, {
        date: formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
        steps: r.steps > 0 ? r.steps : prev,
      });
    }
    for (const r of batch.calories) {
      const prev = this.calories.get(r.timestamp)?.calories ?? 0;
      this.calories.set(r.timestamp, {
        date: formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
        calories: r.calories > 0 ? r.calories : prev,
      });
    }
    for (const w of batch.workouts) {
      const key = `${w.startTime}:${w.sportKey}`;
      const existing = this.workouts.get(key);
      const mergedTzOffsetMin = w.tzOffsetMin ?? existing?.tzOffsetMin ?? null;
      this.workouts.set(key, {
        ...w,
        date: formatDateWithTzOffset(w.startTime, mergedTzOffsetMin, timeZone),
        elevationGainM: w.elevationGainM ?? existing?.elevationGainM ?? null,
        elevationLossM: w.elevationLossM ?? existing?.elevationLossM ?? null,
        aerobicEffect: w.aerobicEffect ?? existing?.aerobicEffect ?? null,
        anaerobicEffect: w.anaerobicEffect ?? existing?.anaerobicEffect ?? null,
        recoveryTimeHours: w.recoveryTimeHours ?? existing?.recoveryTimeHours ?? null,
        avgStrideCm: w.avgStrideCm ?? existing?.avgStrideCm ?? null,
        avgGroundContactMs: w.avgGroundContactMs ?? existing?.avgGroundContactMs ?? null,
        tzOffsetMin: mergedTzOffsetMin,
      });
    }

    return {
      heartRate: batch.heartRate.length,
      restingHr: batch.restingHr.length,
      sleep: batch.sleep.length,
      spo2: batch.spo2.length,
      steps: batch.steps.length,
      calories: batch.calories.length,
      workouts: batch.workouts.length,
      stress: batch.stress?.length ?? 0,
      hrvSessionsFound: batch.sleep.filter((s) => s.avgHrvMs != null).length,
    };
  }

  async pruneOldData(timeZone: string, retentionDays = SAMPLE_RETENTION_DAYS): Promise<void> {
    const today = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
    const sampleCutoff = shiftIsoDate(today, -Math.max(120, retentionDays));
    const dailyCutoff = shiftIsoDate(today, -Math.max(DAILY_RETENTION_DAYS, retentionDays));
    for (const [k, v] of this.hr.entries()) if (v.date < sampleCutoff) this.hr.delete(k);
    for (const [k, v] of this.spo2.entries()) if (v.date < sampleCutoff) this.spo2.delete(k);
    for (const [k, v] of this.stress.entries()) if (v.date < sampleCutoff) this.stress.delete(k);
    for (const [k] of this.rhr.entries()) if (k < dailyCutoff) this.rhr.delete(k);
    for (const [k, v] of this.sleep.entries()) if (v.date < dailyCutoff) this.sleep.delete(k);
    for (const [k, v] of this.steps.entries()) if (v.date < dailyCutoff) this.steps.delete(k);
    for (const [k, v] of this.calories.entries()) if (v.date < dailyCutoff) this.calories.delete(k);
    for (const [k, v] of this.workouts.entries()) if (v.date < dailyCutoff) this.workouts.delete(k);
  }

  async clearHealthMetrics(): Promise<void> {
    this.hr.clear();
    this.rhr.clear();
    this.sleep.clear();
    this.spo2.clear();
    this.stress.clear();
    this.steps.clear();
    this.calories.clear();
    this.workouts.clear();
    this.syncStatus = { ...EMPTY_SYNC_STATUS };
  }

  async getHeartRateByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, HeartRateSample[]>> {
    const map = new Map<string, HeartRateSample[]>();
    const rows = [...this.hr.values()]
      .filter((r) => r.date >= startDate && r.date <= endDate)
      .sort((a, b) => a.sample.timestamp - b.sample.timestamp);
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push(r.sample);
    }
    return map;
  }

  async getRestingHrRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const [d, v] of this.rhr.entries()) {
      if (d >= startDate && d <= endDate) map.set(d, v.bpm);
    }
    return map;
  }

  async getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<StoredSleepRow[]> {
    return [...this.sleep.values()]
      .filter((s) => s.date >= startDate && s.date <= endDate)
      .sort((a, b) => a.startTime - b.startTime);
  }

  async getSpO2ByDateRange(startDate: string, endDate: string): Promise<Map<string, number[]>> {
    const map = new Map<string, number[]>();
    const rows = [...this.spo2.entries()]
      .filter(([, v]) => v.date >= startDate && v.date <= endDate)
      .sort(([a], [b]) => a - b);
    for (const [, v] of rows) {
      let arr = map.get(v.date);
      if (!arr) {
        arr = [];
        map.set(v.date, arr);
      }
      arr.push(v.value);
    }
    return map;
  }

  async getSpO2SamplesByTimestampRange(startTs: number, endTs: number): Promise<number[]> {
    return [...this.spo2.entries()]
      .filter(([ts]) => ts >= Math.floor(startTs) && ts <= Math.floor(endTs))
      .sort(([a], [b]) => a - b)
      .map(([, v]) => v.value);
  }

  async getSpO2SamplesWithTimestampsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<SpO2Sample[]> {
    return [...this.spo2.entries()]
      .filter(([, v]) => v.date >= startDate && v.date <= endDate)
      .sort(([a], [b]) => a - b)
      .map(([ts, v]) => ({ timestamp: ts, value: v.value }));
  }

  async getStressByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, StressSample[]>> {
    const map = new Map<string, StressSample[]>();
    const rows = [...this.stress.values()]
      .filter((r) => r.date >= startDate && r.date <= endDate)
      .sort((a, b) => a.sample.timestamp - b.sample.timestamp);
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push(r.sample);
    }
    return map;
  }

  async getStepsByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const v of this.steps.values()) {
      if (v.date >= startDate && v.date <= endDate) {
        map.set(v.date, (map.get(v.date) ?? 0) + v.steps);
      }
    }
    return map;
  }

  async getHourlyStepsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, Array<{ ts: number; steps: number }>>> {
    const map = new Map<string, Array<{ ts: number; steps: number }>>();
    const entries = [...this.steps.entries()]
      .filter(([, v]) => v.date >= startDate && v.date <= endDate && v.steps > 0)
      .sort(([a], [b]) => a - b);
    for (const [ts, v] of entries) {
      let arr = map.get(v.date);
      if (!arr) {
        arr = [];
        map.set(v.date, arr);
      }
      arr.push({ ts, steps: v.steps });
    }
    return map;
  }

  async getCaloriesByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const v of this.calories.values()) {
      if (v.date >= startDate && v.date <= endDate) {
        map.set(v.date, (map.get(v.date) ?? 0) + v.calories);
      }
    }
    return map;
  }

  async getWorkoutsByDateRange(startDate: string, endDate: string): Promise<StoredWorkoutRow[]> {
    return [...this.workouts.values()]
      .filter((w) => w.date >= startDate && w.date <= endDate)
      .sort((a, b) => b.startTime - a.startTime);
  }
}

export function createDefaultHealthStore(): MobileHealthStore {
  return Capacitor.isNativePlatform()
    ? new CapacitorSqliteHealthStore()
    : new InMemoryHealthStore();
}
