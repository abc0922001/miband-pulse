import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Check,
  ChevronDown,
  Download,
  Flame,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  User,
  X,
} from 'lucide-react';
import { ApiAuthError, pingServer, PulseApiClient } from './lib/api';
import {
  collectAnalyticsSnapshot,
  isAnalyticsEnabled,
  trackHeartbeat,
  trackSyncFailure,
} from './lib/analytics';
import {
  checkForAppUpdate,
  dismissUpdateVersion,
  isNightlyVersion,
  isUpdateDismissed,
  resolveUpdateDownloadUrl,
  UpdateCheckResult,
} from './lib/appUpdate';
import {
  DemoPreviewPreset,
  getDemoPreviewDate,
  IS_DEMO_MODE,
  parseDemoPreviewParam,
} from './lib/demoMode';
import { getLocalApiAdapter, isStandaloneMobile, MobileSyncState } from './lib/localAdapter';
import {
  clearSession,
  loadSavedLang,
  loadSession,
  SavedSession,
  saveLang,
  saveSession,
} from './lib/connection';
import { copy, getLanguageMeta, isSupportedLang, Lang, resolveBrowserLang } from './lib/i18n';
import { applyTheme, resolveInitialTheme, subscribeSystemTheme, Theme } from './lib/theme';
import { AuthUser, DailyOverview, FamilyMemberSummary, RecoveryResult, TrendsResponse } from './lib/types';
import { LanguageSwitcher } from './components/LanguageSwitcher';
import { PullToRefresh } from './components/PullToRefresh';
import { BeforeInstallPromptEvent, InstallBanner } from './components/InstallBanner';
import { TodayView } from './components/TodayView';

