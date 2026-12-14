import { DatabaseSync } from 'node:sqlite';
import {
  buildLegacyDropIndexStatements,
  buildMetricSchemaStatements,
  DEFAULT_USER_ID,
  SCHEMA_VERSION,
  SLEEP_COLUMN_ADDITIONS,
  WORKOUT_COLUMN_ADDITIONS,
} from '@miband-pulse/core';

const SERVER_METRIC_DDL = buildMetricSchemaStatements({ multiUser: true });
const SERVER_LEGACY_DROP_INDEXES = buildLegacyDropIndexStatements({ multiUser: true });

function migrateLegacyV1ToMultiUser(db: DatabaseSync, setKv: (k: string, v: string) => void): void {
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN;');
  try {
    db.exec(`
      CREATE TABLE heart_rate_samples_v2 (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        bpm INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'heart_rate',
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO heart_rate_samples_v2 (user_id, ts, date, bpm, source)
      SELECT 'default', ts, date, bpm, source FROM heart_rate_samples;
      DROP TABLE heart_rate_samples;
      ALTER TABLE heart_rate_samples_v2 RENAME TO heart_rate_samples;
      CREATE INDEX idx_hr_user_date ON heart_rate_samples(user_id, date);

      CREATE TABLE resting_hr_daily_v2 (
        user_id TEXT NOT NULL DEFAULT 'default',
        date TEXT NOT NULL,
        ts INTEGER NOT NULL,
        bpm INTEGER NOT NULL,
        PRIMARY KEY (user_id, date),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO resting_hr_daily_v2 (user_id, date, ts, bpm)
      SELECT 'default', date, ts, bpm FROM resting_hr_daily;
      DROP TABLE resting_hr_daily;
      ALTER TABLE resting_hr_daily_v2 RENAME TO resting_hr_daily;

      CREATE TABLE sleep_sessions_v2 (
        user_id TEXT NOT NULL DEFAULT 'default',
        start_ts INTEGER NOT NULL,
        end_ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        duration_min INTEGER NOT NULL,
        deep_min INTEGER NOT NULL,
        light_min INTEGER NOT NULL,
        rem_min INTEGER NOT NULL,
        awake_min INTEGER NOT NULL,
        efficiency INTEGER NOT NULL,
        stages_json TEXT NOT NULL,
        avg_hrv REAL,
        min_hrv REAL,
        max_hrv REAL,
        hrv_ts INTEGER,
        avg_hr INTEGER,
        PRIMARY KEY (user_id, start_ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO sleep_sessions_v2 (
        user_id, start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
        efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
      )
      SELECT 'default', start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
        efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
      FROM sleep_sessions;
      DROP TABLE sleep_sessions;
      ALTER TABLE sleep_sessions_v2 RENAME TO sleep_sessions;
      CREATE INDEX idx_sleep_user_date ON sleep_sessions(user_id, date);

      CREATE TABLE spo2_samples_v2 (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        value INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO spo2_samples_v2 (user_id, ts, date, value)
      SELECT 'default', ts, date, value FROM spo2_samples;
      DROP TABLE spo2_samples;
      ALTER TABLE spo2_samples_v2 RENAME TO spo2_samples;
      CREATE INDEX idx_spo2_user_date ON spo2_samples(user_id, date);

      CREATE TABLE steps_hourly_v2 (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        steps INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO steps_hourly_v2 (user_id, ts, date, steps)
      SELECT 'default', ts, date, steps FROM steps_hourly;
      DROP TABLE steps_hourly;
      ALTER TABLE steps_hourly_v2 RENAME TO steps_hourly;
      CREATE INDEX idx_steps_user_date ON steps_hourly(user_id, date);

      INSERT OR IGNORE INTO user_kv (user_id, key, value, updated_at)
      SELECT 'default', key, value, updated_at FROM kv_store
      WHERE key IN ('mi_credentials', 'mi_device_id', 'user_profile', 'sync_status');

      DELETE FROM kv_store
      WHERE key IN ('mi_credentials', 'mi_device_id', 'user_profile', 'sync_status');
    `);
    setKv('schema_version', '2');
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function runServerMigrations(
  db: DatabaseSync,
  getKv: (key: string) => string | null,
  setKv: (key: string, value: string) => void,
): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv_store (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'member',
      created_at INTEGER NOT NULL
    );
  `);

  // Ensure default admin account always exists for backward-compatible upgrades
  db.prepare(
    `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role, created_at)
     VALUES (?, 'admin', 'Admin', NULL, 'admin', ?)`,
  ).run(DEFAULT_USER_ID, Math.floor(Date.now() / 1000));

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_kv (
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    DROP INDEX IF EXISTS idx_user_kv_key_value;
    CREATE INDEX IF NOT EXISTS idx_user_kv_token_hash
      ON user_kv(value) WHERE key = 'personal_api_token_hash';
  `);

  const hrCols = db.prepare('PRAGMA table_info(heart_rate_samples)').all() as Array<{
    name: string;
  }>;

  if (hrCols.length > 0 && !hrCols.some((c) => c.name === 'user_id')) {
    migrateLegacyV1ToMultiUser(db, setKv);
  }

  db.exec([...SERVER_METRIC_DDL, ...SERVER_LEGACY_DROP_INDEXES].join('\n'));

  // Upgrade existing v2/v3/v4 sleep_sessions and workouts tables with nullable v4/v5 columns
  const sleepCols = new Set(
    (db.prepare('PRAGMA table_info(sleep_sessions)').all() as Array<{ name: string }>).map(
      (c) => c.name,
    ),
  );
  for (const [col, type] of SLEEP_COLUMN_ADDITIONS) {
    if (!sleepCols.has(col)) {
      db.exec(`ALTER TABLE sleep_sessions ADD COLUMN ${col} ${type};`);
    }
  }

  const workoutCols = new Set(
    (db.prepare('PRAGMA table_info(workouts)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  for (const [col, type] of WORKOUT_COLUMN_ADDITIONS) {
    if (!workoutCols.has(col)) {
      db.exec(`ALTER TABLE workouts ADD COLUMN ${col} ${type};`);
    }
  }

  if (getKv('schema_version') !== String(SCHEMA_VERSION)) {
    setKv('schema_version', String(SCHEMA_VERSION));
  }
}
