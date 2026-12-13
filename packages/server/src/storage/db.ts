import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CaloriesRecord,
  DEFAULT_USER_ID,
  DEFAULT_USER_PROFILE,
  EMPTY_SYNC_STATUS,
  formatDateWithTzOffset,
  HeartRateSample,
  MiCredentials,
  normalizeUserProfilePatch,
  PulseDataReader,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
  StoredSleepRow,
  StoredWorkoutRow,
  StressSample,
  SyncStatusInfo,
  UserProfileSettings,
  WorkoutHrZonesSec,
  WorkoutRecord,
} from '@miband-pulse/core';
import { decryptString, encryptString } from './secret.js';

export {
  DEFAULT_USER_ID,
  DEFAULT_USER_PROFILE,
  type StoredSleepRow,
  type StoredWorkoutRow,
  type SyncStatusInfo,
  type UserProfileSettings,
};

export type UserRole = 'admin' | 'member';

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: number;
  hasPassword: boolean;
}

export interface StoredUserRow extends UserRecord {
  passwordHash: string | null;
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/i;

export class PulseDatabase implements PulseDataReader {
  readonly db: DatabaseSync;
  private hasAnyPasswordCache: boolean | null = null;
  private readonly userDataVersion = new Map<string, number>();

  constructor(
    dbPath: string,
    private readonly masterKey: Buffer,
  ) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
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
    this.db
      .prepare(
        `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role, created_at)
         VALUES (?, 'admin', 'Admin', NULL, 'admin', ?)`,
      )
      .run(DEFAULT_USER_ID, Math.floor(Date.now() / 1000));

    this.db.exec(`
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

    const hrCols = this.db.prepare('PRAGMA table_info(heart_rate_samples)').all() as Array<{
      name: string;
    }>;

    if (hrCols.length > 0 && !hrCols.some((c) => c.name === 'user_id')) {
      this.migrateLegacyV1ToMultiUser();
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS heart_rate_samples (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        bpm INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'heart_rate',
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS resting_hr_daily (
        user_id TEXT NOT NULL DEFAULT 'default',
        date TEXT NOT NULL,
        ts INTEGER NOT NULL,
        bpm INTEGER NOT NULL,
        PRIMARY KEY (user_id, date),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sleep_sessions (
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
        in_bed_start_ts INTEGER,
        in_bed_end_ts INTEGER,
        breath_rate REAL,
        breath_quality INTEGER,
        tz_offset_min INTEGER,
        PRIMARY KEY (user_id, start_ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS spo2_samples (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        value INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS stress_samples (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        value INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'stress',
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS steps_hourly (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        steps INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_steps_user_date_val ON steps_hourly(user_id, date, steps);

      CREATE TABLE IF NOT EXISTS workouts (
        user_id TEXT NOT NULL DEFAULT 'default',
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
        PRIMARY KEY (user_id, start_ts, sport_key),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS calories_hourly (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        calories INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_calories_user_date_val ON calories_hourly(user_id, date, calories);
      CREATE INDEX IF NOT EXISTS idx_hr_user_date_ts ON heart_rate_samples(user_id, date, ts);
      CREATE INDEX IF NOT EXISTS idx_sleep_user_date_ts ON sleep_sessions(user_id, date, start_ts);
      CREATE INDEX IF NOT EXISTS idx_spo2_user_date_ts ON spo2_samples(user_id, date, ts);
      CREATE INDEX IF NOT EXISTS idx_stress_user_date_ts ON stress_samples(user_id, date, ts);
      CREATE INDEX IF NOT EXISTS idx_workouts_user_date_ts ON workouts(user_id, date, start_ts);
      DROP INDEX IF EXISTS idx_steps_user_date;
      DROP INDEX IF EXISTS idx_calories_user_date;
      DROP INDEX IF EXISTS idx_hr_user_date;
      DROP INDEX IF EXISTS idx_sleep_user_date;
      DROP INDEX IF EXISTS idx_spo2_user_date;
      DROP INDEX IF EXISTS idx_workouts_user_date;
    `);

