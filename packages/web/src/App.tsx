import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import {
  collectAnalyticsSnapshot,
  isAnalyticsEnabled,
  trackHeartbeat,
  trackSyncFailure,
} from './lib/analytics';
import { ApiAuthError, pingServer, PulseApiClient } from './lib/api';
import { isNightlyVersion } from './lib/appUpdate';
import {
  clearSession,
  loadSession,
  resolveInitialLang,
  type SavedSession,
  saveLang,
  saveSession,
} from './lib/connection';
import { IS_DEMO_MODE } from './lib/demoMode';
import {
  copy,
  ensureLocaleLoaded,
  getLanguageMeta,
  isLocaleLoaded,
  type Lang,
} from './lib/i18n';
import {
  getLocalApiAdapter,
  IS_MOBILE_BUILD,
  isStandaloneMobile,
  type MobileSyncState,
} from './lib/localAdapter';
import { applyTheme, resolveInitialTheme, subscribeSystemTheme, type Theme } from './lib/theme';
import type { AuthUser, FamilyMemberSummary } from './lib/types';
import { AppHeader, type AppTab } from './components/layout/AppHeader';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { StatusBanners } from './components/layout/StatusBanners';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { BeforeInstallPromptEvent } from './components/InstallBanner';
import { PullToRefresh } from './components/PullToRefresh';
import { TodayView } from './components/TodayView';
import { useAppUpdate } from './hooks/useAppUpdate';
import { useDashboardData } from './hooks/useDashboardData';
import { useKeyboardOpen } from './hooks/useKeyboardOpen';
import { useSyncPolling } from './hooks/useSyncPolling';