const TrendsView = lazy(() =>
  import('./components/TrendsView').then((m) => ({ default: m.TrendsView })),
);
const ActivityView = lazy(() =>
  import('./components/ActivityView').then((m) => ({ default: m.ActivityView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const UnlockScreen = lazy(() =>
  import('./components/UnlockScreen').then((m) => ({ default: m.UnlockScreen })),
);

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

type Tab = 'today' | 'trends' | 'activity' | 'settings';

function shiftIsoDate(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function resolveInitialTab(): Tab {
  const param = new URLSearchParams(window.location.search).get('tab');
  return param === 'today' || param === 'trends' || param === 'activity' || param === 'settings'
    ? param
    : 'today';
}

function resolveInitialLang(): Lang {
  const param = new URLSearchParams(window.location.search).get('lang');
  if (param) {
    if (isSupportedLang(param)) return param;
    const normalized = param.trim().toLowerCase();
    if (normalized === 'en' || normalized.startsWith('zh')) {
      return resolveBrowserLang(param);
    }
  }
  return loadSavedLang();
}

export function App() {
  const standalone = isStandaloneMobile();
  const [lang, setLang] = useState<Lang>(resolveInitialLang);
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);
  // Pre-populate open session synchronously in standalone mobile mode (no cold-boot flash)
  const [booting, setBooting] = useState(() => !standalone);
  const [session, setSession] = useState<SavedSession | null>(() =>
    standalone ? { token: '', authRequired: false, user: null } : null,
  );
  const [hasPasswordAuth, setHasPasswordAuth] = useState(!standalone);
  const [multiUser, setMultiUser] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [familyUsers, setFamilyUsers] = useState<FamilyMemberSummary[]>([]);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>(resolveInitialTab);
  const [todayDate, setTodayDate] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [dayData, setDayData] = useState<DailyOverview | null>(null);
  const [trends, setTrends] = useState<TrendsResponse | null>(null);
  const [trendDays, setTrendDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [trendsLoading, setTrendsLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mobileSyncState, setMobileSyncState] = useState<MobileSyncState>(() =>
    getLocalApiAdapter()?.getSyncState?.() ?? { syncing: false, phase: null, days: null },
  );
  const [updateCheck, setUpdateCheck] = useState<UpdateCheckResult | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  const headerRef = useRef<HTMLElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const dashReqIdRef = useRef(0);
  const trendsReqIdRef = useRef(0);
  const metaReqIdRef = useRef(0);
  const dashAbortRef = useRef<AbortController | null>(null);
  const trendsAbortRef = useRef<AbortController | null>(null);
  const dayCacheRef = useRef<Map<string, DailyOverview>>(new Map());
  const trendsCacheRef = useRef<Map<number, TrendsResponse>>(new Map());
  const switchingUserRef = useRef(false);
  const initialDashLoadedRef = useRef(false);
  const initialDemoPreviewRef = useRef<DemoPreviewPreset | null>(
    parseDemoPreviewParam(window.location.search),
  );
  const dayDataRef = useRef<DailyOverview | null>(dayData);
  dayDataRef.current = dayData;
  const selectedDateRef = useRef(selectedDate);
  selectedDateRef.current = selectedDate;
  const todayDateRef = useRef(todayDate);
  todayDateRef.current = todayDate;
  const trendDaysRef = useRef(trendDays);
  trendDaysRef.current = trendDays;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const multiUserRef = useRef(multiUser);
  multiUserRef.current = multiUser;

  const api = useMemo(() => (session ? new PulseApiClient(session.token) : null), [session]);

  const handleSetLang = useCallback((next: Lang) => {
    setLang(next);
    saveLang(next);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      applyTheme(next, true);
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.lang = getLanguageMeta(lang).htmlLang;
  }, [lang]);

  useEffect(() => {
    applyTheme(theme, false);
    return subscribeSystemTheme(setTheme);
  }, []);

  // Capture `beforeinstallprompt` early on mount so it isn't missed while UnlockScreen is visible
  useEffect(() => {
    if (IS_DEMO_MODE || isStandaloneMobile()) return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferredInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  // Hide the fixed mobile bottom tab bar while an on-screen soft keyboard is open.
  // Tracks baseline viewport height per orientation width so Android `adjustResize`
  // (where window.innerHeight shrinks alongside visualViewport.height) is detected reliably.
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    let focusOutRaf: number | null = null;
    let lastWidth = Math.round(vv.width);
    let baselineHeight = Math.max(window.innerHeight, vv.height);
    const updateKeyboard = () => {
      const curWidth = Math.round(vv.width);
      if (Math.abs(curWidth - lastWidth) > 40) {
        lastWidth = curWidth;
        baselineHeight = Math.max(window.innerHeight, vv.height);
      } else if (vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }
      const active = document.activeElement;
      const isTextInput =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement;
      setKeyboardOpen(isTextInput && vv.height < baselineHeight * 0.78);
    };
    const onFocusOut = () => {
      if (focusOutRaf !== null) window.cancelAnimationFrame(focusOutRaf);
      focusOutRaf = window.requestAnimationFrame(() => {
        focusOutRaf = null;
        updateKeyboard();
      });
    };
    vv.addEventListener('resize', updateKeyboard);
    document.addEventListener('focusin', updateKeyboard);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      if (focusOutRaf !== null) window.cancelAnimationFrame(focusOutRaf);
      vv.removeEventListener('resize', updateKeyboard);
      document.removeEventListener('focusin', updateKeyboard);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Toggle pinned header border/shadow via DOM ref so scrolling never re-renders <App>
  useEffect(() => {
    let wasScrolled = false;
    function onScroll() {
      const scrolled = window.scrollY > 6;
      if (scrolled === wasScrolled) return;
      wasScrolled = scrolled;
      const el = headerRef.current;
      if (!el) return;
      el.classList.toggle('border-transparent', !scrolled);
      el.classList.toggle('border-zinc-200/80', scrolled);
      el.classList.toggle('shadow-2xs', scrolled);
      el.classList.toggle('dark:border-white/10', scrolled);
      el.classList.toggle('dark:shadow-none', scrolled);
    }
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Quietly send cookieless Umami heartbeats (install / daily / monthly, opt-out in Settings).
  // `daily_active` waits until Mi account setup and active initial/launch sync settle so
  // `mi_connected`, `mi_region`, and synced `has_workouts` reflect real user state.
  const apiRef = useRef<PulseApiClient | null>(null);
  apiRef.current = api;
  const clearInstallPrompt = useCallback(() => setDeferredInstallPrompt(null), []);
  const langRef = useRef(lang);
  langRef.current = lang;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const trendsRef = useRef<TrendsResponse | null>(null);
  const isAnySyncingRef = useRef(false);
  const mobileSyncStateRef = useRef(mobileSyncState);
  mobileSyncStateRef.current = mobileSyncState;
  const allowBusyFallbackRef = useRef(false);

  const sendHeartbeat = useCallback(() => {
    if (!api || !session) return;
    const phase = mobileSyncStateRef.current.phase;
    const allowBusyReturningFallback =
      allowBusyFallbackRef.current && phase !== 'quick' && phase !== 'backfill';
    void trackHeartbeat({
      lang: langRef.current,
      theme: themeRef.current,
      token: session.token,
      getSnapshot: () =>
        collectAnalyticsSnapshot(api, {
          isSyncingLocally: isAnySyncingRef.current,
          cachedToday:
            !selectedDateRef.current || selectedDateRef.current === todayDateRef.current
              ? dayDataRef.current
              : null,
          cachedTrends: trendsRef.current,
          allowBusyReturningFallback,
        }),
    });
  }, [api, session]);

  useEffect(() => {
    if (!api || !session) return;
    allowBusyFallbackRef.current = false;
    const bootTimer = window.setTimeout(sendHeartbeat, 2000);
    // Fallback for returning sessions if launch auto-sync stalls offline: still never
    // fires while unconfigured or during initial quick/backfill setup sync.
    const graceTimer = window.setTimeout(() => {
      allowBusyFallbackRef.current = true;
      sendHeartbeat();
    }, 12_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      allowBusyFallbackRef.current = false;
      window.clearTimeout(bootTimer);
      window.clearTimeout(graceTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api, session, sendHeartbeat]);

  // Quietly auto-check GitHub Releases on launch & foreground resume (cached 12h)
  useEffect(() => {
    if (IS_DEMO_MODE) return;
    let active = true;

    const runCheck = () => {
      void checkForAppUpdate()
        .then((res) => {
          if (!active) return;
          setUpdateCheck(res);
          setUpdateBannerDismissed(isUpdateDismissed(res.latest.version));
        })
        .catch(() => {
          // Offline or rate-limited: fail silently for background auto-checks
        });
    };

    const timer = window.setTimeout(runCheck, 1500);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        runCheck();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (!switcherOpen) return;
    function onDocPointerDown(e: Event) {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setSwitcherOpen(false);
    }
    function onNativeBack(e: Event) {
      e.preventDefault();
      setSwitcherOpen(false);
    }
    document.addEventListener('pointerdown', onDocPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('miband-pulse:back', onNativeBack);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('miband-pulse:back', onNativeBack);
    };
  }, [switcherOpen]);

  // Boot: probe same-origin backend and verify saved token if auth is enabled
  useEffect(() => {
    if (isStandaloneMobile()) return;
    let active = true;
    (async () => {
      const saved = loadSession();
      try {
        const ping = await pingServer(saved?.token ?? '');
        if (!active) return;
        setHasPasswordAuth(ping.hasPasswordAuth);
        setMultiUser(ping.multiUser);
        if (!ping.authRequired) {
          const openSession: SavedSession = {
            token: ping.authenticated && saved?.token ? saved.token : '',
            authRequired: false,
            user: ping.user,
          };
          saveSession(openSession);
          setSession(openSession);
          setCurrentUser(ping.user);
        } else if (ping.authenticated && saved) {
          const restored: SavedSession = {
            token: saved.token,
            authRequired: true,
            user: ping.user,
          };
          saveSession(restored);
          setSession(restored);
          setCurrentUser(ping.user);
        } else if (saved?.token) {
          clearSession();
          setUnlockError(copy[langRef.current].sessionExpiredError);
        }
      } catch {
        if (!active) return;
        setUnlockError(copy[langRef.current].serverUnreachableError);
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const invalidateCaches = useCallback(() => {
    dayCacheRef.current.clear();
    trendsCacheRef.current.clear();
  }, []);

  const handleSessionExpired = useCallback(() => {
    dashReqIdRef.current++;
    trendsReqIdRef.current++;
    metaReqIdRef.current++;
    dashAbortRef.current?.abort();
    trendsAbortRef.current?.abort();
    invalidateCaches();
    clearSession();
    setUnlockError(copy[langRef.current].sessionExpiredError);
    setActionError(null);
    setSwitcherOpen(false);
    setSyncing(false);
    setSelectedDate('');
    setTodayDate('');
    setSession(null);
    setCurrentUser(null);
    setFamilyUsers([]);
    setDayData(null);
    trendsRef.current = null;
    setTrends(null);
  }, [invalidateCaches]);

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
        setActionError(null);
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
          handleSessionExpired();
          return;
        }
        // Roll back date header if navigation failed so header never disagrees with displayed data.
        if (dateOverride && dayDataRef.current?.date) {
          setSelectedDate(dayDataRef.current.date);
        }
        setActionError(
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
    [api, handleSessionExpired],
  );

  const loadTrends = useCallback(
    async (daysCount: number, options?: { bypassCache?: boolean }) => {
      if (!api) return;
      const reqId = ++trendsReqIdRef.current;
      trendsAbortRef.current?.abort();
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      trendsAbortRef.current = controller;

      const cached = !options?.bypassCache ? trendsCacheRef.current.get(daysCount) : undefined;
      if (cached) {
        trendsRef.current = cached;
        setTrends(cached);
        setTrendsLoading(false);
      } else {
        setTrendsLoading(true);
      }

      try {
        const data = await api.getTrends(daysCount, controller?.signal);
        if (reqId !== trendsReqIdRef.current) return;
        trendsCacheRef.current.set(daysCount, data);
        trendsRef.current = data;
        setTrends(data);
      } catch (err) {
        if (reqId !== trendsReqIdRef.current || isAbortError(err)) return;
        if (err instanceof ApiAuthError) {
          handleSessionExpired();
          return;
        }
        setActionError(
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
    [api, handleSessionExpired],
  );

  const refreshFamilyMeta = useCallback(async (forceAccountFetch = false) => {
    if (!api || !session || isStandaloneMobile()) return;
    const reqId = ++metaReqIdRef.current;
    try {
      let activeUser = currentUserRef.current;
      if (forceAccountFetch || !activeUser) {
        const acc = await api.getAccount();
        if (reqId !== metaReqIdRef.current) return;
        activeUser = acc.user;
        setCurrentUser(acc.user);
      }
      const canListUsers = activeUser?.role === 'admin' || !session.authRequired;
      if (canListUsers && (multiUserRef.current || forceAccountFetch || !session.authRequired)) {
        const list = await api.listUsers();
        if (reqId !== metaReqIdRef.current) return;
        setFamilyUsers(list.users);
        setMultiUser(list.users.length > 1);
      } else if (!canListUsers) {
        setFamilyUsers([]);
      }
    } catch {
      // ignore meta errors (dashboard handlers deal with 401)
    }
  }, [api, session]);

  useEffect(() => {
    setSyncing(false);
    if (!api) return;
    let active = true;
    initialDashLoadedRef.current = false;
    void loadDashboard(undefined, { bypassCache: true }).finally(() => {
      if (!active) return;
      initialDashLoadedRef.current = true;
      // Defer Trends load off the critical Today render path so Today paints first
      void loadTrends(trendDaysRef.current);
    });
    void refreshFamilyMeta();
    return () => {
      active = false;
      dashAbortRef.current?.abort();
      trendsAbortRef.current?.abort();
    };
  }, [api, loadDashboard, loadTrends, refreshFamilyMeta]);

  useEffect(() => {
    if (!api) return;
    if (initialDashLoadedRef.current || tab === 'trends' || tab === 'activity') {
      void loadTrends(trendDays);
    }
  }, [api, loadTrends, tab, trendDays]);

  // Refresh todayDate and active dashboard after midnight rollover when app/PWA stays open overnight
  useEffect(() => {
    if (!api) return;
    const localIsoNow = () => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    };
    const checkRollover = () => {
      const curToday = todayDateRef.current;
      if (!curToday) return;
      const nowIso = localIsoNow();
      if (nowIso > curToday) {
        const wasOnToday = !selectedDateRef.current || selectedDateRef.current === curToday;
        invalidateCaches();
        if (wasOnToday) {
          void loadDashboard(undefined, { bypassCache: true });
        } else {
          setTodayDate(nowIso);
        }
        void loadTrends(trendDaysRef.current, { bypassCache: true });
      }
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
  }, [api, invalidateCaches, loadDashboard, loadTrends]);

  const isAnySyncing = syncing || mobileSyncState.syncing;
  const effectiveSyncing = isAnySyncing || Boolean(dayData?.syncing);
  isAnySyncingRef.current = effectiveSyncing;

  const prevHeartbeatSignalRef = useRef({
    connected: false,
    syncing: false,
    lastSyncAt: null as number | null,
  });

  useEffect(() => {
    if (!api || !session) {
      prevHeartbeatSignalRef.current = { connected: false, syncing: false, lastSyncAt: null };
      return;
    }
    if (!dayData) return;
    const connected = Boolean(dayData.miConnected);
    const lastSyncAt = dayData.syncStatus?.lastSyncAt ?? null;
    const prev = prevHeartbeatSignalRef.current;
    prevHeartbeatSignalRef.current = { connected, syncing: effectiveSyncing, lastSyncAt };

    const becameConnectedAndIdle = !prev.connected && connected && !effectiveSyncing;
    const finishedSyncing = prev.syncing && !effectiveSyncing && connected;
    const completedFirstSync = prev.lastSyncAt === null && lastSyncAt !== null && connected;
    if (becameConnectedAndIdle || finishedSyncing || completedFirstSync) {
      sendHeartbeat();
    }
  }, [api, session, dayData, effectiveSyncing, sendHeartbeat]);

  const shouldPollServerSync =
    !isStandaloneMobile() &&
    Boolean(api) &&
    Boolean(session) &&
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
            // Reconcile local syncing flag immediately so a transient dashboard reload failure
            // cannot leave the header spinner wedged forever.
            setDayData((prev) =>
              prev && prev.syncing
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
            handleSessionExpired();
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
  }, [shouldPollServerSync, api, handleSessionExpired, invalidateCaches, loadDashboard, loadTrends]);

  // Handle native hardware back button (Android): return to Today tab before exiting
  useEffect(() => {
    function onNativeBack(e: Event) {
      if (e.defaultPrevented) return;
      if (tab !== 'today') {
        e.preventDefault();
        setTab('today');
        window.scrollTo({ top: 0 });
      }
    }
    window.addEventListener('miband-pulse:back', onNativeBack);
    return () => window.removeEventListener('miband-pulse:back', onNativeBack);
  }, [tab]);

  const handleSelectTab = useCallback(
    (next: Tab) => {
      if (next === tab) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      setTab(next);
      window.scrollTo({ top: 0 });
    },
    [tab],
  );

  async function handleSyncNow() {
    const activeApi = apiRef.current;
    if (!activeApi) return;
    setActionError(null);
    setSyncing(true);
    try {
      await activeApi.syncNow(7);
      if (apiRef.current !== activeApi) return;
      // Standalone mobile triggers reload via subscribeDataUpdated when sync finishes
      if (!isStandaloneMobile()) {
        invalidateCaches();
        const curSelected = selectedDateRef.current;
        const curToday = todayDateRef.current;
        await Promise.all([
          loadDashboard(curSelected && curSelected !== curToday ? curSelected : undefined, {
            bypassCache: true,
          }),
          loadTrends(trendDaysRef.current, { bypassCache: true }),
        ]);
      }
    } catch (err) {
      if (apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        handleSessionExpired();
        return;
      }
      const errMsg = err instanceof Error ? err.message : String(err ?? 'Sync failed');
      setActionError(`${copy[lang].syncFailedPrefix}${errMsg}`);
      // Errors surfaced in banner + Settings sync status; also report coarse failure category once/day.
      if (!IS_DEMO_MODE && isAnalyticsEnabled()) {
        const failedStatus = {
          lastSyncAt: dayData?.syncStatus?.lastSyncAt ?? null,
          lastSyncStatus: 'error' as const,
          lastSyncError: errMsg,
          lastCounts: null,
        };
        void activeApi
          .getMiStatus()
          .then((status) => trackSyncFailure(failedStatus, status.region))
          .catch(() => trackSyncFailure(failedStatus, null));
      }
    } finally {
      if (apiRef.current === activeApi) {
        setSyncing(false);
      }
    }
  }

  async function handlePullRefresh() {
    if (!apiRef.current) return;
    if (dayData?.miConnected) {
      await handleSyncNow();
      return;
    }
    const curSelected = selectedDateRef.current;
    const curToday = todayDateRef.current;
    invalidateCaches();
    await Promise.all([
      loadDashboard(curSelected && curSelected !== curToday ? curSelected : undefined, {
        bypassCache: true,
      }),
      loadTrends(trendDaysRef.current, { bypassCache: true }),
    ]);
  }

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

  function handleUnlocked(nextSession: SavedSession) {
    saveSession(nextSession);
    setUnlockError(null);
    setCurrentUser(nextSession.user ?? null);
    setSession(nextSession);
  }

  function handleLock() {
    dashReqIdRef.current++;
    trendsReqIdRef.current++;
    metaReqIdRef.current++;
    dashAbortRef.current?.abort();
    trendsAbortRef.current?.abort();
    invalidateCaches();
    clearSession();
    setActionError(null);
    setSwitcherOpen(false);
    setSyncing(false);
    setSelectedDate('');
    setTodayDate('');
    setSession(null);
    setCurrentUser(null);
    setFamilyUsers([]);
    setDayData(null);
    trendsRef.current = null;
    setTrends(null);
    setTab('today');
  }

  async function handleSwitchUser(userId: string) {
    if (!api || !session || session.authRequired || switchingUserRef.current) return;
    if (userId === currentUser?.id) {
      setSwitcherOpen(false);
      return;
    }
    switchingUserRef.current = true;
    setSwitcherOpen(false);
    try {
      const switched = await api.switchUser(userId);
      dashReqIdRef.current++;
      trendsReqIdRef.current++;
      metaReqIdRef.current++;
      dashAbortRef.current?.abort();
      trendsAbortRef.current?.abort();
      invalidateCaches();
      const nextSession: SavedSession = {
        token: switched.token,
        authRequired: false,
        user: switched.user,
      };
      saveSession(nextSession);
      setSyncing(false);
      setActionError(null);
      setDayData(null);
      trendsRef.current = null;
      setTrends(null);
      setSelectedDate('');
      setTodayDate('');
      setCurrentUser(switched.user);
      setSession(nextSession);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : copy[lang].serverUnreachableError);
    } finally {
      switchingUserRef.current = false;
    }
  }

  function handleSessionTokenChanged(newToken: string, updatedUser?: AuthUser) {
    if (!session) return;
    const nextSession: SavedSession = {
      token: newToken,
      authRequired: true,
      user: updatedUser ?? currentUser,
    };
    saveSession(nextSession);
    setHasPasswordAuth(true);
    if (updatedUser) setCurrentUser(updatedUser);
    setSession(nextSession);
  }

  const buildEnvVersion =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_VERSION
      ? String(import.meta.env.VITE_APP_VERSION).trim()
      : '';
  const isNightlyDemo = IS_DEMO_MODE && isNightlyVersion(buildEnvVersion);

  if (booting) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-zinc-100 text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
        <div className="flex h-11 w-11 animate-pulse items-center justify-center rounded-2xl bg-emerald-500/15 ring-1 ring-emerald-500/30 dark:ring-emerald-400/30">
          <Activity className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
        </div>
        <span className="text-xs font-medium tracking-wide">MiBand Pulse</span>
      </div>
    );
  }

  if (!session || !api) {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-zinc-100 text-sm text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
            MiBand Pulse...
          </div>
        }
      >
        <UnlockScreen
          lang={lang}
          theme={theme}
          hasPasswordAuth={hasPasswordAuth}
          multiUser={multiUser}
          initialError={unlockError}
          onUnlocked={handleUnlocked}
          onChangeLang={handleSetLang}
          onToggleTheme={handleToggleTheme}
        />
      </Suspense>
    );
  }

  const t = copy[lang];

  const navItems = [
    { id: 'today' as const, label: t.tabToday, icon: Activity },
    { id: 'trends' as const, label: t.tabTrends, icon: BarChart3 },
    { id: 'activity' as const, label: t.tabActivity, icon: Flame },
    { id: 'settings' as const, label: t.tabSettings, icon: Settings },
  ];

  const showUserBadge =
    currentUser !== null && (multiUser || currentUser.id !== 'default');
  const showSyncBanner =
    (mobileSyncState.syncing &&
      (mobileSyncState.phase === 'quick' ||
        mobileSyncState.phase === 'backfill' ||
        (!syncing && mobileSyncState.phase === 'auto'))) ||
    (!isStandaloneMobile() && !syncing && Boolean(dayData?.syncing));

  const syncBannerText =
    mobileSyncState.phase === 'quick'
      ? t.syncBannerQuick
      : mobileSyncState.phase === 'backfill'
        ? t.syncBannerBackfill
        : t.syncBannerSyncing;

  return (
    <div className="min-h-screen">
      {/* Pinned App Bar (fixed + solid opaque background for crisp rendering & iOS 26/27 status bar color extension) */}
      <header
        ref={headerRef}
        className="safe-header-top fixed inset-x-0 top-0 z-30 border-b border-transparent bg-zinc-100 transition-[border-color,box-shadow] duration-200 dark:bg-zinc-950"
      >
        <div className="safe-x relative z-10 mx-auto flex h-[52px] max-w-6xl items-center justify-between gap-1 sm:gap-2 md:grid md:h-[56px] md:grid-cols-[1fr_auto_1fr] md:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2 justify-self-start">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 ring-1 ring-emerald-500/30 dark:ring-emerald-400/30 sm:h-8 sm:w-8 sm:rounded-xl">
              <Activity className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 sm:h-4 sm:w-4" />
            </div>
            <span className="truncate whitespace-nowrap text-[14px] font-bold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-base md:text-lg">
              {t.appName}
            </span>
            {IS_DEMO_MODE && (
              <a
                href={isNightlyDemo ? '../../' : '../'}
                title={isNightlyDemo ? `MiBand Pulse v${buildEnvVersion}` : 'MiBand Pulse'}
                className={`shrink-0 rounded-md border px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide sm:px-1.5 sm:text-[10px] sm:tracking-wider ${
                  isNightlyDemo
                    ? 'border-violet-500/35 bg-violet-500/12 text-violet-700 hover:bg-violet-500/20 dark:border-violet-400/35 dark:bg-violet-400/12 dark:text-violet-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300'
                }`}
              >
                {isNightlyDemo ? 'Nightly' : 'Demo'}
              </a>
            )}
          </div>

          {/* Tablet & Desktop segmented navigation (strictly centered) */}
          <nav
            aria-label="Primary"
            className="hidden items-center gap-1 justify-self-center rounded-2xl border border-zinc-200 bg-white/90 p-1 shadow-xs dark:border-white/10 dark:bg-zinc-900/80 dark:shadow-none md:flex"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  className={`flex items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-medium transition lg:px-3.5 ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-400 dark:ring-emerald-400/25'
                      : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-100'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-1 sm:gap-2 justify-self-end">
            {showUserBadge && (
              <div ref={switcherRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    if (!session.authRequired && familyUsers.length > 1) {
                      setSwitcherOpen((v) => !v);
                    } else {
                      handleSelectTab('settings');
                    }
                  }}
                  aria-label={t.switchMemberLabel}
                  aria-haspopup={!session.authRequired && familyUsers.length > 1 ? 'menu' : undefined}
                  aria-expanded={!session.authRequired && familyUsers.length > 1 ? switcherOpen : undefined}
                  className="flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 text-[11px] font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:shadow-none dark:hover:bg-zinc-800 sm:px-2"
                >
                  <User className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="max-w-[40px] truncate sm:max-w-[84px]">{currentUser.displayName}</span>
                  {!session.authRequired && familyUsers.length > 1 && (
                    <ChevronDown className="h-3 w-3 shrink-0 text-zinc-400" />
                  )}
                </button>

                {switcherOpen && !session.authRequired && familyUsers.length > 1 && (
                  <div className="absolute right-0 top-10 z-40 w-44 rounded-xl border border-zinc-200 bg-white p-1 shadow-xl dark:border-white/10 dark:bg-zinc-900">
                    {familyUsers.map((member) => {
                      const active = member.id === currentUser.id;
                      return (
                        <button
                          key={member.id}
                          type="button"
                          onClick={() => void handleSwitchUser(member.id)}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            active
                              ? 'bg-emerald-500/15 font-medium text-emerald-700 dark:text-emerald-400'
                              : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
                          }`}
                        >
                          <span className="truncate">{member.displayName}</span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={t.toggleTheme}
              title={t.toggleTheme}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 shadow-xs transition active:scale-95 hover:bg-zinc-100 hover:text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
            >
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Moon className="h-3.5 w-3.5 text-indigo-600" />
              )}
            </button>
            <LanguageSwitcher lang={lang} onChangeLang={handleSetLang} size="sm" />
          </div>
        </div>

        {/* Hairline sync progress indicator along pinned header bottom edge */}
        {effectiveSyncing && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[2px] overflow-hidden bg-emerald-500/15 dark:bg-emerald-400/15"
          >
            <div className="animate-sync-slide h-full w-1/3 rounded-full bg-gradient-to-r from-emerald-500 via-cyan-400 to-emerald-500" />
          </div>
        )}
      </header>

      {/* Main Content Container */}
      <div className="safe-header-spacer">
        <div className="safe-x mx-auto max-w-6xl pt-3 md:px-6 md:pt-4 lg:px-8">
          {!IS_DEMO_MODE && !isStandaloneMobile() && (
            <InstallBanner
              lang={lang}
              deferredPrompt={deferredInstallPrompt}
              onClearPrompt={clearInstallPrompt}
            />
          )}

          {/* Dismissible action error banner (Sync Now / Switch User) */}
          {actionError && (
            <div
              role="alert"
              className="mb-3 flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-400/25 dark:text-rose-300"
            >
              <span className="min-w-0 break-words leading-snug">{actionError}</span>
              <button
                type="button"
                aria-label={t.dismiss}
                onClick={() => setActionError(null)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg hover:bg-rose-500/15"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Non-blocking live sync banner for initial quick sync & 60d background backfill */}
          {showSyncBanner && (
            <div
              role="status"
              aria-live="polite"
              className="mb-3 flex items-center gap-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-400/20 dark:bg-emerald-500/12 dark:text-emerald-200"
            >
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-600 dark:text-emerald-400" />
              <span className="leading-snug">{syncBannerText}</span>
            </div>
          )}

          {/* Automatic update notification banner */}
          {updateCheck?.hasUpdate && !updateBannerDismissed && (
            <div
              role="status"
              className="mb-3 flex items-center justify-between gap-3 rounded-2xl border border-cyan-500/30 bg-cyan-500/10 px-3.5 py-2.5 dark:border-cyan-400/25 dark:bg-cyan-500/12"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <Download className="mt-0.5 h-4 w-4 shrink-0 text-cyan-600 dark:text-cyan-400" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-cyan-900 dark:text-cyan-100">
                    {t.updateAvailableBanner.replace('{version}', updateCheck.latest.version)}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-cyan-800/85 dark:text-cyan-200/80">
                    {getLocalApiAdapter()?.platform === 'android' && updateCheck.latest.apkUrl
                      ? t.updateBannerAndroidHint
                      : getLocalApiAdapter()?.platform === 'ios' && updateCheck.latest.ipaUrl
                        ? t.updateBannerIosHint
                        : t.updateBannerGenericHint}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <a
                  href={resolveUpdateDownloadUrl(
                    updateCheck.latest,
                    getLocalApiAdapter()?.platform ?? null,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg bg-cyan-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition active:scale-95 hover:bg-cyan-500 dark:bg-cyan-400 dark:text-zinc-950 dark:hover:bg-cyan-300"
                >
                  {getLocalApiAdapter()?.platform === 'android' && updateCheck.latest.apkUrl
                    ? t.updateDownloadApkBtn
                    : getLocalApiAdapter()?.platform === 'ios' && updateCheck.latest.ipaUrl
                      ? t.updateDownloadIpaBtn
                      : t.updateOpenReleaseBtn}
                </a>
                <button
                  type="button"
                  aria-label={t.dismiss}
                  onClick={() => {
                    dismissUpdateVersion(updateCheck.latest.version);
                    setUpdateBannerDismissed(true);
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-cyan-700/70 transition hover:bg-cyan-500/15 hover:text-cyan-900 dark:text-cyan-300/70 dark:hover:bg-cyan-400/15 dark:hover:text-cyan-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          <PullToRefresh
            enabled={tab === 'today' || tab === 'trends' || tab === 'activity'}
            refreshing={isAnySyncing}
            pullLabel={t.pullToRefresh}
            releaseLabel={t.releaseToRefresh}
            refreshingLabel={t.refreshingData}
            onRefresh={handlePullRefresh}
          >
            <main className="safe-main-bottom">
              {tab === 'today' && (
                <TodayView
                  lang={lang}
                  data={dayData}
                  loading={loading}
                  syncing={effectiveSyncing}
                  selectedDate={selectedDate || dayData?.date || todayDate}
                  todayDate={todayDate}
                  dayZones={dayZones}
                  isToday={!selectedDate || selectedDate === todayDate}
                  onShiftDate={handleShiftDate}
                  onSelectDate={handleSelectDate}
                  onGoToday={handleGoToday}
                  onSyncNow={handleSyncNow}
                  onGoSettings={() => handleSelectTab('settings')}
                />
              )}
              {tab === 'trends' && (
                <Suspense
                  fallback={
                    <div className="space-y-4">
                      <div className="h-36 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                      <div className="h-56 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                    </div>
                  }
                >
                  <TrendsView
                    lang={lang}
                    trends={trends}
                    days={trendDays}
                    loading={trendsLoading}
                    onChangeDays={(d) => setTrendDays(d)}
                  />
                </Suspense>
              )}
              {tab === 'activity' && (
                <Suspense
                  fallback={
                    <div className="space-y-4">
                      <div className="h-36 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                      <div className="h-56 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                    </div>
                  }
                >
                  <ActivityView
                    lang={lang}
                    trends={trends}
                    days={trendDays}
                    loading={trendsLoading}
                    onChangeDays={(d) => setTrendDays(d)}
                  />
                </Suspense>
              )}
              {tab === 'settings' && (
                <Suspense
                  fallback={
                    <div className="space-y-4">
                      <div className="h-44 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                      <div className="h-44 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                    </div>
                  }
                >
                  <SettingsView
                    key={currentUser?.id ?? 'default'}
                    lang={lang}
                    authRequired={session.authRequired}
                    api={api}
                    currentUser={currentUser}
                    updateCheck={updateCheck}
                    onUpdateChecked={(next) => {
                      setUpdateCheck(next);
                      if (next.hasUpdate) {
                        setUpdateBannerDismissed(false);
                      }
                    }}
                    onLock={handleLock}
                    onUnauthorized={handleSessionExpired}
                    onDataChanged={() => {
                      invalidateCaches();
                      void loadDashboard(undefined, { bypassCache: true });
                      void loadTrends(trendDays, { bypassCache: true });
                      void refreshFamilyMeta(true);
                    }}
                    onMiConnected={() => {
                      invalidateCaches();
                      const adapter = getLocalApiAdapter();
                      if (adapter?.getSyncState) {
                        setMobileSyncState(adapter.getSyncState());
                      }
                      void loadDashboard(undefined, { bypassCache: true });
                      void loadTrends(trendDays, { bypassCache: true });
                      void refreshFamilyMeta(true);
                      window.setTimeout(sendHeartbeat, 400);
                      setTab('today');
                      window.scrollTo({ top: 0 });
                    }}
                    onChangeLang={handleSetLang}
                    onUserUpdated={(u) => setCurrentUser(u)}
                    onSessionTokenChanged={handleSessionTokenChanged}
                    onUsersChanged={() => {
                      void refreshFamilyMeta(true);
                    }}
                  />
                </Suspense>
              )}
            </main>
          </PullToRefresh>
        </div>
      </div>

      {/* Mobile Bottom Tab Bar (hidden while on-screen soft keyboard is active) */}
      {!keyboardOpen && (
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200/85 bg-white dark:border-white/10 dark:bg-zinc-950 md:hidden">
        <div className="mx-auto grid max-w-lg grid-cols-4 px-2 pt-1.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTab(item.id)}
                className={`flex flex-col items-center gap-0.5 py-1 text-[11px] font-medium transition active:scale-95 ${
                  active
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300'
                }`}
              >
                <span
                  className={`flex h-7 w-12 items-center justify-center rounded-full transition-colors ${
                    active ? 'bg-emerald-500/12 dark:bg-emerald-400/15' : 'bg-transparent'
                  }`}
                >
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
      )}
    </div>
  );
}
