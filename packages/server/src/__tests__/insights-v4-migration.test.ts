import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { PulseDatabase } from '../storage/db.js';

describe('Server SQLite v3 -> v4 Migration & Stress/Sleep Depth Persistence', () => {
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

  it('upgrades a legacy v3 database in place without data loss and persists sleep depth + stress per user', () => {
    const dbPath = path.join(os.tmpdir(), `miband-v3-migrate-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    tempFiles.push(dbPath);

    // 1. Seed a legacy v3 database (missing the 4 new sleep columns and missing stress_samples)
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO kv_store (key, value, updated_at) VALUES ('schema_version', '3', 1765000000);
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
        PRIMARY KEY (user_id, start_ts)
      );
      INSERT INTO sleep_sessions (
        user_id, start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min, efficiency, stages_json, avg_hrv
      ) VALUES (
        'default', 1765033200, 1765060200, '2026-12-07', 440, 90, 240, 110, 10, 96, '[]', 65
      );
    `);
    legacy.close();

    // 2. Reopen via PulseDatabase -> must auto-upgrade v3 -> v4 cleanly
    const key = crypto.randomBytes(32);
    const db = new PulseDatabase(dbPath, key);

    // Legacy row is preserved with null for newly added optional sleep depth columns
    const migratedRows = db.getSleepSessionsByDateRange('2026-12-07', '2026-12-07', 'default');
    expect(migratedRows).toHaveLength(1);
    expect(migratedRows[0].durationMin).toBe(440);
    expect(migratedRows[0].avgHrvMs).toBe(65);
    expect(migratedRows[0].inBedStartTs).toBeNull();
    expect(migratedRows[0].breathRate).toBeNull();
    expect(migratedRows[0].breathQuality).toBeNull();

    // 3. New sleep depth & stress data round-trips via commitSyncBatch with user isolation
    const secondUser = db.createUser({ username: 'bob', displayName: 'Bob', role: 'member' });

    const sleepStart = Math.floor(Date.parse('2026-12-07T23:00:00+08:00') / 1000);
    const sleepEnd = Math.floor(Date.parse('2026-12-08T06:30:00+08:00') / 1000);
    const stressTs1 = Math.floor(Date.parse('2026-12-08T10:00:00+08:00') / 1000);
    const stressTs2 = Math.floor(Date.parse('2026-12-08T11:00:00+08:00') / 1000);

    db.commitSyncBatch(
      {
        heartRate: [],
        restingHr: [],
        spo2: [],
        steps: [],
        calories: [],
        workouts: [],
        sleep: [
          {
            startTime: sleepStart,
            endTime: sleepEnd,
            inBedStartTs: sleepStart - 15 * 60, // 15m SOL
            inBedEndTs: sleepEnd + 10 * 60,
            durationMin: 435,
            deepMin: 95,
            lightMin: 235,
            remMin: 105,
            awakeMin: 15,
            efficiency: 95,
            avgHrvMs: 68,
            minHrvMs: 52,
            maxHrvMs: 84,
            hrvAnalysisTimeSec: 21000,
            avgHr: 51,
            breathRate: 15.1,
            breathQuality: 92,
            stages: [],
          },
        ],
        stress: [
          { timestamp: stressTs1, value: 34, source: 'xiaomi.watch.miband10' },
          { timestamp: stressTs2, value: 68, source: 'xiaomi.watch.miband10' },
        ],
      },
      'Asia/Taipei',
      'default',
      {
        lastSyncAt: stressTs2 + 300,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastCounts: {
          heartRate: 0,
          restingHr: 0,
          sleep: 1,
          spo2: 0,
          steps: 0,
          calories: 0,
          workouts: 0,
          stress: 2,
        },
      },
    );

    expect(db.getSyncStatus('default').lastCounts?.stress).toBe(2);

    const newSleep = db.getSleepSessionsByDateRange('2026-12-07', '2026-12-09', 'default');
    const latest = newSleep.find((r) => r.startTime === sleepStart);
    expect(latest).toBeDefined();
    expect(latest!.inBedStartTs).toBe(sleepStart - 15 * 60);
    expect(latest!.inBedEndTs).toBe(sleepEnd + 10 * 60);
    expect(latest!.breathRate).toBe(15.1);
    expect(latest!.breathQuality).toBe(92);

    const defaultStress = [...db.getStressByDateRange('2026-12-07', '2026-12-09', 'default').values()].flat();
    expect(defaultStress).toHaveLength(2);
    expect(defaultStress.map((s) => s.value)).toEqual([34, 68]);

    // Multi-user isolation: bob sees 0 stress samples from default
    const bobStress = [...db.getStressByDateRange('2026-12-07', '2026-12-09', secondUser.id).values()].flat();
    expect(bobStress).toHaveLength(0);

    db.close();

    // Verify schema_version bumped to latest (>= 4, currently 5)
    const inspect = new DatabaseSync(dbPath);
    const verRow = inspect
      .prepare("SELECT value FROM kv_store WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    expect(Number(verRow?.value)).toBeGreaterThanOrEqual(4);
    expect(verRow?.value).toBe('5');
    inspect.close();
  });
});
