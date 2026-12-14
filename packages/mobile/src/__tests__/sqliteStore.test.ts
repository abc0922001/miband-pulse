import { describe, expect, it, vi } from 'vitest';
import type { SQLiteConnection, SQLiteDBConnection } from '@capacitor-community/sqlite';
import { CapacitorSqliteHealthStore } from '../native/sqliteStore';

/**
 * Simulates Android `sqlcipher-android` + `@capacitor-community/sqlite` strict execSQL behavior:
 *  - `execute()` splits statements strictly on `;\n` (NOT `; `), and throws the exact
 *    SQLCipher error if any row-returning statement (such as `PRAGMA journal_mode = WAL`
 *    or `SELECT`) is passed to `execute()` instead of `query()`.
 */
function createAndroidStrictMockSqlite(
  options: {
    failPragmas?: boolean;
    schemaVersion?: string;
    sleepColumns?: string[];
    workoutColumns?: string[];
  } = {},
) {
  const executed: string[] = [];
  const queried: string[] = [];
  const runCalls: Array<{ sql: string; values: unknown[] }> = [];

  const mockConn = {
    isDBOpen: vi.fn(async () => ({ result: false })),
    open: vi.fn(async () => undefined),
    execute: vi.fn(async (sql: string) => {
      // Mirrors UtilsSQLite.getStatementsArray(): splits ONLY on `;\n`
      const stmts = sql
        .split(';\n')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of stmts) {
        // Detect multiple statements joined on one line with `; ` (silently truncated on Android)
        if (/;\s+\S/.test(stmt)) {
          throw new Error(
            `Android UtilsSQLite splits only on ";\\n", not "; ": ${stmt.slice(0, 80)}`,
          );
        }
        // SQLCipher Android execSQL() throws on any row-returning PRAGMA or SELECT
        if (/^\s*(SELECT\b|PRAGMA\s+(journal_mode|table_info|user_version|foreign_keys\s*;))/i.test(stmt)) {
          throw new Error(
            'Execute: unknown error (code 0): Queries can be performed using SQLiteDatabase query or rawQuery methods only.',
          );
        }
        if (options.failPragmas && /^\s*PRAGMA\b/i.test(stmt)) {
          throw new Error('Simulated PRAGMA error');
        }
        executed.push(stmt);
      }
      return { changes: { changes: 0 } };
    }),
    query: vi.fn(async (sql: string) => {
      if (options.failPragmas && /^\s*PRAGMA\b/i.test(sql)) {
        throw new Error('Simulated PRAGMA query error');
      }
      queried.push(sql.trim());
      if (/SELECT value FROM kv_store WHERE key = 'schema_version'/i.test(sql)) {
        return { values: options.schemaVersion ? [{ value: options.schemaVersion }] : [] };
      }
      if (/PRAGMA table_info\(sleep_sessions\)/i.test(sql)) {
        const cols = options.sleepColumns ?? [
          'start_ts',
          'end_ts',
          'date',
          'in_bed_start_ts',
          'in_bed_end_ts',
          'duration_min',
          'breath_rate',
          'breath_quality',
          'tz_offset_min',
        ];
        return { values: cols.map((name) => ({ name })) };
      }
      if (/PRAGMA table_info\(workouts\)/i.test(sql)) {
        const cols = options.workoutColumns ?? [
          'start_ts',
          'end_ts',
          'date',
          'sport_key',
          'zones_json',
        ];
        return { values: cols.map((name) => ({ name })) };
      }
      return { values: [{ journal_mode: 'wal' }] };
    }),
    run: vi.fn(async (sql: string, values: unknown[] = []) => {
      runCalls.push({ sql: sql.trim(), values });
      return { changes: { changes: 1 } };
    }),
  } as unknown as SQLiteDBConnection;

  const mockSqlite = {
    checkConnectionsConsistency: vi.fn(async () => ({ result: false })),
    isConnection: vi.fn(async () => ({ result: false })),
    createConnection: vi.fn(async () => mockConn),
    retrieveConnection: vi.fn(async () => mockConn),
  } as unknown as SQLiteConnection;

  return { mockSqlite, mockConn, executed, queried, runCalls };
}

