import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect } from 'react';
import { ApiAuthError, type PulseApiClient } from '../lib/api';
import { getLocalApiAdapter, isStandaloneMobile, type MobileSyncState } from '../lib/localAdapter';
import type { DailyOverview } from '../lib/types';

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

interface UseSyncPollingOptions {
  api: PulseApiClient | null;
  hasSession: boolean;
  dayData: DailyOverview | null;
  dayDataRef: MutableRefObject<DailyOverview | null>;
  selectedDateRef: MutableRefObject<string>;
  todayDateRef: MutableRefObject<string>;
  trendDaysRef: MutableRefObject<number>;
  setDayData: Dispatch<SetStateAction<DailyOverview | null>>;
  setMobileSyncState: Dispatch<SetStateAction<MobileSyncState>>;
  invalidateCaches: () => void;
  loadDashboard: (dateOverride?: string, options?: { bypassCache?: boolean }) => Promise<void>;
  loadTrends: (daysCount: number, options?: { bypassCache?: boolean }) => Promise<void>;
  onSessionExpired: () => void;
}

/**
 * Coordinates both standalone mobile sync-state subscriptions and Server-mode
 * lightweight `GET /api/mi/status` polling while a background sync is active.
 */
export function useSyncPolling({
  api,
  hasSession,
  dayData,
  dayDataRef,
  selectedDateRef,
  todayDateRef,
  trendDaysRef,
  setDayData,
  setMobileSyncState,
  invalidateCaches,
  loadDashboard,
  loadTrends,
  onSessionExpired,
}: UseSyncPollingOptions): void {
  // Refresh dashboard & live sync indicator when standalone mobile sync starts or completes
  useEffect(() => {
    const adapter = getLocalApiAdapter();
    if (!adapter?.subscribeDataUpdated || !api) return;
    const syncSnapshot = () => {
      const next = adapter.getSyncState?.() ?? { syncing: false, phase: null, days: null };
      setMobileSyncState(next);
      return next;
    };
    syncSnapshot();
    return adapter.subscribeDataUpdated(() => {
      const next = syncSnapshot();
      if (!next.syncing) {
        invalidateCaches();
        const curSelected = selectedDateRef.current;
        const curToday = todayDateRef.current;
        void loadDashboard(curSelected && curSelected !== curToday ? curSelected : undefined, {
          bypassCache: true,
        });
        void loadTrends(trendDaysRef.current, { bypassCache: true });
      }
    });
  }, [
    api,
    invalidateCaches,
    loadDashboard,
    loadTrends,
    selectedDateRef,
    setMobileSyncState,
    todayDateRef,
    trendDaysRef,
  ]);

  const shouldPollServerSync =
    !isStandaloneMobile() &&
    Boolean(api) &&
    hasSession &&
    Boolean(dayData?.syncing || dayData?.syncStatus?.lastSyncStatus === 'syncing');

  // Poll lightweight GET /api/mi/status (paused when hidden) instead of hammering full
  // /dashboard/today + /dashboard/trends every 2.5s; refresh dashboard once sync settles.
  useEffect(() => {
    if (!shouldPollServerSync || !api) return;
    let active = true;
    let timerId: number | null = null;
    let controller: AbortController | null = null;
    let lastSeenSyncAt = dayDataRef.current?.syncStatus?.lastSyncAt ?? null;

    const scheduleNext = () => {
      if (!active) return;
      timerId = window.setTimeout(pollOnce, 2500);
    };

    const pollOnce = () => {
      if (!active) return;
      if (document.visibilityState !== 'visible') {
        scheduleNext();
        return;
      }
      controller?.abort();
      controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      void api
        .getMiStatus(controller?.signal)
        .then((status) => {
          if (!active) return;
          const stillSyncing =
            Boolean(status.syncing) || status.syncStatus?.lastSyncStatus === 'syncing';
          const nextSyncAt = status.syncStatus?.lastSyncAt ?? null;
          const progressed = nextSyncAt !== lastSeenSyncAt;
          if (progressed) {
            lastSeenSyncAt = nextSyncAt;
          }
          if (!stillSyncing) {
            setDayData((prev) =>
              prev && (prev.syncing || prev.syncStatus?.lastSyncStatus === 'syncing')
                ? { ...prev, syncing: false, syncStatus: status.syncStatus }
                : prev,
            );
          }
          if (!stillSyncing || progressed) {
            invalidateCaches();
            const curSelected = selectedDateRef.current;
            const curToday = todayDateRef.current;
            void loadDashboard(curSelected && curSelected !== curToday ? curSelected : undefined, {
              bypassCache: true,
            });
            void loadTrends(trendDaysRef.current, { bypassCache: true });
          }
          if (stillSyncing) {
            scheduleNext();
          }
        })
        .catch((err) => {
          if (!active || isAbortError(err)) return;
          if (err instanceof ApiAuthError) {
            onSessionExpired();
            return;
          }
          scheduleNext();
        });
    };

    scheduleNext();
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
        pollOnce();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      if (timerId !== null) window.clearTimeout(timerId);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    shouldPollServerSync,
    api,
    dayDataRef,
    onSessionExpired,
    invalidateCaches,
    loadDashboard,
    loadTrends,
    selectedDateRef,
    setDayData,
    todayDateRef,
    trendDaysRef,
  ]);
}
