import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export class KvRepository {
  constructor(private readonly db: DatabaseSync) {}

  runInTransaction<T>(fn: () => T): T {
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

  setKv(key: string, value: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(key, value, Math.floor(Date.now() / 1000));
  }

  getKv(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv_store WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setUserKv(userId: string, key: string, value: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO user_kv (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(userId, key, value, Math.floor(Date.now() / 1000));
  }

  getUserKv(userId: string, key: string): string | null {
    const stmt = this.db.prepare('SELECT value FROM user_kv WHERE user_id = ? AND key = ?');
    const row = stmt.get(userId, key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  deleteUserKv(userId: string, key: string): void {
    this.db.prepare('DELETE FROM user_kv WHERE user_id = ? AND key = ?').run(userId, key);
  }

  /**
   * Returns this deployment's random instance UUID, generating it on first use.
   * `createdAt` (unix seconds) is the earliest known install time: for upgraded
   * databases it falls back to the default admin row's creation time.
   */
  getInstanceInfo(): { id: string; createdAt: number } {
    const id = this.getKv('instance_id');
    const createdAt = Number(this.getKv('instance_created_at') ?? 0);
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

  ackTelemetryPeriods(
    periods: { day: string; month: string },
    acked: { install?: boolean; daily?: boolean; monthly?: boolean; appVersion?: string },
  ): void {
    this.getInstanceInfo();
    this.runInTransaction(() => {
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
    });
  }
}
