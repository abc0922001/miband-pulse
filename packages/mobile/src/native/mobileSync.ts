import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { BackgroundTask } from '@capawesome/capacitor-background-task';
import {
  EMPTY_SYNC_STATUS,
  formatDateInTz,
  MiAuthExpiredError,
  MiHttpTransport,
  pullMiFitnessWithAutoRefresh,
  SyncResult,
  SyncStatusInfo,
} from '@miband-pulse/core';
import type { MobileSyncPhase, MobileSyncState } from '@miband-pulse/web';
import type { MobileCredentialStore } from './secureCredentials';
import type { MobileHealthStore } from './sqliteStore';

const MIN_AUTO_SYNC_GAP_SEC = 5 * 60;
const FAILURE_BACKOFF_SEC = [5 * 60, 15 * 60, 60 * 60];
const BG_TASK_SAFE_TIMEOUT_MS = 24_000;

export class MobileSyncManager {
  private inFlight: Promise<SyncResult> | null = null;
  private activePhase: MobileSyncPhase | null = null;
  private activeDays: number | null = null;
  private activeIncremental = false;
  private initialSyncGen: number | null = null;
  private initialSyncPromise: Promise<void> | null = null;
  private generation = 0;
  private readonly listeners = new Set<() => void>();
  private lifecycleAttached = false;
  private fgTimer: ReturnType<typeof setInterval> | null = null;
  private activeBgTask = false;
  private dbWriteChain: Promise<unknown> = Promise.resolve();

  // Cached metadata so entering background can register BackgroundTask.beforeExit synchronously
  // without waiting on async native bridge round-trips first.
  private cachedHasCreds = false;
  private cachedLastSyncAt: number | null = null;
  private cachedSyncIntervalMin = 60;
  private cachedAuthExpired = false;
  private lastPrunedDate: string | null = null;

  constructor(
    private readonly store: MobileHealthStore,
    private readonly credentials: MobileCredentialStore,
    private readonly transport: MiHttpTransport,
    private readonly getTimeZone: () => string,
  ) {}

  private enqueueDbOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.dbWriteChain.then(fn, fn);
    this.dbWriteChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async refreshCachedSchedule(): Promise<void> {
    try {
      const [creds, profile, status] = await Promise.all([
        this.credentials.loadCredentials(),
        this.store.getUserProfile(),
        this.store.getSyncStatus(),
      ]);
      this.cachedHasCreds = creds !== null;
      this.cachedSyncIntervalMin = profile.syncIntervalMinutes;
      this.cachedLastSyncAt = status.lastSyncAt;
      this.cachedAuthExpired = Boolean(status.authExpired);
    } catch {
      // best-effort cache refresh
    }
  }

  isSyncing(): boolean {
    return this.inFlight !== null;
  }

  /** True across the full quick -> 60d backfill initial sync, including the microtask handoff. */
  isInitialSyncing(): boolean {
    return this.inFlight !== null || this.initialSyncGen !== null;
  }

  getSyncState(): MobileSyncState {
    return {
      syncing: this.inFlight !== null,
      phase: this.activePhase,
      days: this.activeDays,
    };
  }

  /**
   * Invalidates any in-flight sync or queued backfill phase so stale results are
   * never written after logout, region switch, or local cache clearing, AND detaches
   * `inFlight` immediately so a subsequent sync starts fresh instead of joining a cancelled one.
   */
  cancelPending(): void {
    this.generation += 1;
    this.inFlight = null;
    this.activePhase = null;
    this.activeDays = null;
    this.activeIncremental = false;
    this.initialSyncGen = null;
    this.initialSyncPromise = null;
    this.cachedAuthExpired = false;
    this.notify();
  }

  /**
   * Cancels any active sync and clears all on-device health metrics serialized behind any
   * in-flight SQLite write so cleared data can never be resurrected by stale chunks.
   */
  async clearLocalData(): Promise<void> {
    this.cancelPending();
    await this.enqueueDbOp(async () => {
      await this.store.clearHealthMetrics();
      this.cachedLastSyncAt = null;
    });
    this.notify();
  }

