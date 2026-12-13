import {
  DEFAULT_USER_ID,
  MiAuthExpiredError,
  pullMiFitnessWithAutoRefresh,
  SyncResult,
  SyncStatusInfo,
} from '@miband-pulse/core';
import { PulseDatabase } from '../storage/db.js';

export type { SyncResult };

const FAILURE_BACKOFF_SEC = [5 * 60, 15 * 60, 60 * 60];
const MAX_CONCURRENT_USER_SYNCS = 3;

interface ActiveSyncEntry {
  promise: Promise<SyncResult>;
  days: number;
  incremental: boolean;
  epoch: number;
}

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly inFlightByUser = new Map<string, ActiveSyncEntry>();
  private readonly credEpochByUser = new Map<string, number>();
  private tickBusy = false;
  private staleResetDone = false;

  constructor(
    private readonly db: PulseDatabase,
    private readonly timeZone: string,
    private readonly defaultIntervalMinutes: number,
  ) {}

  private effectiveIntervalMinutes(userId: string): number {
    if (this.db.hasCustomSyncInterval(userId)) {
      return this.db.getUserProfile(userId).syncIntervalMinutes;
    }
    return this.defaultIntervalMinutes;
  }

  private hasAnyScheduledUsers(): boolean {
    if (this.defaultIntervalMinutes > 0) return true;
    return this.db.listUsers().some((u) => this.effectiveIntervalMinutes(u.id) > 0);
  }

  start(): void {
    if (!this.staleResetDone) {
      this.staleResetDone = true;
      try {
        this.db.resetStaleSyncingStatuses();
      } catch {
        // ignore if DB not yet initialized
      }
    }
    this.stop();
    if (!this.hasAnyScheduledUsers()) return;

    this.timer = setInterval(() => {
      void this.runDueSyncs();
    }, 60 * 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private shuttingDown = false;

  invalidateAllSyncs(): void {
    this.shuttingDown = true;
    for (const userId of this.inFlightByUser.keys()) {
      this.credEpochByUser.set(userId, this.getCredEpoch(userId) + 1);
    }
    this.inFlightByUser.clear();
  }

  updateInterval(_minutes?: number): void {
    // Re-evaluate whether any user has a non-zero schedule (supports turning off too).
    this.start();
  }

  isSyncing(userId = DEFAULT_USER_ID): boolean {
    return this.inFlightByUser.has(userId);
  }

  private getCredEpoch(userId: string): number {
    return this.credEpochByUser.get(userId) ?? 0;
  }

  /**
   * Invalidates any in-flight sync for `userId` (called on logout, region switch, login, or delete)
   * so stale network pulls can never resurrect logged-out credentials or overwrite new shard data.
   */
  invalidateUserSync(userId = DEFAULT_USER_ID): void {
    this.credEpochByUser.set(userId, this.getCredEpoch(userId) + 1);
    this.inFlightByUser.delete(userId);
  }

  private isUserDue(status: SyncStatusInfo, intervalMin: number, nowSec: number): boolean {
    // Pause automatic retries when Xiaomi credentials expired until user signs in again.
    if (status.authExpired) return false;

    const failures = status.consecutiveFailures ?? 0;
    const lastAttempt = status.lastAttemptAt ?? status.lastSyncAt ?? 0;
    if (failures > 0 && (status.lastSyncStatus === 'error' || lastAttempt > (status.lastSyncAt ?? 0))) {
      const backoffSec =
        FAILURE_BACKOFF_SEC[Math.min(failures - 1, FAILURE_BACKOFF_SEC.length - 1)];
      return nowSec - lastAttempt >= backoffSec;
    }

    if (!status.lastSyncAt) {
      if (lastAttempt > 0 && nowSec - lastAttempt < FAILURE_BACKOFF_SEC[0]) return false;
      return true;
    }
    return nowSec - status.lastSyncAt >= intervalMin * 60;
  }

  private async runDueSyncs(): Promise<void> {
    if (this.tickBusy || this.shuttingDown) return;
    this.tickBusy = true;
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const dueUsers = this.db.listUsers().filter((user) => {
        if (this.isSyncing(user.id)) return false;
        const intervalMin = this.effectiveIntervalMinutes(user.id);
        if (intervalMin <= 0) return false;
        const status = this.db.getSyncStatus(user.id);
        if (!this.isUserDue(status, intervalMin, nowSec)) return false;
        return this.db.hasMiCredentials(user.id);
      });

      let idx = 0;
      await Promise.all(
        Array.from({ length: Math.min(MAX_CONCURRENT_USER_SYNCS, dueUsers.length) }, async () => {
          while (idx < dueUsers.length) {
            const user = dueUsers[idx++];
            await this.syncNow(7, user.id, { incremental: true }).catch((err) => {
              console.error(
                `[MiBand Pulse] Scheduled sync failed for "${user.username}":`,
                (err as Error).message,
              );
            });
          }
        }),
      );
    } catch (err) {
      console.error(
        '[MiBand Pulse] Scheduled sync tick error:',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      this.tickBusy = false;
    }
  }

  /**
   * Two-phase initial sync after Xiaomi sign-in:
   * 1. Quick 3-day sync so Today's Recovery, Strain, Sleep & Vitals hydrate within seconds.
   * 2. Full 60-day background backfill immediately afterward for baselines & Trends.
   */
  async syncInitial(userId = DEFAULT_USER_ID): Promise<void> {
    if (this.shuttingDown) return;
    const expectedEpoch = this.getCredEpoch(userId);
    try {
      await this.syncNow(3, userId, { incremental: false });
    } catch (err) {
      console.error('[MiBand Pulse] Quick initial sync failed:', (err as Error).message);
      return;
    }
    if (this.shuttingDown || this.getCredEpoch(userId) !== expectedEpoch || !this.db.hasMiCredentials(userId)) {
      return;
    }
    try {
      await this.syncNow(60, userId, { incremental: false });
    } catch (err) {
      console.error('[MiBand Pulse] 60-day background backfill failed:', (err as Error).message);
    }
  }

  async syncNow(
    days = 7,
    userId = DEFAULT_USER_ID,
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    if (this.shuttingDown) {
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
    const clampedDays = Math.min(90, Math.max(1, Math.round(days)));
    const incremental = Boolean(options.incremental);
    while (true) {
      const existing = this.inFlightByUser.get(userId);
      if (!existing) break;
      const currentEpoch = this.getCredEpoch(userId);
      // Only coalesce if the in-flight sync belongs to the same credential epoch and covers the scope;
      // otherwise wait for it to finish and re-check the map before launching a broader/full sync.
      const existingCoversScope =
        existing.epoch === currentEpoch &&
        existing.days >= clampedDays &&
        (!existing.incremental || incremental);
      if (existingCoversScope) {
        return existing.promise;
      }
      await existing.promise.catch(() => undefined);
    }

    const epoch = this.getCredEpoch(userId);
    const promise = this.executeSync(clampedDays, userId, { incremental }, epoch).finally(() => {
      const current = this.inFlightByUser.get(userId);
      if (current?.promise === promise) {
        this.inFlightByUser.delete(userId);
      }
    });
    this.inFlightByUser.set(userId, { promise, days: clampedDays, incremental, epoch });
    return promise;
  }

  private async executeSync(
    days: number,
    userId: string,
    options: { incremental?: boolean } = {},
    expectedEpoch = this.getCredEpoch(userId),
  ): Promise<SyncResult> {
    const creds = this.db.loadMiCredentials(userId);
    if (!creds) {
      throw new Error('Mi Fitness account is not connected.');
    }

    const isStale = () =>
      this.shuttingDown ||
      this.getCredEpoch(userId) !== expectedEpoch ||
      !this.db.getUserById(userId);
    const attemptAt = Math.floor(Date.now() / 1000);
    const prevStatus = this.db.getSyncStatus(userId);
    const sinceSec =
      options.incremental && prevStatus.lastSyncAt && prevStatus.lastSyncStatus === 'ok'
        ? prevStatus.lastSyncAt
        : undefined;
    const lastHrDataSec = sinceSec ? (this.db.getLatestHeartRateTimestamp(userId) ?? undefined) : undefined;

    this.db.saveSyncStatus(
      {
        ...prevStatus,
        lastSyncStatus: 'syncing',
        lastSyncError: null,
        lastAttemptAt: attemptAt,
      },
      userId,
    );

    try {
      const { batch, credentials, credentialsUpdated } = await pullMiFitnessWithAutoRefresh(
        creds,
        days,
        this.timeZone,
        undefined,
        {
          ...(sinceSec ? { sinceSec } : {}),
          ...(lastHrDataSec ? { lastHrDataSec } : {}),
          knownDeviceModel: prevStatus.deviceModel ?? null,
          onCredentialsRefreshed: (refreshed) => {
            if (!isStale()) {
              this.db.saveMiCredentials(refreshed, userId);
            }
          },
        },
      );

      // Guard against logout, region change, re-login, or user deletion while pull was in flight.
      if (isStale()) {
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

      const hrvSessionsFound = batch.sleep.filter((s) => s.avgHrvMs != null).length;
      const result: SyncResult = {
        heartRate: batch.heartRate.length,
        restingHr: batch.restingHr.length,
        sleep: batch.sleep.length,
        spo2: batch.spo2.length,
        steps: batch.steps.length,
        calories: batch.calories.length,
        workouts: batch.workouts.length,
        stress: batch.stress?.length ?? 0,
        hrvSessionsFound,
      };

      const nowDone = Math.floor(Date.now() / 1000);
      const hasPartialFailures = (batch.failedStreams?.length ?? 0) > 0;
      const doneStatus: SyncStatusInfo = {
        lastSyncAt: hasPartialFailures ? (prevStatus.lastSyncAt ?? null) : nowDone,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastAttemptAt: attemptAt,
        consecutiveFailures: hasPartialFailures ? (prevStatus.consecutiveFailures ?? 0) + 1 : 0,
        authExpired: false,
        deviceModel: batch.deviceModel ?? prevStatus.deviceModel ?? null,
        lastCounts: {
          heartRate: result.heartRate,
          restingHr: result.restingHr,
          sleep: result.sleep,
          spo2: result.spo2,
          steps: result.steps,
          calories: result.calories,
          workouts: result.workouts,
          stress: result.stress ?? 0,
        },
      };
      this.db.commitSyncBatch(
        batch,
        this.timeZone,
        userId,
        doneStatus,
        credentialsUpdated ? credentials : undefined,
      );
      return result;
    } catch (err) {
      const message = (err as Error).message || 'Sync failed';
      if (!isStale()) {
        try {
          this.db.saveSyncStatus(
            {
              ...prevStatus,
              lastSyncStatus: 'error',
              lastSyncError: message,
              lastAttemptAt: attemptAt,
              consecutiveFailures: (prevStatus.consecutiveFailures ?? 0) + 1,
              authExpired: err instanceof MiAuthExpiredError,
            },
            userId,
          );
        } catch {
          // Ignore if user was concurrently deleted
        }
      }
      throw err;
    }
  }
}