const TrendsView = lazy(() =>
  import('./components/TrendsView').then((m) => ({ default: m.TrendsView })),
);
const ActivityView = lazy(() =>
  import('./components/ActivityView').then((m) => ({ default: m.ActivityView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const UnlockScreen = IS_MOBILE_BUILD
  ? null
  : lazy(() => import('./components/UnlockScreen').then((m) => ({ default: m.UnlockScreen })));

function resolveInitialTab(): AppTab {
  const param = new URLSearchParams(window.location.search).get('tab');
  return param === 'today' || param === 'trends' || param === 'activity' || param === 'settings'
    ? param
    : 'today';
}

export function App() {
  const standalone = isStandaloneMobile();
  const [lang, setLang] = useState<Lang>(resolveInitialLang);
  const [, setLocaleTick] = useState(0);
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

  const [tab, setTab] = useState<AppTab>(resolveInitialTab);
  const [syncing, setSyncing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mobileSyncState, setMobileSyncState] = useState<MobileSyncState>(
    () => getLocalApiAdapter()?.getSyncState?.() ?? { syncing: false, phase: null, days: null },
  );
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  const metaReqIdRef = useRef(0);
  const switchingUserRef = useRef(false);
  const initialDashLoadedRef = useRef(false);
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const multiUserRef = useRef(multiUser);
  multiUserRef.current = multiUser;
  const langRef = useRef(lang);
  langRef.current = lang;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const isAnySyncingRef = useRef(false);
  const mobileSyncStateRef = useRef(mobileSyncState);
  mobileSyncStateRef.current = mobileSyncState;
  const allowBusyFallbackRef = useRef(false);

  const api = useMemo(() => (session ? new PulseApiClient(session.token) : null), [session]);
  const apiRef = useRef<PulseApiClient | null>(null);
  apiRef.current = api;

  const keyboardOpen = useKeyboardOpen();
  const {
    updateCheck,
    updateBannerDismissed,
    handleUpdateChecked,
    handleDismissUpdateBanner,
  } = useAppUpdate();

  const clearInstallPrompt = useCallback(() => setDeferredInstallPrompt(null), []);

  const langReqIdRef = useRef(0);
  const handleSetLang = useCallback((next: Lang) => {
    const reqId = ++langReqIdRef.current;
    if (isLocaleLoaded(next)) {
      saveLang(next);
      setLang(next);
      return;
    }
    void ensureLocaleLoaded(next)
      .then(() => {
        if (reqId !== langReqIdRef.current) return;
        saveLang(next);
        setLang(next);
        setLocaleTick((n) => n + 1);
      })
      .catch(() => {
        // Stay on currently loaded locale if the target locale chunk fails to load offline.
      });
  }, []);

  useEffect(() => {
    if (isLocaleLoaded(lang)) return;
    let active = true;
    void ensureLocaleLoaded(lang)
      .then(() => {
        if (active) setLocaleTick((n) => n + 1);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [lang]);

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
    if (IS_MOBILE_BUILD || IS_DEMO_MODE || isStandaloneMobile()) return;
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

  // Boot: probe same-origin backend and verify saved token if auth is enabled
  useEffect(() => {
    if (IS_MOBILE_BUILD || isStandaloneMobile()) return;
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

  const resetDashboardRef = useRef<() => void>(() => {});

  const resetSession = useCallback((opts: { expired: boolean; resetTab?: boolean }) => {
    metaReqIdRef.current++;
    resetDashboardRef.current();
    clearSession();
    if (opts.expired) {
      setUnlockError(copy[langRef.current].sessionExpiredError);
    }
    setActionError(null);
    setSwitcherOpen(false);
    setSyncing(false);
    setSession(null);
    setCurrentUser(null);
    setFamilyUsers([]);
    if (opts.resetTab) {
      setTab('today');
    }
  }, []);

  const handleSessionExpired = useCallback(
    () => resetSession({ expired: true }),
    [resetSession],
  );

  const handleLock = useCallback(
    () => resetSession({ expired: false, resetTab: true }),
    [resetSession],
  );

  const dashboard = useDashboardData({
    api,
    langRef,
    onSessionExpired: handleSessionExpired,
    onError: setActionError,
  });
  resetDashboardRef.current = dashboard.resetDashboardState;

  const {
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
    abortInFlight,
    loadDashboard,
    loadTrends,
    handleSelectDate,
    handleShiftDate,
    handleGoToday,
  } = dashboard;

  // Quietly send cookieless Umami heartbeats (install / daily / monthly, opt-out in Settings).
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
  }, [api, session, dayDataRef, selectedDateRef, todayDateRef, trendsRef]);

  useEffect(() => {
    if (!api || !session) return;
    allowBusyFallbackRef.current = false;
    const bootTimer = window.setTimeout(sendHeartbeat, 2000);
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

  const refreshFamilyMeta = useCallback(
    async (forceAccountFetch = false) => {
      if (IS_MOBILE_BUILD || !api || !session || isStandaloneMobile()) return;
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
    },
    [api, session],
  );

  const trendsFetchedForApiRef = useRef<PulseApiClient | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useEffect(() => {
    setSyncing(false);
    if (!api) return;
    let active = true;
    initialDashLoadedRef.current = false;
    trendsFetchedForApiRef.current = null;
    void loadDashboard(undefined, { bypassCache: true }).finally(() => {
      if (!active) return;
      initialDashLoadedRef.current = true;
      if (trendsFetchedForApiRef.current !== api) {
        trendsFetchedForApiRef.current = api;
        void loadTrends(trendDaysRef.current);
      }
    });
    void refreshFamilyMeta();
    return () => {
      active = false;
      abortInFlight();
    };
  }, [api, abortInFlight, loadDashboard, loadTrends, refreshFamilyMeta, trendDaysRef]);

  // Reload trends when the user changes `trendDays` (or on direct ?tab=trends / ?tab=activity boot)
  // without re-triggering or aborting in-flight fetches on unrelated tab switches.
  useEffect(() => {
    if (!api) return;
    if (
      initialDashLoadedRef.current ||
      tabRef.current === 'trends' ||
      tabRef.current === 'activity'
    ) {
      trendsFetchedForApiRef.current = api;
      void loadTrends(trendDays);
    }
  }, [api, loadTrends, trendDays]);

  // If the user switches to Trends/Activity while initial Today dashboard is still loading,
  // kick off the initial trends fetch immediately once.
  useEffect(() => {
    if (!api) return;
    if ((tab === 'trends' || tab === 'activity') && trendsFetchedForApiRef.current !== api) {
      trendsFetchedForApiRef.current = api;
      void loadTrends(trendDaysRef.current);
    }
  }, [api, loadTrends, tab, trendDaysRef]);

  useSyncPolling({
    api,
    hasSession: Boolean(session),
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
    onSessionExpired: handleSessionExpired,
  });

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
    (next: AppTab) => {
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

  function handleUnlocked(nextSession: SavedSession) {
    saveSession(nextSession);
    setUnlockError(null);
    setCurrentUser(nextSession.user ?? null);
    setSession(nextSession);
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
      metaReqIdRef.current++;
      dashboard.resetDashboardState();
      const nextSession: SavedSession = {
        token: switched.token,
        authRequired: false,
        user: switched.user,
      };
      saveSession(nextSession);
      setSyncing(false);
      setActionError(null);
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
    if (!UnlockScreen) return null;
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

  return (
    <div className="min-h-screen">
      <AppHeader
        lang={lang}
        theme={theme}
        tab={tab}
        effectiveSyncing={effectiveSyncing}
        isNightlyDemo={isNightlyDemo}
        buildEnvVersion={buildEnvVersion}
        authRequired={session.authRequired}
        multiUser={multiUser}
        currentUser={currentUser}
        familyUsers={familyUsers}
        switcherOpen={switcherOpen}
        onSetSwitcherOpen={setSwitcherOpen}
        onSelectTab={handleSelectTab}
        onSwitchUser={(id) => void handleSwitchUser(id)}
        onToggleTheme={handleToggleTheme}
        onChangeLang={handleSetLang}
      />

      <div className="safe-header-spacer">
        <div className="safe-x mx-auto max-w-6xl pt-3 md:px-6 md:pt-4 lg:px-8">
          <StatusBanners
            lang={lang}
            deferredInstallPrompt={deferredInstallPrompt}
            onClearInstallPrompt={clearInstallPrompt}
            actionError={actionError}
            onDismissActionError={() => setActionError(null)}
            mobileSyncState={mobileSyncState}
            syncing={syncing}
            daySyncing={Boolean(dayData?.syncing)}
            updateCheck={updateCheck}
            updateBannerDismissed={updateBannerDismissed}
            onDismissUpdateBanner={handleDismissUpdateBanner}
          />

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
                <ErrorBoundary key="trends">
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
                      onChangeDays={setTrendDays}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
              {tab === 'activity' && (
                <ErrorBoundary key="activity">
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
                      onChangeDays={setTrendDays}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
              {tab === 'settings' && (
                <ErrorBoundary key="settings">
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
                      onUpdateChecked={handleUpdateChecked}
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
                </ErrorBoundary>
              )}
            </main>
          </PullToRefresh>
        </div>
      </div>

      {!keyboardOpen && (
        <MobileBottomNav lang={lang} tab={tab} onSelectTab={handleSelectTab} />
      )}
    </div>
  );
}
