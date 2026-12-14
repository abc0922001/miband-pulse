import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { PulseDatabase } from '../storage/db.js';

describe('Server SQLite v4 -> v5 Migration, Workout Details & Timezone-Aware Attribution', () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const f of tempFiles.splice(0)) {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          fs.unlinkSync(`${f}${suffix}`);
        } catch {
          // ignore
        }
      }
    }
  });

  it('upgrades a v4 database to v5 in place, preserves legacy rows, and attributes travel sleep/workouts to recorded local dates', () => {
    const dbPath = path.join(
      os.tmpdir(),
      `miband-v4-migrate-${Date.now()}-${Math.random().toString(36).slice(2)}.db`,
    );
    tempFiles.push(dbPath);

    // 1. Seed a legacy v4 database (missing sleep_sessions.tz_offset_min and the 8 new workouts columns)
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO kv_store (key, value, updated_at) VALUES ('schema_version', '4', 1765000000);
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        created_at INTEGER NOT NULL
      );
      INSERT INTO users (id, username, display_name, password_hash, role, created_at)
      VALUES ('default', 'admin', 'Admin', NULL, 'admin', 1765000000);
      CREATE TABLE sleep_sessions (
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
        PRIMARY KEY (user_id, start_ts)
      );
      CREATE TABLE workouts (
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
        PRIMARY KEY (user_id, start_ts, sport_key)
      );
      INSERT INTO sleep_sessions (
        user_id, start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min, efficiency, stages_json, avg_hrv
      ) VALUES (
        'default', 1765033200, 1765060200, '2026-12-07', 440, 90, 240, 110, 10, 96, '[]', 65
      );
      INSERT INTO workouts (
        user_id, start_ts, end_ts, date, sport_key, category, sport_type, duration_sec, distance_m, calories, avg_hr, zones_json
      ) VALUES (
        'default', 1765070000, 1765071800, '2026-12-07', 'outdoor_running', 'outdoor_running', 1, 1800, 5000, 350, 152, '{}'
      );
    `);
    legacy.close();

    // 2. Reopen via PulseDatabase -> auto-upgrades v4 -> v5 without data loss
    const key = crypto.randomBytes(32);
    const db = new PulseDatabase(dbPath, key);

    const legacySleep = db.getSleepSessionsByDateRange('2026-12-07', '2026-12-07', 'default');
    expect(legacySleep).toHaveLength(1);
    expect(legacySleep[0].tzOffsetMin).toBeNull();

    const legacyWorkouts = db.getWorkoutsByDateRange('2026-12-07', '2026-12-07', 'default');
    expect(legacyWorkouts).toHaveLength(1);
    expect(legacyWorkouts[0].elevationGainM).toBeNull();
    expect(legacyWorkouts[0].tzOffsetMin).toBeNull();

    // 3. Persist LA (UTC-8) evening workout & LA sleep on a server configured for Asia/Taipei:
    // LA 2026-12-08 21:00 PST == 2026-12-09 05:00 UTC == 2026-12-09 13:00 Taipei!
    const laWorkoutStart = Math.floor(Date.parse('2026-12-08T21:00:00-08:00') / 1000);
    const laSleepStart = Math.floor(Date.parse('2026-12-08T23:00:00-08:00') / 1000);
    const laSleepEnd = Math.floor(Date.parse('2026-12-09T07:00:00-08:00') / 1000);

    db.commitSyncBatch(
      {
        heartRate: [],
        restingHr: [],
        spo2: [],
        steps: [],
        calories: [],
        stress: [],
        sleep: [
          {
            startTime: laSleepStart,
            endTime: laSleepEnd,
            durationMin: 465,
            deepMin: 100,
            lightMin: 255,
            remMin: 110,
            awakeMin: 15,
            efficiency: 97,
            stages: [],
            avgHrvMs: 62,
            minHrvMs: 48,
            maxHrvMs: 78,
            hrvAnalysisTimeSec: 22000,
            avgHr: 54,
            tzOffsetMin: -480,
          },
        ],
        workouts: [
          {
            startTime: laWorkoutStart,
            endTime: laWorkoutStart + 1800,
            sportKey: 'outdoor_running',
            category: 'outdoor_running',
            sportType: 1,
            durationSec: 1800,
            distanceM: 5200,
            calories: 380,
            avgHr: 154,
            maxHr: 171,
            minHr: 112,
            avgPaceSecPerKm: 346,
            maxSpeedKmh: 12.6,
            steps: 5000,
            avgCadence: 168,
            zonesSec: { warmup: 120, fatBurn: 360, aerobic: 900, anaerobic: 360, extreme: 60 },
            elevationGainM: 185.5,
            elevationLossM: 182.0,
            aerobicEffect: 3.8,
            anaerobicEffect: 1.4,
            recoveryTimeHours: 24,
            avgStrideCm: 109,
            avgGroundContactMs: 244,
            tzOffsetMin: -480,
          },
        ],
      },
      'Asia/Taipei',
      'default',
      {
        lastSyncAt: laSleepEnd + 300,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastCounts: {
          heartRate: 0,
          restingHr: 0,
          sleep: 1,
          spo2: 0,
          steps: 0,
          calories: 0,
          workouts: 1,
        },
      },
    );

    // Workout MUST be attributed to LA's local calendar date ('2026-12-08'), NOT Taipei's '2026-12-09'!
    const dec8Workouts = db.getWorkoutsByDateRange('2026-12-08', '2026-12-08', 'default');
    expect(dec8Workouts).toHaveLength(1);
    expect(dec8Workouts[0].date).toBe('2026-12-08');
    expect(dec8Workouts[0].elevationGainM).toBe(185.5);
    expect(dec8Workouts[0].elevationLossM).toBe(182.0);
    expect(dec8Workouts[0].aerobicEffect).toBe(3.8);
    expect(dec8Workouts[0].anaerobicEffect).toBe(1.4);
    expect(dec8Workouts[0].recoveryTimeHours).toBe(24);
    expect(dec8Workouts[0].avgStrideCm).toBe(109);
    expect(dec8Workouts[0].avgGroundContactMs).toBe(244);
    expect(dec8Workouts[0].tzOffsetMin).toBe(-480);

    // Re-upserting the same workout without rich fields OR tzOffsetMin MUST preserve both rich
    // fields AND the originally saved local travel calendar date ('2026-12-08', not Taipei '2026-12-09')!
    db.upsertWorkouts(
      [
        {
          startTime: laWorkoutStart,
          endTime: laWorkoutStart + 1800,
          sportKey: 'outdoor_running',
          category: 'outdoor_running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 5200,
          calories: 380,
          avgHr: 154,
          maxHr: 171,
          minHr: 112,
          avgPaceSecPerKm: 346,
          maxSpeedKmh: 12.6,
          steps: 5000,
          avgCadence: 168,
          zonesSec: { warmup: 120, fatBurn: 360, aerobic: 900, anaerobic: 360, extreme: 60 },
          tzOffsetMin: null,
        },
      ],
      'Asia/Taipei',
      'default',
    );
    const afterPartialReupsert = db.getWorkoutsByDateRange('2026-12-08', '2026-12-08', 'default');
    expect(afterPartialReupsert).toHaveLength(1);
    expect(afterPartialReupsert[0].date).toBe('2026-12-08');
    expect(afterPartialReupsert[0].tzOffsetMin).toBe(-480);
    expect(afterPartialReupsert[0].elevationGainM).toBe(185.5);
    expect(afterPartialReupsert[0].aerobicEffect).toBe(3.8);
    expect(afterPartialReupsert[0].avgStrideCm).toBe(109);

    // Sleep waking 07:00 LA Dec 9 attributes to '2026-12-09' with tzOffsetMin = -480
    const dec9Sleep = db.getSleepSessionsByDateRange('2026-12-09', '2026-12-09', 'default');
    expect(dec9Sleep).toHaveLength(1);
    expect(dec9Sleep[0].tzOffsetMin).toBe(-480);

    db.close();

    // Verify schema_version bumped to latest (>= 5, currently 6) and covering steps index exists
    const inspect = new DatabaseSync(dbPath);
    const verRow = inspect
      .prepare("SELECT value FROM kv_store WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    expect(Number(verRow?.value)).toBeGreaterThanOrEqual(5);
    const stepsIdx = inspect
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_steps_user_date_ts_val'")
      .get() as { name: string } | undefined;
    expect(stepsIdx?.name).toBe('idx_steps_user_date_ts_val');
    inspect.close();
  });
});
