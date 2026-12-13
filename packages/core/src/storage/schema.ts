/**
 * Standalone SQLite DDL statements shared for on-device mobile storage.
 * Mirrors the server schema without multi-user password tables (credentials live in Keychain/Keystore).
 */
export const STANDALONE_SQLITE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS heart_rate_samples (
    ts INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    bpm INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'heart_rate'
  );`,
  `CREATE INDEX IF NOT EXISTS idx_hr_date_ts ON heart_rate_samples(date, ts);`,
  `CREATE TABLE IF NOT EXISTS resting_hr_daily (
    date TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    bpm INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS sleep_sessions (
    start_ts INTEGER PRIMARY KEY,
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
    in_bed_start_ts INTEGER,
    in_bed_end_ts INTEGER,
    breath_rate REAL,
    breath_quality INTEGER,
    tz_offset_min INTEGER
  );`,
  `CREATE INDEX IF NOT EXISTS idx_sleep_date_ts ON sleep_sessions(date, start_ts);`,
  `CREATE TABLE IF NOT EXISTS spo2_samples (
    ts INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    value INTEGER NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_spo2_date_ts ON spo2_samples(date, ts);`,
  `CREATE TABLE IF NOT EXISTS stress_samples (
    ts INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    value INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'stress'
  );`,
  `CREATE INDEX IF NOT EXISTS idx_stress_date_ts ON stress_samples(date, ts);`,
  `CREATE TABLE IF NOT EXISTS steps_hourly (
    ts INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    steps INTEGER NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_steps_date_val ON steps_hourly(date, steps);`,
  `CREATE TABLE IF NOT EXISTS calories_hourly (
    ts INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    calories INTEGER NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_calories_date_val ON calories_hourly(date, calories);`,
  `CREATE TABLE IF NOT EXISTS workouts (
    start_ts INTEGER NOT NULL,
    end_ts INTEGER NOT NULL,
    date TEXT NOT NULL,
    sport_key TEXT NOT NULL,
    category TEXT NOT NULL,
    sport_type INTEGER,
    duration_sec INTEGER NOT NULL,
    distance_m REAL,
    calories REAL,
    avg_hr INTEGER,
    max_hr INTEGER,
    min_hr INTEGER,
    avg_pace REAL,
    max_speed REAL,
    steps INTEGER,
    avg_cadence INTEGER,
    zones_json TEXT NOT NULL,
    elevation_gain_m REAL,
    elevation_loss_m REAL,
    aerobic_effect REAL,
    anaerobic_effect REAL,
    recovery_time_hours INTEGER,
    avg_stride_cm INTEGER,
    avg_ground_contact_ms INTEGER,
    tz_offset_min INTEGER,
    PRIMARY KEY (start_ts, sport_key)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_workouts_date_ts ON workouts(date, start_ts);`,
];