    // Upgrade existing v2/v3/v4 sleep_sessions and workouts tables with nullable v4/v5 columns
    const sleepCols = new Set(
      (
        this.db.prepare('PRAGMA table_info(sleep_sessions)').all() as Array<{ name: string }>
      ).map((c) => c.name),
    );
    const sleepAdditions: Array<[string, string]> = [
      ['in_bed_start_ts', 'INTEGER'],
      ['in_bed_end_ts', 'INTEGER'],
      ['breath_rate', 'REAL'],
      ['breath_quality', 'INTEGER'],
      ['tz_offset_min', 'INTEGER'],
    ];
    for (const [col, type] of sleepAdditions) {
      if (!sleepCols.has(col)) {
        this.db.exec(`ALTER TABLE sleep_sessions ADD COLUMN ${col} ${type};`);
      }
    }

    const workoutCols = new Set(
      (
        this.db.prepare('PRAGMA table_info(workouts)').all() as Array<{ name: string }>
      ).map((c) => c.name),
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
    for (const [col, type] of workoutAdditions) {
      if (!workoutCols.has(col)) {
        this.db.exec(`ALTER TABLE workouts ADD COLUMN ${col} ${type};`);
      }
    }

    if (this.getKv('schema_version') !== '5') {
      this.setKv('schema_version', '5');
    }
  }

  private migrateLegacyV1ToMultiUser(): void {
    this.db.exec('PRAGMA foreign_keys = OFF;');
    this.db.exec('BEGIN;');
    try {
      this.db.exec(`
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
      this.setKv('schema_version', '2');
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  close(): void {
    this.db.close();
  }

  // --- Key-Value helpers (global & per-user) ---

  private setKv(key: string, value: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(key, value, Math.floor(Date.now() / 1000));
  }

  private getKv(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv_store WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  // --- Anonymous instance identity (opt-out usage analytics) ---

  /**
   * Returns this deployment's random instance UUID, generating it on first use.
   * `createdAt` (unix seconds) is the earliest known install time: for upgraded
   * databases it falls back to the default admin row's creation time.
   */
  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  getInstanceInfo(): { id: string; createdAt: number } {
    let id = this.getKv('instance_id');
    let createdAt = Number(this.getKv('instance_created_at') ?? 0);
    if (!id || !Number.isFinite(createdAt) || createdAt <= 0) {
      return this.runInTransaction(() => {
        const existingId = this.getKv('instance_id');
        const existingAt = Number(this.getKv('instance_created_at') ?? 0);
        if (existingId && Number.isFinite(existingAt) && existingAt > 0) {
          return { id: existingId, createdAt: existingAt };
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const row = this.db.prepare('SELECT MIN(created_at) AS first FROM users').get() as
          | { first: number | null }
          | undefined;
        const firstUserAt = Number(row?.first ?? 0);
        const resolvedAt = firstUserAt > 0 && firstUserAt <= nowSec ? firstUserAt : nowSec;
        const resolvedId = existingId || crypto.randomUUID();
        this.setKv('instance_id', resolvedId);
        this.setKv('instance_created_at', String(resolvedAt));
        // Databases that existed before analytics IDs were introduced are upgrades,
        // not new installs: pre-claim the one-time install heartbeat for them.
        if (nowSec - resolvedAt > 86_400 && this.getKv('telemetry_install') === null) {
          this.setKv('telemetry_install', 'upgraded');
        }
        return { id: resolvedId, createdAt: resolvedAt };
      });
    }
    return { id, createdAt };
  }

  /**
   * Returns which instance-wide heartbeat periods have not yet been delivered.
   */
  getPendingTelemetryPeriods(periods: { day: string; month: string }): {
    install: boolean;
    daily: boolean;
    monthly: boolean;
  } {
    this.getInstanceInfo();
    return {
      install: this.getKv('telemetry_install') === null,
      daily: this.getKv('telemetry_daily') !== periods.day,
      monthly: this.getKv('telemetry_monthly') !== periods.month,
    };
  }

  getLastTelemetryVersion(): string | null {
    this.getInstanceInfo();
    return this.getKv('telemetry_version');
  }

  /**
   * Records delivered instance-wide heartbeat periods after Umami accepts them.
   */
  ackTelemetryPeriods(
    periods: { day: string; month: string },
    acked: { install?: boolean; daily?: boolean; monthly?: boolean; appVersion?: string },
  ): void {
    this.getInstanceInfo();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      if (acked.install && this.getKv('telemetry_install') === null) {
        this.setKv('telemetry_install', periods.day);
      }
      if (acked.daily) {
        this.setKv('telemetry_daily', periods.day);
      }
      if (acked.monthly) {
        this.setKv('telemetry_monthly', periods.month);
      }
      if (acked.appVersion && acked.appVersion.trim()) {
        this.setKv('telemetry_version', acked.appVersion.trim().slice(0, 64));
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  /**
   * Resets any stale 'syncing' status left behind by a previous process crash or SIGTERM.
   */
  resetStaleSyncingStatuses(): void {
    for (const user of this.listUsers()) {
      const status = this.getSyncStatus(user.id);
      if (status.lastSyncStatus === 'syncing') {
        this.saveSyncStatus({ ...status, lastSyncStatus: 'idle' }, user.id);
      }
    }
  }

  private setUserKv(userId: string, key: string, value: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO user_kv (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(userId, key, value, Math.floor(Date.now() / 1000));
  }

  private getUserKv(userId: string, key: string): string | null {
    const stmt = this.db.prepare('SELECT value FROM user_kv WHERE user_id = ? AND key = ?');
    const row = stmt.get(userId, key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private deleteUserKv(userId: string, key: string): void {
    this.db.prepare('DELETE FROM user_kv WHERE user_id = ? AND key = ?').run(userId, key);
  }

  // --- User Management ---

  private mapStoredUser(row: {
    id: string;
    username: string;
    display_name: string;
    password_hash: string | null;
    role: string;
    created_at: number;
  }): StoredUserRow {
    const role: UserRole = row.role === 'admin' ? 'admin' : 'member';
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role,
      createdAt: row.created_at,
      hasPassword: Boolean(row.password_hash),
      passwordHash: row.password_hash,
    };
  }

  listUsers(): UserRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, username, display_name, password_hash, role, created_at
         FROM users
         ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, created_at ASC`,
      )
      .all() as Array<{
      id: string;
      username: string;
      display_name: string;
      password_hash: string | null;
      role: string;
      created_at: number;
    }>;
    return rows.map((r) => {
      const mapped = this.mapStoredUser(r);
      const { passwordHash: _omit, ...pub } = mapped;
      return pub;
    });
  }

  getUserById(id: string): StoredUserRow | null {
    const row = this.db
      .prepare(
        'SELECT id, username, display_name, password_hash, role, created_at FROM users WHERE id = ?',
      )
      .get(id) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string | null;
          role: string;
          created_at: number;
        }
      | undefined;
    return row ? this.mapStoredUser(row) : null;
  }