  /**
   * Resets the incremental sync cursor (e.g. after switching Xiaomi regional shards)
   * without erasing cached local history.
   */
  async resetSyncCursor(): Promise<void> {
    this.cancelPending();
    await this.enqueueDbOp(async () => {
      const prev = await this.store.getSyncStatus();
      await this.store.saveSyncStatus({
        ...EMPTY_SYNC_STATUS,
        deviceModel: prev.deviceModel ?? null,
      });
      this.cachedLastSyncAt = null;
    });
    this.notify();
  }

  /**
   * Clears persisted authExpired/error flags right after a successful re-login so an
   * interrupted post-login sync can never leave auto-sync permanently disabled on disk.
   */
  async resetAuthStatus(): Promise<void> {
    this.cachedAuthExpired = false;
    this.cachedHasCreds = true;
    await this.enqueueDbOp(async () => {
      const prev = await this.store.getSyncStatus();
      await this.store.saveSyncStatus({
        ...prev,
        lastSyncStatus:
          prev.lastSyncStatus === 'error' || prev.lastSyncStatus === 'syncing'
            ? 'idle'
            : prev.lastSyncStatus,
        lastSyncError: null,
        consecutiveFailures: 0,
        authExpired: false,
      });
    });
    this.notify();
  }

  /**
   * Marks the account disconnected in memory and clears any stale 'syncing' disk state.
   */
  async markDisconnected(): Promise<void> {
    this.cancelPending();
    this.cachedHasCreds = false;
    await this.enqueueDbOp(async () => {
      const prev = await this.store.getSyncStatus();
      if (prev.lastSyncStatus === 'syncing') {
        await this.store.saveSyncStatus({
          ...prev,
          lastSyncStatus: 'idle',
        });
      }
    });
    this.notify();
  }

