import { useCallback, useEffect, useRef, useState } from 'react';
import { Coffee, ExternalLink, LogOut } from 'lucide-react';
import { ApiAuthError, type PulseApiClient } from '../lib/api';
import type { UpdateCheckResult } from '../lib/appUpdate';
import { IS_DEMO_MODE } from '../lib/demoMode';
import { copy, type Lang } from '../lib/i18n';
import { getLocalApiAdapter, IS_MOBILE_BUILD } from '../lib/localAdapter';
import type {
  AuthUser,
  FamilyMemberSummary,
  MiStatusResponse,
  UserProfileSettings,
} from '../lib/types';
import { AppFooter, DONATE_URL, SHOW_DONATE } from './AppFooter';
import { AccountCard } from './settings/AccountCard';
import { AppUpdateAndPrivacyCard } from './settings/AppUpdateAndPrivacyCard';
import { FamilyMembersCard } from './settings/FamilyMembersCard';
import { LocalStorageCard } from './settings/LocalStorageCard';
import { MiAccountCard } from './settings/MiAccountCard';
import { ProfileSettingsCard } from './settings/ProfileSettingsCard';
import { ShortcutsTokenCard } from './settings/ShortcutsTokenCard';

interface SettingsViewProps {
  lang: Lang;
  authRequired: boolean;
  api: PulseApiClient;
  currentUser: AuthUser | null;
  updateCheck?: UpdateCheckResult | null;
  onUpdateChecked?: (result: UpdateCheckResult) => void;
  onLock: () => void;
  onUnauthorized?: () => void;
  onDataChanged: () => void;
  onMiConnected?: () => void;
  onChangeLang: (lang: Lang) => void;
  onUserUpdated: (user: AuthUser) => void;
  onSessionTokenChanged: (newToken: string, updatedUser?: AuthUser) => void;
  onUsersChanged: () => void;
}