  getUserByUsername(username: string): StoredUserRow | null {
    const normalized = username.trim();
    if (!normalized) return null;
    const row = this.db
      .prepare(
        'SELECT id, username, display_name, password_hash, role, created_at FROM users WHERE username = ?',
      )
      .get(normalized) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string | null;
          role: string;
          created_at: number;
        }
      | undefined;
    return row ? this.mapStoredUser(row) : null;
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  getDataVersion(userId = DEFAULT_USER_ID): number {
    return this.userDataVersion.get(userId) ?? 0;
  }

  private bumpDataVersion(userId = DEFAULT_USER_ID): void {
    this.userDataVersion.set(userId, (this.userDataVersion.get(userId) ?? 0) + 1);
  }

  hasAnyUserPassword(): boolean {
    if (this.hasAnyPasswordCache !== null) return this.hasAnyPasswordCache;
    const row = this.db
      .prepare("SELECT 1 as found FROM users WHERE password_hash IS NOT NULL AND password_hash != '' LIMIT 1")
      .get() as { found: number } | undefined;
    this.hasAnyPasswordCache = Boolean(row?.found);
    return this.hasAnyPasswordCache;
  }

  private countAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'")
      .get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  createUser(input: {
    username: string;
    displayName: string;
    passwordHash?: string | null;
    role?: UserRole;
  }): UserRecord {
    const username = input.username.trim().toLowerCase();
    const displayName = input.displayName.trim();
    if (!USERNAME_RE.test(username)) {
      throw new Error('Username must be 2–32 characters (letters, digits, _ or -).');
    }
    if (!displayName) {
      throw new Error('Display name is required.');
    }
    if (displayName.length > 64) {
      throw new Error('Display name must be 64 characters or fewer.');
    }
    if (this.getUserByUsername(username)) {
      throw new Error(`Username "${username}" is already taken.`);
    }

    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const role: UserRole = input.role === 'admin' ? 'admin' : 'member';
    const createdAt = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, username, displayName, input.passwordHash ?? null, role, createdAt);
    this.hasAnyPasswordCache = null;

