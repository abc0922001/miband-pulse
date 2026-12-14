import { useEffect, useRef } from 'react';
import {
  Activity,
  BarChart3,
  Check,
  ChevronDown,
  Flame,
  Moon,
  Settings,
  Sun,
  User,
} from 'lucide-react';
import { useDismissableOverlay } from '../../hooks/useDismissableOverlay';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { copy, type Lang } from '../../lib/i18n';
import type { Theme } from '../../lib/theme';
import type { AuthUser, FamilyMemberSummary } from '../../lib/types';
import { LanguageSwitcher } from '../LanguageSwitcher';

export type AppTab = 'today' | 'trends' | 'activity' | 'settings';

export function buildNavItems(lang: Lang) {
  const t = copy[lang];
  return [
    { id: 'today' as const, label: t.tabToday, icon: Activity },
    { id: 'trends' as const, label: t.tabTrends, icon: BarChart3 },
    { id: 'activity' as const, label: t.tabActivity, icon: Flame },
    { id: 'settings' as const, label: t.tabSettings, icon: Settings },
  ];
}

interface AppHeaderProps {
  lang: Lang;
  theme: Theme;
  tab: AppTab;
  effectiveSyncing: boolean;
  isNightlyDemo: boolean;
  buildEnvVersion: string;
  authRequired: boolean;
  multiUser: boolean;
  currentUser: AuthUser | null;
  familyUsers: FamilyMemberSummary[];
  switcherOpen: boolean;
  onSetSwitcherOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  onSelectTab: (tab: AppTab) => void;
  onSwitchUser: (userId: string) => void;
  onToggleTheme: () => void;
  onChangeLang: (lang: Lang) => void;
}

export function AppHeader({
  lang,
  theme,
  tab,
  effectiveSyncing,
  isNightlyDemo,
  buildEnvVersion,
  authRequired,
  multiUser,
  currentUser,
  familyUsers,
  switcherOpen,
  onSetSwitcherOpen,
  onSelectTab,
  onSwitchUser,
  onToggleTheme,
  onChangeLang,
}: AppHeaderProps) {
  const t = copy[lang];
  const headerRef = useRef<HTMLElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const navItems = buildNavItems(lang);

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

  useDismissableOverlay({
    open: switcherOpen,
    onDismiss: () => onSetSwitcherOpen(false),
    refs: [switcherRef],
    stopBackImmediatePropagation: false,
  });

  const showUserBadge = currentUser !== null && (multiUser || currentUser.id !== 'default');

  return (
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
                onClick={() => onSelectTab(item.id)}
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
          {showUserBadge && currentUser && (
            <div ref={switcherRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  if (!authRequired && familyUsers.length > 1) {
                    onSetSwitcherOpen((v) => !v);
                  } else {
                    onSelectTab('settings');
                  }
                }}
                aria-label={t.switchMemberLabel}
                aria-haspopup={!authRequired && familyUsers.length > 1 ? 'menu' : undefined}
                aria-expanded={!authRequired && familyUsers.length > 1 ? switcherOpen : undefined}
                className="flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 text-[11px] font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:shadow-none dark:hover:bg-zinc-800 sm:px-2"
              >
                <User className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="max-w-[40px] truncate sm:max-w-[84px]">
                  {currentUser.displayName}
                </span>
                {!authRequired && familyUsers.length > 1 && (
                  <ChevronDown className="h-3 w-3 shrink-0 text-zinc-400" />
                )}
              </button>

              {switcherOpen && !authRequired && familyUsers.length > 1 && (
                <div className="absolute right-0 top-10 z-40 w-44 rounded-xl border border-zinc-200 bg-white p-1 shadow-xl dark:border-white/10 dark:bg-zinc-900">
                  {familyUsers.map((member) => {
                    const active = member.id === currentUser.id;
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => onSwitchUser(member.id)}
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
            onClick={onToggleTheme}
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
          <LanguageSwitcher lang={lang} onChangeLang={onChangeLang} size="sm" />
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
  );
}
