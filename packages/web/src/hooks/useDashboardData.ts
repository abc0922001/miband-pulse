import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isAnalyticsEnabled, trackSyncFailure } from '../lib/analytics';
import { ApiAuthError, type PulseApiClient } from '../lib/api';
import {
  type DemoPreviewPreset,
  getDemoPreviewDate,
  IS_DEMO_MODE,
  parseDemoPreviewParam,
} from '../lib/demoMode';
import { shiftIsoDate } from '../lib/format';
import { copy, type Lang } from '../lib/i18n';
import type { DailyOverview, RecoveryResult, TrendsResponse } from '../lib/types';

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

interface UseDashboardDataOptions {
  api: PulseApiClient | null;
  langRef: React.MutableRefObject<Lang>;
  onSessionExpired: () => void;
  onError: (msg: string | null) => void;
}

export function useDashboardData({
  api,
  langRef,
  onSessionExpired,
  onError,
}: UseDashboardDataOptions) {
  const [todayDate, setTodayDate] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [dayData, setDayData] = useState<DailyOverview | null>(null);
  const [trends, setTrends] = useState<TrendsResponse | null>(null);
  const [trendDays, setTrendDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [trendsLoading, setTrendsLoading] = useState(false);

  const dashReqIdRef = useRef(0);
  const trendsReqIdRef = useRef(0);
  const dashAbortRef = useRef<AbortController | null>(null);
  const trendsAbortRef = useRef<AbortController | null>(null);
  const dayCacheRef = useRef<Map<string, DailyOverview>>(new Map());
  const trendsCacheRef = useRef<Map<number, TrendsResponse>>(new Map());
  const initialDemoPreviewRef = useRef<DemoPreviewPreset | null>(
    typeof window !== 'undefined' ? parseDemoPreviewParam(window.location.search) : null,
  );
  const dayDataRef = useRef<DailyOverview | null>(dayData);
  dayDataRef.current = dayData;
  const trendsRef = useRef<TrendsResponse | null>(trends);
  trendsRef.current = trends;
  const selectedDateRef = useRef(selectedDate);
  selectedDateRef.current = selectedDate;
  const todayDateRef = useRef(todayDate);
  todayDateRef.current = todayDate;
  const trendDaysRef = useRef(trendDays);
  trendDaysRef.current = trendDays;

  const invalidateCaches = useCallback(() => {
    dayCacheRef.current.clear();
    trendsCacheRef.current.clear();
  }, []);

  const resetDashboardState = useCallback(() => {
    dashReqIdRef.current++;
    trendsReqIdRef.current++;
    dashAbortRef.current?.abort();
    trendsAbortRef.current?.abort();
    invalidateCaches();
    setSelectedDate('');
    setTodayDate('');
    setDayData(null);
    trendsRef.current = null;
    setTrends(null);
  }, [invalidateCaches]);

  const abortInFlight = useCallback(() => {
    dashAbortRef.current?.abort();
    trendsAbortRef.current?.abort();
  }, []);

  const loadDashboard = useCallback(
    async (dateOverride?: string, options?: { bypassCache?: boolean }) => {
      if (!api) return;
      const reqId = ++dashReqIdRef.current;
      dashAbortRef.current?.abort();
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      dashAbortRef.current = controller;

      const cacheKey = dateOverride || todayDateRef.current || '__today__';
      const cached = !options?.bypassCache ? dayCacheRef.current.get(cacheKey) : undefined;
      if (cached) {
        setDayData(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }

      try {
        const data = dateOverride
          ? await api.getDay(dateOverride, controller?.signal)
          : await api.getToday(controller?.signal);
        if (reqId !== dashReqIdRef.current) return;
        onError(null);
        dayCacheRef.current.set(data.date, data);
        if (!dateOverride) {
          dayCacheRef.current.set('__today__', data);
          setTodayDate(data.date);
          const pendingPreview = initialDemoPreviewRef.current;
          if (IS_DEMO_MODE && pendingPreview) {
            initialDemoPreviewRef.current = null;
            const previewDate = getDemoPreviewDate(data.date, pendingPreview);
            if (previewDate) {
              const previewData = await api.getDay(previewDate, controller?.signal);
              if (reqId !== dashReqIdRef.current) return;
              dayCacheRef.current.set(previewData.date, previewData);
              setSelectedDate(previewData.date);
              setDayData(previewData);
              return;
            }
          }
          setSelectedDate(data.date);
          if (data.syncStatus?.lastSyncStatus === 'error' && !IS_DEMO_MODE && isAnalyticsEnabled()) {
            const failedStatus = data.syncStatus;
            void api
              .getMiStatus()
              .then((status) => trackSyncFailure(failedStatus, status.region))
              .catch(() => trackSyncFailure(failedStatus, null));
          }
        }
        setDayData((prev) =>
          dateOverride
            ? {
                ...data,
                miConnected: data.miConnected ?? prev?.miConnected,
                syncStatus: data.syncStatus ?? prev?.syncStatus,
                syncing: data.syncing ?? prev?.syncing,
              }
            : data,
        );
      } catch (err) {
        if (reqId !== dashReqIdRef.current || isAbortError(err)) return;
        if (err instanceof ApiAuthError) {
          onSessionExpired();
          return;
        }
        // Roll back date header if navigation failed so header never disagrees with displayed data.
        if (dayDataRef.current?.date && selectedDateRef.current !== dayDataRef.current.date) {
          setSelectedDate(dayDataRef.current.date);
        }
        onError(
          err instanceof Error && err.message
            ? err.message
            : copy[langRef.current].serverUnreachableError,
        );
      } finally {
        if (reqId === dashReqIdRef.current) {
          setLoading(false);
        }
      }
    },
    [api, langRef, onError, onSessionExpired],
  );

  const loadTrends = useCallback(
    async (daysCount: number, options?: { bypassCache?: boolean }) => {
      if (!api) return;
      // Always advance reqId and cancel any in-flight request before serving cache so an
      // abandoned slower uncached range cannot resolve later and overwrite the cached view.
      const reqId = ++trendsReqIdRef.current;
      trendsAbortRef.current?.abort();
      trendsAbortRef.current = null;

      const cached = !options?.bypassCache ? trendsCacheRef.current.get(daysCount) : undefined;
      if (cached) {
        trendsRef.current = cached;
        setTrends(cached);
        setTrendsLoading(false);
        return;
      }

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      trendsAbortRef.current = controller;
      setTrendsLoading(true);

      try {
        const data = await api.getTrends(daysCount, controller?.signal);
        if (reqId !== trendsReqIdRef.current) return;
        trendsCacheRef.current.set(daysCount, data);
        trendsRef.current = data;
        setTrends(data);
      } catch (err) {
        if (reqId !== trendsReqIdRef.current || isAbortError(err)) return;
        if (err instanceof ApiAuthError) {
          onSessionExpired();
          return;
        }
        onError(
          err instanceof Error && err.message
            ? err.message
            : copy[langRef.current].serverUnreachableError,
        );
      } finally {
        if (reqId === trendsReqIdRef.current) {
          setTrendsLoading(false);
        }
      }
    },
    [api, langRef, onError, onSessionExpired],
  );

  // Refresh todayDate and active dashboard after midnight rollover when app/PWA stays open overnight.
  // Guard with local-date transitions + a 30-min cooldown so browsers ahead of the server's timezone
  // never thrash caches and refetch every 60s before the server's own midnight.
  useEffect(() => {
    if (!api) return;
    const localIsoNow = () => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    };
    let lastLocalIso = localIsoNow();
    let lastRolloverAttemptAt = 0;
    const ROLLOVER_COOLDOWN_MS = 30 * 60_000;

    const checkRollover = () => {
      const curToday = todayDateRef.current;
      if (!curToday) return;
      const nowIso = localIsoNow();
      const localDateChanged = nowIso !== lastLocalIso;
      if (localDateChanged) {
        lastLocalIso = nowIso;
      }
      if (nowIso <= curToday) return;
      const nowMs = Date.now();
      if (!localDateChanged && nowMs - lastRolloverAttemptAt < ROLLOVER_COOLDOWN_MS) {
        return;
      }
      lastRolloverAttemptAt = nowMs;
      const wasOnToday = !selectedDateRef.current || selectedDateRef.current === curToday;
      invalidateCaches();
      if (wasOnToday) {
        void loadDashboard(undefined, { bypassCache: true });
      } else {
        setTodayDate(nowIso);
      }
      void loadTrends(trendDaysRef.current, { bypassCache: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkRollover();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const interval = window.setInterval(checkRollover, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(interval);
    };
  }, [api, invalidateCaches, loadDashboard, loadTrends]);

  const handleSelectDate = useCallback(
    (isoDate: string) => {
      const curToday = todayDateRef.current;
      if (!isoDate || (curToday && isoDate > curToday)) return;
      setSelectedDate(isoDate);
      void loadDashboard(isoDate === curToday ? undefined : isoDate);
    },
    [loadDashboard],
  );

  const handleShiftDate = useCallback(
    (delta: number) => {
      const base = selectedDateRef.current || todayDateRef.current;
      if (!base) return;
      handleSelectDate(shiftIsoDate(base, delta));
    },
    [handleSelectDate],
  );

  const handleGoToday = useCallback(() => {
    const curToday = todayDateRef.current;
    if (!curToday) return;
    handleSelectDate(curToday);
  }, [handleSelectDate]);

  const dayZones = useMemo(() => {
    const map: Record<string, RecoveryResult['zone']> = {};
    for (const pt of trends?.points ?? []) {
      map[pt.date] = pt.recoveryZone;
    }
    return map;
  }, [trends]);

  return {
    todayDate,
    selectedDate,
    dayData,
    setDayData,
    trends,
    trendDays,
    setTrendDays,
    loading,
    trendsLoading,
    dayDataRef,
    trendsRef,
    selectedDateRef,
    todayDateRef,
    trendDaysRef,
    dayZones,
    invalidateCaches,
    resetDashboardState,
    abortInFlight,
    loadDashboard,
    loadTrends,
    handleSelectDate,
    handleShiftDate,
    handleGoToday,
  };
}