  notifySettingsChanged(): void {
    void this.refreshCachedSchedule().then(() => this.maybeAutoSync(7));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // isolate subscriber errors
      }
    }
  }

  async syncNow(
    days = 7,
    phase: MobileSyncPhase = 'manual',
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const clampedDays = Math.min(60, Math.max(1, Math.round(days)));
    const incremental = Boolean(options.incremental);
    const expectedGen = this.generation;
    while (this.inFlight) {
      // Only coalesce if existing sync already covers this request's day window & mode
      const existingCovers =
        (this.activeDays ?? 0) >= clampedDays && (!this.activeIncremental || incremental);
      if (existingCovers) {
        return this.inFlight;
      }
      await this.inFlight.catch(() => undefined);
      if (this.generation !== expectedGen) {
        return {
          heartRate: 0,
          restingHr: 0,
          sleep: 0,
          hrvSessionsFound: 0,
          spo2: 0,
          steps: 0,
          calories: 0,
          workouts: 0,
        };
      }
    }

    this.activePhase = phase;
    this.activeDays = clampedDays;
    this.activeIncremental = incremental;
    const promise = this.executeSync(clampedDays, expectedGen, { incremental }).finally(() => {
      if (this.inFlight === promise) {
        this.inFlight = null;
        this.activePhase = null;
        this.activeDays = null;
        this.activeIncremental = false;
        this.notify();
      }
    });
    this.inFlight = promise;
    this.notify();
    return promise;
  }

  /**
   * Two-phase initial sync right after Xiaomi sign-in:
   * 1. Quick 3-day sync so Today's Recovery, Strain, Sleep & Vitals populate within seconds.
   * 2. Full 60-day background backfill immediately afterward to establish rolling baselines & Trends.
   */
  async syncInitial(): Promise<void> {
    const expectedGen = this.generation;
    this.initialSyncGen = expectedGen;
    const run = (async () => {
      try {
        try {
          await this.syncNow(3, 'quick');
        } catch (err) {
          if (this.initialSyncGen === expectedGen) this.initialSyncGen = null;
          this.notify();
          console.error('[MiBand Pulse Mobile] Quick initial sync failed:', (err as Error).message);
          return;
        }

        // Abort backfill if user disconnected, switched region, or cleared cache mid-sync
        if (this.generation !== expectedGen) {
          if (this.initialSyncGen === expectedGen) this.initialSyncGen = null;
          this.notify();
          return;
        }
        const stillConnected = await this.credentials.loadCredentials();
        if (!stillConnected || this.generation !== expectedGen) {
          if (this.initialSyncGen === expectedGen) this.initialSyncGen = null;
          this.notify();
          return;
        }

        try {
          await this.syncNow(60, 'backfill');
        } catch (err) {
          console.error('[MiBand Pulse Mobile] 60-day background backfill failed:', (err as Error).message);
        }
      } finally {
        if (this.initialSyncGen === expectedGen) {
          this.initialSyncGen = null;
        }
      }
    })();
    const tracked = run.finally(() => {
      if (this.initialSyncPromise === tracked) {
        this.initialSyncPromise = null;
      }
    });
    this.initialSyncPromise = tracked;
    return tracked;
  }

  private async executeSync(
    days: number,
    expectedGen: number,
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const creds = await this.credentials.loadCredentials();
    if (!creds) {
      this.cachedHasCreds = false;
      throw new Error('Mi Fitness account is not connected.');
    }
    this.cachedHasCreds = true;
    // Backfill `last_mi_user_id` for users upgraded from v0.1.7 so switching Mi accounts clears old SQLite rows.
    if (creds.userId && !(await this.store.getLastMiUserId())) {
      await this.store.setLastMiUserId(creds.userId);
    }

    const timeZone = this.getTimeZone();
    const attemptAt = Math.floor(Date.now() / 1000);
    const prevStatus = await this.store.getSyncStatus();
    const sinceSec =
      options.incremental && prevStatus.lastSyncAt && prevStatus.lastSyncStatus === 'ok'
        ? prevStatus.lastSyncAt
        : undefined;
    const lastHrDataSec = sinceSec
      ? ((await this.store.getLatestHeartRateTimestamp()) ?? undefined)
      : undefined;

    await this.enqueueDbOp(async () => {
      if (this.generation !== expectedGen) return;
      await this.store.saveSyncStatus({
        ...prevStatus,
        lastSyncStatus: 'syncing',
        lastSyncError: null,
        lastAttemptAt: attemptAt,
        consecutiveFailures: 0,
        authExpired: false,
      });
    });

    // Unlocked variant MUST be called when already inside `enqueueDbOp` to prevent re-entrant deadlock.
    // Guarded by `lastAttemptAt === attemptAt && this.inFlight === null` so a cancelled sync never
    // clobbers a newer sync's or cleared account's sync_status.
    const restoreSyncStatusUnlocked = async () => {
      const current = await this.store.getSyncStatus();
      if (
        current.lastSyncStatus === 'syncing' &&
        current.lastAttemptAt === attemptAt &&
        this.inFlight === null
      ) {
        await this.store.saveSyncStatus({
          ...prevStatus,
          lastSyncStatus: prevStatus.lastSyncStatus === 'syncing' ? 'idle' : prevStatus.lastSyncStatus,
        });
      }
    };

    const restoreIfCancelled = async () => {
      await this.enqueueDbOp(restoreSyncStatusUnlocked);
    };

    try {
      const { batch, credentials: activeCreds, credentialsUpdated } =
        await pullMiFitnessWithAutoRefresh(
          creds,
          days,
          timeZone,
          this.transport,
          {
            ...(sinceSec ? { sinceSec } : {}),
            ...(lastHrDataSec ? { lastHrDataSec } : {}),
            knownDeviceModel: prevStatus.deviceModel ?? null,
            onCredentialsRefreshed: async (refreshed) => {
              if (this.generation === expectedGen) {
                await this.credentials.saveCredentials(refreshed);
              }
            },
          },
        );

      if (this.generation !== expectedGen) {
        await restoreIfCancelled();
        return {
          heartRate: 0,
          restingHr: 0,
          sleep: 0,
          hrvSessionsFound: 0,
          spo2: 0,
          steps: 0,
          calories: 0,
          workouts: 0,
        };
      }

      if (credentialsUpdated) {
        const stillSameGen = this.generation === expectedGen;
        if (stillSameGen) {
          await this.credentials.saveCredentials(activeCreds);
        }
      }

      return await this.enqueueDbOp(async () => {
        if (this.generation !== expectedGen) {
          await restoreSyncStatusUnlocked();
          return {
            heartRate: 0,
            restingHr: 0,
            sleep: 0,
            hrvSessionsFound: 0,
            spo2: 0,
            steps: 0,
            calories: 0,
            workouts: 0,
          };
        }

        const result = await this.store.upsertBatch(
          batch,
          timeZone,
          () => this.generation !== expectedGen,
        );
        if (this.generation !== expectedGen) {
          await restoreSyncStatusUnlocked();
          return {
            heartRate: 0,
            restingHr: 0,
            sleep: 0,
            hrvSessionsFound: 0,
            spo2: 0,
            steps: 0,
            calories: 0,
            workouts: 0,
          };
        }

        const todayIso = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
        if (this.lastPrunedDate !== todayIso) {
          await this.store.pruneOldData(timeZone);
          this.lastPrunedDate = todayIso;
        }
        if (this.generation !== expectedGen) {
          await restoreSyncStatusUnlocked();
          return {
            heartRate: 0,
            restingHr: 0,
            sleep: 0,
            hrvSessionsFound: 0,
            spo2: 0,
            steps: 0,
            calories: 0,
            workouts: 0,
          };
        }

        const nowDone = Math.floor(Date.now() / 1000);
        const hasPartialFailures = (batch.failedStreams?.length ?? 0) > 0;
        // Do not advance the incremental watermark when non-critical streams failed so the next
        // sync retries the missed window instead of leaving a permanent historical gap.
        const nextLastSyncAt = hasPartialFailures ? (prevStatus.lastSyncAt ?? null) : nowDone;
        const doneStatus: SyncStatusInfo = {
          lastSyncAt: nextLastSyncAt,
          lastSyncStatus: 'ok',
          lastSyncError: null,
          lastAttemptAt: attemptAt,
          consecutiveFailures: 0,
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
          },
        };
        await this.store.saveSyncStatus(doneStatus);
        this.cachedLastSyncAt = nextLastSyncAt;
        this.cachedAuthExpired = false;
        return result;
      });
    } catch (err) {
      if (this.generation === expectedGen) {
        const message = (err as Error).message || 'Sync failed';
        const isExpired = err instanceof MiAuthExpiredError;
        if (isExpired) this.cachedAuthExpired = true;
        await this.enqueueDbOp(async () => {
          if (this.generation !== expectedGen) return;
          await this.store.saveSyncStatus({
            ...prevStatus,
            lastSyncStatus: 'error',
            lastSyncError: message,
            lastAttemptAt: attemptAt,
            consecutiveFailures: (prevStatus.consecutiveFailures ?? 0) + 1,
            authExpired: isExpired,
          });
        });
      } else {
        await restoreIfCancelled();
      }
      throw err;
    }
  }

  /**
   * Checks whether a foreground or background auto-sync is due based on the user's
   * configured sync interval and failure backoff (throttled to >= 5 min between auto runs).
   */
  async isSyncDue(nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const creds = await this.credentials.loadCredentials();
    this.cachedHasCreds = creds !== null;
    if (!creds) return false;
    const profile = await this.store.getUserProfile();
    this.cachedSyncIntervalMin = profile.syncIntervalMinutes;
    if (profile.syncIntervalMinutes <= 0) return false;

    const status = await this.store.getSyncStatus();
    this.cachedLastSyncAt = status.lastSyncAt;
    this.cachedAuthExpired = Boolean(status.authExpired);
    if (status.authExpired) return false;

    const failures = status.consecutiveFailures ?? 0;
    if (status.lastSyncStatus === 'error' && failures > 0) {
      const backoffSec =
        FAILURE_BACKOFF_SEC[Math.min(failures - 1, FAILURE_BACKOFF_SEC.length - 1)];
      const lastAttempt = status.lastAttemptAt ?? status.lastSyncAt ?? 0;
      return nowSec - lastAttempt >= backoffSec;
    }

    if (!status.lastSyncAt) return true;
    const minGapSec = Math.max(MIN_AUTO_SYNC_GAP_SEC, profile.syncIntervalMinutes * 60);
    return nowSec - status.lastSyncAt >= minGapSec;
  }

  private isProbablyDueFromCache(nowSec = Math.floor(Date.now() / 1000)): boolean {
    if (!this.cachedHasCreds || this.cachedAuthExpired || this.cachedSyncIntervalMin <= 0) {
      return false;
    }
    if (!this.cachedLastSyncAt) return true;
    const minGapSec = Math.max(MIN_AUTO_SYNC_GAP_SEC, this.cachedSyncIntervalMin * 60);
    return nowSec - this.cachedLastSyncAt >= minGapSec;
  }

  async maybeAutoSync(days = 7): Promise<boolean> {
    if (this.inFlight) return false;
    const due = await this.isSyncDue();
    if (!due) return false;
    try {
      await this.syncNow(days, 'auto', { incremental: true });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Hooks Capacitor native App lifecycle:
   * - Foreground launch, resume & periodic 60s foreground check: triggers throttled auto-sync.
   * - True background transition (`pause`): immediately claims OS BackgroundTask with a
   *   single-task lock and 24s safety timeout so iOS always receives `BackgroundTask.finish`.
   */
  attachLifecycleHooks(): void {
    if (this.lifecycleAttached) return;
    this.lifecycleAttached = true;

    void this.refreshCachedSchedule().then(() => this.maybeAutoSync(7));

    // Lightweight foreground interval so leaving the app open honors syncIntervalMinutes
    if (typeof globalThis.setInterval === 'function' && !this.fgTimer) {
      this.fgTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        void this.maybeAutoSync(7);
      }, 60 * 1000);
    }

    if (!Capacitor.isNativePlatform()) {
      return;
    }

    void App.addListener('resume', () => {
      void this.maybeAutoSync(7);
    });

    // Listen to `pause` (true backgrounding, not Control Center / Notification Center resignActive)
    void App.addListener('pause', () => {
      if (this.activeBgTask) return;
      const shouldClaim = this.isInitialSyncing() || this.isProbablyDueFromCache();
      if (!shouldClaim) return;

      this.activeBgTask = true;
      let taskId: string | null = null;
      let finishRequested = false;

      const finishTask = () => {
        finishRequested = true;
        if (taskId) {
          const id = taskId;
          taskId = null;
          this.activeBgTask = false;
          BackgroundTask.finish({ taskId: id });
        }
      };

      void BackgroundTask.beforeExit(async () => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          const activeWork = this.initialSyncPromise ?? this.inFlight;
          const work = activeWork
            ? activeWork.catch(() => undefined)
            : this.maybeAutoSync(7).catch(() => undefined);
          await Promise.race([
            work,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, BG_TASK_SAFE_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
          finishTask();
        }
      })
        .then((id) => {
          taskId = id;
          if (finishRequested) {
            finishTask();
          }
        })
        .catch(() => {
          this.activeBgTask = false;
        });
    });
  }
}