    const created = this.getUserById(id)!;
    const { passwordHash: _omit, ...pub } = created;
    return pub;
  }

  updateUser(
    id: string,
    patch: {
      username?: string;
      displayName?: string;
      passwordHash?: string | null;
      role?: UserRole;
    },
  ): UserRecord {
    const existing = this.getUserById(id);
    if (!existing) {
      throw new Error('User not found.');
    }

    let nextUsername = existing.username;
    if (patch.username !== undefined) {
      const normalized = patch.username.trim().toLowerCase();
      if (!USERNAME_RE.test(normalized)) {
        throw new Error('Username must be 2–32 characters (letters, digits, _ or -).');
      }
      const conflict = this.getUserByUsername(normalized);
      if (conflict && conflict.id !== id) {
        throw new Error(`Username "${normalized}" is already taken.`);
      }
      nextUsername = normalized;
    }

    let nextDisplayName = existing.displayName;
    if (patch.displayName !== undefined) {
      const trimmed = patch.displayName.trim();
      if (!trimmed) {
        throw new Error('Display name cannot be empty.');
      }
      if (trimmed.length > 64) {
        throw new Error('Display name must be 64 characters or fewer.');
      }
      nextDisplayName = trimmed;
    }

    let nextRole = existing.role;
    if (patch.role !== undefined) {
      if (patch.role !== 'admin' && patch.role !== 'member') {
        throw new Error('Role must be either "admin" or "member".');
      }
      const candidate: UserRole = patch.role;
      if (existing.role === 'admin' && candidate !== 'admin' && this.countAdmins() <= 1) {
        throw new Error('Cannot demote the last admin account.');
      }
      nextRole = candidate;
    }

    const nextPasswordHash =
      patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash;

    this.db
      .prepare(
        `UPDATE users
         SET username = ?, display_name = ?, password_hash = ?, role = ?
         WHERE id = ?`,
      )
      .run(nextUsername, nextDisplayName, nextPasswordHash, nextRole, id);
    this.hasAnyPasswordCache = null;

    const updated = this.getUserById(id)!;
    const { passwordHash: _omit, ...pub } = updated;
    return pub;
  }

  deleteUser(id: string): boolean {
    if (id === DEFAULT_USER_ID) {
      throw new Error('Cannot delete the primary default admin account.');
    }
    const existing = this.getUserById(id);
    if (!existing) return false;
    if (existing.role === 'admin' && this.countAdmins() <= 1) {
      throw new Error('Cannot delete the last admin account.');
    }
    const result = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    this.hasAnyPasswordCache = null;
    this.userDataVersion.delete(id);
    return Number(result.changes ?? 0) > 0;
  }

  // --- Per-User Personal API Token (for iOS Shortcuts export) ---

  getOrCreatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    const encrypted = this.getUserKv(userId, 'personal_api_token');
    if (encrypted) {
      try {
        const token = decryptString(encrypted, this.masterKey);
        if (token) return token;
      } catch {
        // Rotate if unreadable
      }
    }
    return this.rotatePersonalApiToken(userId);
  }

  rotatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    const token = `mpk_${crypto.randomBytes(16).toString('hex')}`;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const encrypted = encryptString(token, this.masterKey);
    this.runInTransaction(() => {
      this.setUserKv(userId, 'personal_api_token', encrypted);
      this.setUserKv(userId, 'personal_api_token_hash', tokenHash);
    });
    return token;
  }

  findUserIdByPersonalApiToken(token: string): string | null {
    const trimmed = token.trim();
    if (!trimmed) return null;
    const tokenHash = crypto.createHash('sha256').update(trimmed).digest('hex');
    const row = this.db
      .prepare("SELECT user_id FROM user_kv WHERE key = 'personal_api_token_hash' AND value = ?")
      .get(tokenHash) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  // --- Mi Credentials (AES-256-GCM encrypted at rest) ---

  saveMiCredentials(creds: MiCredentials, userId = DEFAULT_USER_ID): void {
    const encrypted = encryptString(JSON.stringify(creds), this.masterKey);
    this.runInTransaction(() => {
      this.setUserKv(userId, 'mi_credentials', encrypted);
      this.setUserKv(userId, 'mi_device_id', creds.deviceId);
    });
    this.bumpDataVersion(userId);
  }

  hasMiCredentials(userId = DEFAULT_USER_ID): boolean {
    const row = this.db
      .prepare("SELECT 1 as found FROM user_kv WHERE user_id = ? AND key = 'mi_credentials' LIMIT 1")
      .get(userId) as { found: number } | undefined;
    return Boolean(row?.found);
  }

  loadMiCredentials(userId = DEFAULT_USER_ID): MiCredentials | null {
    const encrypted = this.getUserKv(userId, 'mi_credentials');
    if (!encrypted) return null;
    try {
      return JSON.parse(decryptString(encrypted, this.masterKey)) as MiCredentials;
    } catch {
      return null;
    }
  }

  clearMiCredentials(userId = DEFAULT_USER_ID): void {
    this.deleteUserKv(userId, 'mi_credentials');
    this.bumpDataVersion(userId);
  }

  getStableDeviceId(userId = DEFAULT_USER_ID): string | null {
    return this.getUserKv(userId, 'mi_device_id');
  }

  // --- User Profile ---

  getUserProfile(
    userId = DEFAULT_USER_ID,
    defaultSyncIntervalMinutes?: number,
  ): UserProfileSettings {
    const base: UserProfileSettings =
      defaultSyncIntervalMinutes !== undefined
        ? { ...DEFAULT_USER_PROFILE, syncIntervalMinutes: defaultSyncIntervalMinutes }
        : { ...DEFAULT_USER_PROFILE };
    const raw = this.getUserKv(userId, 'user_profile');
    if (!raw) return base;
    try {
      return { ...base, ...(JSON.parse(raw) as Partial<UserProfileSettings>) };
    } catch {
      return base;
    }
  }

  saveUserProfile(
    partial: Partial<UserProfileSettings>,
    userId = DEFAULT_USER_ID,
    defaultSyncIntervalMinutes?: number,
  ): UserProfileSettings {
    const hadCustomInterval = this.hasCustomSyncInterval(userId);
    const current = this.getUserProfile(userId, defaultSyncIntervalMinutes);
    const next = normalizeUserProfilePatch(current, partial);

    // Keep env SYNC_INTERVAL_MINUTES active unless the user explicitly overrides it to a distinct value.
    const explicitInterval =
      Object.prototype.hasOwnProperty.call(partial, 'syncIntervalMinutes') &&
      partial.syncIntervalMinutes !== undefined;
    const shouldPersistInterval =
      hadCustomInterval ||
      (explicitInterval &&
        (defaultSyncIntervalMinutes === undefined ||
          next.syncIntervalMinutes !== defaultSyncIntervalMinutes));

    if (shouldPersistInterval) {
      this.setUserKv(userId, 'user_profile', JSON.stringify(next));
    } else {
      const { syncIntervalMinutes: _omit, ...withoutInterval } = next;
      this.setUserKv(userId, 'user_profile', JSON.stringify(withoutInterval));
    }
    this.bumpDataVersion(userId);
    return next;
  }

  // --- Sync Status ---

  getSyncStatus(userId = DEFAULT_USER_ID): SyncStatusInfo {
    const raw = this.getUserKv(userId, 'sync_status');
    if (!raw) return { ...EMPTY_SYNC_STATUS };
    try {
      return JSON.parse(raw) as SyncStatusInfo;
    } catch {
      return { ...EMPTY_SYNC_STATUS };
    }
  }

  saveSyncStatus(status: SyncStatusInfo, userId = DEFAULT_USER_ID): void {
    this.setUserKv(userId, 'sync_status', JSON.stringify(status));
    this.bumpDataVersion(userId);
  }

  hasCustomSyncInterval(userId = DEFAULT_USER_ID): boolean {
    const raw = this.getUserKv(userId, 'user_profile');
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as Partial<UserProfileSettings>;
      return typeof parsed.syncIntervalMinutes === 'number';
    } catch {
      return false;
    }
  }

  getLatestHeartRateTimestamp(userId = DEFAULT_USER_ID): number | null {
    const row = this.db
      .prepare('SELECT MAX(ts) AS max_ts FROM heart_rate_samples WHERE user_id = ?')
      .get(userId) as { max_ts: number | null } | undefined;
    return row?.max_ts != null ? Number(row.max_ts) : null;
  }

  // --- Upserts ---

  upsertHeartRateSamples(
    samples: HeartRateSample[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO heart_rate_samples (user_id, ts, date, bpm, source) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET date = excluded.date, bpm = excluded.bpm, source = excluded.source`,
    );
    this.runInTransaction(() => {
      for (const s of samples) {
        stmt.run(
          userId,
          s.timestamp,
          formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
          s.bpm,
          s.source ?? 'heart_rate',
        );
      }
    });
    this.bumpDataVersion(userId);
    return samples.length;
  }

  upsertRestingHr(samples: RestingHrSample[], userId = DEFAULT_USER_ID): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO resting_hr_daily (user_id, date, ts, bpm) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, date) DO UPDATE SET ts = excluded.ts, bpm = excluded.bpm`,
    );
    this.runInTransaction(() => {
      for (const s of samples) {
        stmt.run(userId, s.date, s.timestamp, s.bpm);
      }
    });
    this.bumpDataVersion(userId);
    return samples.length;
  }

  upsertSleepSessions(
    sessions: SleepSession[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (sessions.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO sleep_sessions (
         user_id, start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
         efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr,
         in_bed_start_ts, in_bed_end_ts, breath_rate, breath_quality, tz_offset_min
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, start_ts) DO UPDATE SET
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
    );
    this.runInTransaction(() => {
      for (const s of sessions) {
        // Assign sleep session to local wake-up date (standard for Recovery morning reports)
        const date = formatDateWithTzOffset(s.endTime, s.tzOffsetMin, timeZone);
        stmt.run(
          userId,
          s.startTime,
          s.endTime,
          date,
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
        );
      }
    });
    this.bumpDataVersion(userId);
    return sessions.length;
  }

  upsertSpO2(samples: SpO2Sample[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO spo2_samples (user_id, ts, date, value) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET date = excluded.date, value = excluded.value`,
    );
    this.runInTransaction(() => {
      for (const s of samples) {
        stmt.run(
          userId,
          s.timestamp,
          formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
          s.value,
        );
      }
    });
    this.bumpDataVersion(userId);
    return samples.length;
  }

  upsertStressSamples(
    samples: StressSample[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO stress_samples (user_id, ts, date, value, source) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET date = excluded.date, value = excluded.value, source = excluded.source`,
    );
    this.runInTransaction(() => {
      for (const s of samples) {
        stmt.run(
          userId,
          s.timestamp,
          formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
          s.value,
          s.source ?? 'stress',
        );
      }
    });
    this.bumpDataVersion(userId);
    return samples.length;
  }

  upsertSteps(records: StepsRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO steps_hourly (user_id, ts, date, steps) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET
         date = excluded.date,
         steps = CASE WHEN excluded.steps > 0 THEN excluded.steps ELSE steps_hourly.steps END`,
    );
    this.runInTransaction(() => {
      for (const r of records) {
        stmt.run(
          userId,
          r.timestamp,
          formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
          r.steps,
        );
      }
    });
    this.bumpDataVersion(userId);
    return records.length;
  }

  upsertWorkouts(records: WorkoutRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO workouts (
         user_id, start_ts, end_ts, date, sport_key, category, sport_type,
         duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
         avg_pace, max_speed, steps, avg_cadence, zones_json,
         elevation_gain_m, elevation_loss_m, aerobic_effect, anaerobic_effect,
         recovery_time_hours, avg_stride_cm, avg_ground_contact_ms, tz_offset_min
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, start_ts, sport_key) DO UPDATE SET
         end_ts = excluded.end_ts,
         date = CASE WHEN excluded.tz_offset_min IS NOT NULL OR workouts.tz_offset_min IS NULL THEN excluded.date ELSE workouts.date END,
         category = excluded.category,
         sport_type = excluded.sport_type,
         duration_sec = excluded.duration_sec,
         distance_m = excluded.distance_m,
         calories = excluded.calories,
         avg_hr = excluded.avg_hr,
         max_hr = excluded.max_hr,
         min_hr = excluded.min_hr,
         avg_pace = excluded.avg_pace,
         max_speed = excluded.max_speed,
         steps = excluded.steps,
         avg_cadence = excluded.avg_cadence,
         zones_json = excluded.zones_json,
         elevation_gain_m = COALESCE(excluded.elevation_gain_m, workouts.elevation_gain_m),
         elevation_loss_m = COALESCE(excluded.elevation_loss_m, workouts.elevation_loss_m),
         aerobic_effect = COALESCE(excluded.aerobic_effect, workouts.aerobic_effect),
         anaerobic_effect = COALESCE(excluded.anaerobic_effect, workouts.anaerobic_effect),
         recovery_time_hours = COALESCE(excluded.recovery_time_hours, workouts.recovery_time_hours),
         avg_stride_cm = COALESCE(excluded.avg_stride_cm, workouts.avg_stride_cm),
         avg_ground_contact_ms = COALESCE(excluded.avg_ground_contact_ms, workouts.avg_ground_contact_ms),
         tz_offset_min = COALESCE(excluded.tz_offset_min, workouts.tz_offset_min)`,
    );
    this.runInTransaction(() => {
      for (const w of records) {
        stmt.run(
          userId,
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
        );
      }
    });
    this.bumpDataVersion(userId);
    return records.length;
  }

  upsertCalories(records: CaloriesRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO calories_hourly (user_id, ts, date, calories) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET
         date = excluded.date,
         calories = CASE WHEN excluded.calories > 0 THEN excluded.calories ELSE calories_hourly.calories END`,
    );
    this.runInTransaction(() => {
      for (const r of records) {
        stmt.run(
          userId,
          r.timestamp,
          formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
          r.calories,
        );
      }
    });
    this.bumpDataVersion(userId);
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
    this.runInTransaction(() => {
      if (updatedCreds) {
        const encrypted = encryptString(JSON.stringify(updatedCreds), this.masterKey);
        this.setUserKv(userId, 'mi_credentials', encrypted);
        this.setUserKv(userId, 'mi_device_id', updatedCreds.deviceId);
      }
      if (batch.heartRate.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO heart_rate_samples (user_id, ts, date, bpm, source) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, ts) DO UPDATE SET date = excluded.date, bpm = excluded.bpm, source = excluded.source`,
        );
        for (const s of batch.heartRate) {
          stmt.run(
            userId,
            s.timestamp,
            formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
            s.bpm,
            s.source ?? 'heart_rate',
          );
        }
      }
      if (batch.restingHr.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO resting_hr_daily (user_id, date, ts, bpm) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, date) DO UPDATE SET ts = excluded.ts, bpm = excluded.bpm`,
        );
        for (const s of batch.restingHr) {
          stmt.run(userId, s.date, s.timestamp, s.bpm);
        }
      }
      if (batch.sleep.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO sleep_sessions (
             user_id, start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
             efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr,
             in_bed_start_ts, in_bed_end_ts, breath_rate, breath_quality, tz_offset_min
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, start_ts) DO UPDATE SET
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
        );
        for (const s of batch.sleep) {
          stmt.run(
            userId, s.startTime, s.endTime, formatDateWithTzOffset(s.endTime, s.tzOffsetMin, timeZone),
            s.durationMin, s.deepMin, s.lightMin, s.remMin, s.awakeMin, s.efficiency,
            JSON.stringify(s.stages), s.avgHrvMs, s.minHrvMs, s.maxHrvMs, s.hrvAnalysisTimeSec, s.avgHr,
            s.inBedStartTs ?? null, s.inBedEndTs ?? null, s.breathRate ?? null, s.breathQuality ?? null,
            s.tzOffsetMin ?? null,
          );
        }
      }
      if (batch.spo2.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO spo2_samples (user_id, ts, date, value) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, ts) DO UPDATE SET date = excluded.date, value = excluded.value`,
        );
        for (const s of batch.spo2) {
          stmt.run(
            userId,
            s.timestamp,
            formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
            s.value,
          );
        }
      }
      if (batch.stress && batch.stress.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO stress_samples (user_id, ts, date, value, source) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, ts) DO UPDATE SET date = excluded.date, value = excluded.value, source = excluded.source`,
        );
        for (const s of batch.stress) {
          stmt.run(
            userId,
            s.timestamp,
            formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
            s.value,
            s.source ?? 'stress',
          );
        }
      }
      if (batch.steps.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO steps_hourly (user_id, ts, date, steps) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, ts) DO UPDATE SET
             date = excluded.date,
             steps = CASE WHEN excluded.steps > 0 THEN excluded.steps ELSE steps_hourly.steps END`,
        );
        for (const r of batch.steps) {
          stmt.run(
            userId,
            r.timestamp,
            formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
            r.steps,
          );
        }
      }
      if (batch.calories.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO calories_hourly (user_id, ts, date, calories) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, ts) DO UPDATE SET
             date = excluded.date,
             calories = CASE WHEN excluded.calories > 0 THEN excluded.calories ELSE calories_hourly.calories END`,
        );
        for (const r of batch.calories) {
          stmt.run(
            userId,
            r.timestamp,
            formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone),
            r.calories,
          );
        }
      }
      if (batch.workouts.length > 0) {
        const stmt = this.db.prepare(
          `INSERT INTO workouts (
             user_id, start_ts, end_ts, date, sport_key, category, sport_type,
             duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
             avg_pace, max_speed, steps, avg_cadence, zones_json,
             elevation_gain_m, elevation_loss_m, aerobic_effect, anaerobic_effect,
             recovery_time_hours, avg_stride_cm, avg_ground_contact_ms, tz_offset_min
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, start_ts, sport_key) DO UPDATE SET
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
        );
        for (const w of batch.workouts) {
          stmt.run(
            userId, w.startTime, w.endTime, formatDateWithTzOffset(w.startTime, w.tzOffsetMin, timeZone),
            w.sportKey, w.category, w.sportType, w.durationSec, w.distanceM, w.calories,
            w.avgHr, w.maxHr, w.minHr, w.avgPaceSecPerKm, w.maxSpeedKmh, w.steps,
            w.avgCadence, JSON.stringify(w.zonesSec),
            w.elevationGainM ?? null, w.elevationLossM ?? null,
            w.aerobicEffect ?? null, w.anaerobicEffect ?? null,
            w.recoveryTimeHours ?? null, w.avgStrideCm ?? null,
            w.avgGroundContactMs ?? null, w.tzOffsetMin ?? null,
          );
        }
      }
      this.setUserKv(userId, 'sync_status', JSON.stringify(doneStatus));
    });
    this.bumpDataVersion(userId);
  }

  // --- Queries ---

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
      .all(userId, startDate, endDate) as Array<{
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
    }>;

    return rows.map((r) => ({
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
          const parsed = JSON.parse(r.stages_json);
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
        'SELECT date, ts, steps FROM steps_hourly WHERE user_id = ? AND date >= ? AND date <= ? AND steps > 0 ORDER BY ts ASC',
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
      .all(userId, startDate, endDate) as Array<{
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
    }>;

    return rows.map((r) => ({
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
          const parsed = JSON.parse(r.zones_json) as Partial<WorkoutHrZonesSec>;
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