export function SettingsView({
  lang,
  authRequired,
  api,
  currentUser,
  updateCheck: externalUpdateCheck,
  onUpdateChecked,
  onLock,
  onUnauthorized,
  onDataChanged,
  onMiConnected,
  onChangeLang,
  onUserUpdated,
  onSessionTokenChanged,
  onUsersChanged,
}: SettingsViewProps) {
  const t = copy[lang];
  const localAdapter = getLocalApiAdapter();
  const isStandalone = IS_MOBILE_BUILD || localAdapter !== null;

  const [initialLoading, setInitialLoading] = useState(true);
  const [miStatus, setMiStatus] = useState<MiStatusResponse | null>(null);
  const [profile, setProfile] = useState<UserProfileSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [bgSyncing, setBgSyncing] = useState<boolean>(
    () => localAdapter?.getSyncState?.().syncing ?? false,
  );

  // Server-mode account & family members state (tree-shaken out of Mobile/Demo builds)
  const [accountUser, setAccountUser] = useState<AuthUser | null>(currentUser);
  const [needsCurrentPassword, setNeedsCurrentPassword] = useState<boolean>(false);
  const [personalToken, setPersonalToken] = useState<string>('');
  const [members, setMembers] = useState<FamilyMemberSummary[]>([]);
  const prevUserIdRef = useRef<string | null>(currentUser?.id ?? null);

  const refresh = useCallback(
    async (isActive: () => boolean = () => true) => {
      try {
        if (IS_MOBILE_BUILD || isStandalone) {
          const [status, settings] = await Promise.all([api.getMiStatus(), api.getSettings()]);
          if (!isActive()) return;
          setMiStatus(status);
          setProfile(settings.profile);
          return;
        }
        const [status, settings, account] = await Promise.all([
          api.getMiStatus(),
          api.getSettings(),
          api.getAccount(),
        ]);
        if (!isActive()) return;
        setMiStatus(status);
        setProfile(settings.profile);
        setAccountUser(account.user);
        setNeedsCurrentPassword(
          account.needsCurrentPassword ??
            (account.user.hasPassword || (authRequired && account.user.id === 'default')),
        );
        setPersonalToken(account.personalApiToken);
        if (account.user.role === 'admin') {
          const usersRes = await api.listUsers();
          if (!isActive()) return;
          setMembers(usersRes.users);
        } else {
          setMembers([]);
        }
      } catch (err) {
        if (!isActive()) return;
        if (err instanceof ApiAuthError) {
          onUnauthorized?.();
        } else {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (isActive()) setInitialLoading(false);
      }
    },
    [api, authRequired, isStandalone, onUnauthorized],
  );

  useEffect(() => {
    let active = true;
    const nextUserId = currentUser?.id ?? null;
    if (prevUserIdRef.current !== nextUserId) {
      prevUserIdRef.current = nextUserId;
      setLoadError(null);
      setMembers([]);
    }
    void refresh(() => active);
    return () => {
      active = false;
    };
  }, [api, currentUser?.id, refresh]);

  useEffect(() => {
    if (!localAdapter?.subscribeDataUpdated) return;
    setBgSyncing(localAdapter.getSyncState?.().syncing ?? false);
    return localAdapter.subscribeDataUpdated(() => {
      const syncingNow = localAdapter.getSyncState?.().syncing ?? false;
      setBgSyncing(syncingNow);
      if (!syncingNow) {
        void api.getMiStatus().then(setMiStatus).catch(() => {});
      }
    });
  }, [api, localAdapter]);

  const activeUser = accountUser ?? currentUser;
  const isAdmin = !IS_MOBILE_BUILD && !isStandalone && activeUser?.role === 'admin';

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <MiAccountCard
        lang={lang}
        api={api}
        userId={currentUser?.id ?? null}
        isStandalone={isStandalone}
        initialLoading={initialLoading}
        miStatus={miStatus}
        bgSyncing={bgSyncing}
        externalError={loadError}
        onRefresh={() => refresh()}
        onDataChanged={onDataChanged}
        onMiConnected={onMiConnected}
        onUnauthorized={onUnauthorized}
        onSyncBusyChange={setSyncBusy}
      />

      <ProfileSettingsCard
        lang={lang}
        api={api}
        initialLoading={initialLoading}
        initialProfile={profile}
        onChangeLang={onChangeLang}
        onDataChanged={onDataChanged}
        onUnauthorized={onUnauthorized}
      />

      {/* Server-only account & family management cards (compile-time excluded from Mobile & Demo) */}
      {!IS_MOBILE_BUILD && !IS_DEMO_MODE && !isStandalone && activeUser && (
        <AccountCard
          lang={lang}
          api={api}
          activeUser={activeUser}
          needsCurrentPassword={needsCurrentPassword}
          onUnauthorized={onUnauthorized}
          onAccountSaved={(user, opts) => {
            setAccountUser(user);
            if (opts.passwordChanged) setNeedsCurrentPassword(true);
            if (opts.updatedMembers) setMembers(opts.updatedMembers);
            onUserUpdated(user);
            if (opts.newToken) {
              onSessionTokenChanged(opts.newToken, user);
            } else {
              onUsersChanged();
            }
          }}
        />
      )}

      {!IS_MOBILE_BUILD && !IS_DEMO_MODE && isAdmin && activeUser && (
        <FamilyMembersCard
          lang={lang}
          api={api}
          authRequired={authRequired}
          activeUser={activeUser}
          members={members}
          onMembersUpdated={setMembers}
          onSelfUpdated={(user, newToken) => {
            setAccountUser(user);
            onUserUpdated(user);
            if (newToken) onSessionTokenChanged(newToken, user);
          }}
          onUsersChanged={onUsersChanged}
          onUnauthorized={onUnauthorized}
        />
      )}

      {isStandalone && localAdapter ? (
        <LocalStorageCard
          lang={lang}
          localAdapter={localAdapter}
          syncBusy={syncBusy}
          bgSyncing={bgSyncing}
          onCleared={() => refresh()}
        />
      ) : !IS_MOBILE_BUILD && !IS_DEMO_MODE ? (
        <ShortcutsTokenCard
          lang={lang}
          api={api}
          userId={currentUser?.id ?? null}
          personalToken={personalToken}
          onTokenRotated={setPersonalToken}
          onUnauthorized={onUnauthorized}
        />
      ) : null}

      <AppUpdateAndPrivacyCard
        lang={lang}
        localAdapter={localAdapter}
        externalUpdateCheck={externalUpdateCheck}
        onUpdateChecked={onUpdateChecked}
      />

      {!IS_MOBILE_BUILD && !isStandalone && authRequired && (
        <button
          type="button"
          onClick={onLock}
          className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-zinc-200/90 bg-white py-3 text-xs font-medium text-zinc-700 shadow-xs hover:border-rose-500/40 hover:text-rose-600 dark:border-white/10 dark:bg-zinc-900/70 dark:text-zinc-300 dark:shadow-none dark:hover:text-rose-300 md:col-span-2"
        >
          <LogOut className="h-3.5 w-3.5" />
          {t.lockSession}
        </button>
      )}

      {SHOW_DONATE && (
        <div className="rounded-2xl border border-amber-500/25 bg-gradient-to-br from-amber-500/[0.06] via-white to-white p-4 shadow-xs dark:border-amber-400/20 dark:from-amber-400/[0.07] dark:via-zinc-900/75 dark:to-zinc-900/70 dark:shadow-none md:col-span-2 md:flex md:items-center md:justify-between md:gap-5 md:p-5">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-100">
              <Coffee className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              {t.supportTitle}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {t.supportDesc}
            </p>
            <p className="mt-1 text-[11px] font-medium text-amber-700/90 dark:text-amber-300/85">
              {t.supportTiers}
            </p>
          </div>
          <a
            href={DONATE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 flex shrink-0 items-center justify-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/15 px-4 py-2.5 text-xs font-semibold text-amber-800 transition active:scale-[0.99] hover:bg-amber-500/25 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300 dark:hover:bg-amber-400/25 md:mt-0"
          >
            <Coffee className="h-3.5 w-3.5" />
            <span>{t.supportBtn}</span>
            <ExternalLink className="h-3.5 w-3.5 opacity-75" />
          </a>
        </div>
      )}

      <AppFooter className="pt-2 md:col-span-2" lang={lang} hideDonate={SHOW_DONATE} />
    </div>
  );
}