describe('CapacitorSqliteHealthStore Android SQLite contract', () => {
  it('enables WAL via conn.query() (never conn.execute()) and completes schema migration cleanly', async () => {
    const { mockSqlite, executed, queried, runCalls } = createAndroidStrictMockSqlite();
    const store = new CapacitorSqliteHealthStore(mockSqlite);

    await expect(store.init()).resolves.toBeUndefined();

    // Must run WAL & busy_timeout PRAGMAs via query() rather than execute()
    expect(queried.some((q) => /^PRAGMA journal_mode = WAL;?$/i.test(q))).toBe(true);
    expect(queried.some((q) => /^PRAGMA busy_timeout = 5000;?$/i.test(q))).toBe(true);
    expect(executed.some((s) => /PRAGMA\s+synchronous\s*=\s*NORMAL/i.test(s))).toBe(true);
    expect(executed.some((s) => /CREATE TABLE IF NOT EXISTS heart_rate_samples/i.test(s))).toBe(true);
    expect(executed.some((s) => /CREATE TABLE IF NOT EXISTS stress_samples/i.test(s))).toBe(true);
    expect(executed.some((s) => /CREATE INDEX IF NOT EXISTS idx_hr_date_ts/i.test(s))).toBe(true);
    expect(executed.some((s) => /CREATE INDEX IF NOT EXISTS idx_stress_date_ts/i.test(s))).toBe(true);
    expect(runCalls.some((r) => r.sql.includes("VALUES ('schema_version'"))).toBe(true);
  });

  it('skips DDL statements on cold boot when schema_version is already current (v6)', async () => {
    const { mockSqlite, executed, runCalls } = createAndroidStrictMockSqlite({ schemaVersion: '6' });
    const store = new CapacitorSqliteHealthStore(mockSqlite);

    await expect(store.init()).resolves.toBeUndefined();
    expect(executed.some((s) => /CREATE TABLE/i.test(s))).toBe(false);
    expect(runCalls).toHaveLength(0);
  });

  it('upgrades v3/v4 -> v6 via conn.query(PRAGMA table_info), newline-separated ALTER TABLE, and covering steps index', async () => {
    const { mockSqlite, executed, queried, runCalls } = createAndroidStrictMockSqlite({
      schemaVersion: '4',
      sleepColumns: [
        'start_ts',
        'end_ts',
        'date',
        'duration_min',
        'in_bed_start_ts',
        'in_bed_end_ts',
        'breath_rate',
        'breath_quality',
      ],
      workoutColumns: ['start_ts', 'end_ts', 'date', 'sport_key', 'zones_json'],
    });
    const store = new CapacitorSqliteHealthStore(mockSqlite);

    await expect(store.init()).resolves.toBeUndefined();

    // PRAGMA table_info for BOTH tables must use conn.query() (never conn.execute()) on Android SQLCipher
    expect(queried.some((q) => /PRAGMA table_info\(sleep_sessions\)/i.test(q))).toBe(true);
    expect(queried.some((q) => /PRAGMA table_info\(workouts\)/i.test(q))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE sleep_sessions ADD COLUMN tz_offset_min INTEGER/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN elevation_gain_m REAL/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN elevation_loss_m REAL/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN aerobic_effect REAL/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN anaerobic_effect REAL/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN recovery_time_hours INTEGER/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN avg_stride_cm INTEGER/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN avg_ground_contact_ms INTEGER/i.test(s))).toBe(true);
    expect(executed.some((s) => /ALTER TABLE workouts ADD COLUMN tz_offset_min INTEGER/i.test(s))).toBe(true);
    expect(executed.some((s) => /CREATE INDEX IF NOT EXISTS idx_steps_date_ts_val ON steps_hourly\(date, ts, steps\)/i.test(s))).toBe(true);
    expect(executed.some((s) => /DROP INDEX IF EXISTS idx_steps_date_val/i.test(s))).toBe(true);
    expect(
      runCalls.some(
        (r) => r.sql.includes("VALUES ('schema_version'") && r.values.includes('6'),
      ),
    ).toBe(true);
  });

  it('rejects init() and NEVER bumps schema_version when an upgrade PRAGMA/ALTER fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { mockSqlite, runCalls } = createAndroidStrictMockSqlite({
        schemaVersion: '4',
        failPragmas: true,
      });
      const store = new CapacitorSqliteHealthStore(mockSqlite);

      await expect(store.init()).rejects.toThrow(/Simulated PRAGMA query error/i);
      expect(runCalls.some((r) => r.sql.includes("VALUES ('schema_version'"))).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('treats PRAGMA failures on brand-new DBs as non-fatal warnings so fresh startup never bricks', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { mockSqlite } = createAndroidStrictMockSqlite({ failPragmas: true });
      const store = new CapacitorSqliteHealthStore(mockSqlite);

      await expect(store.init()).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(3);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
