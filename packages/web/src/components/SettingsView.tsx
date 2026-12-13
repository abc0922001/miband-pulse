import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Coffee,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Smartphone,
  Trash2,
  User,
  UserCog,
  Users,
} from 'lucide-react';
import { ApiAuthError, PulseApiClient } from '../lib/api';
import { IS_DEMO_MODE } from '../lib/demoMode';
import {
  isAnalyticsBuildEnabled,
  isAnalyticsEnabled,
  MiLoginStep,
  setAnalyticsEnabled,
  trackMiLoginResult,
  trackMiRegionChanged,
} from '../lib/analytics';
import {
  checkForAppUpdate,
  formatApkSize,
  getCachedUpdateResult,
  getCurrentAppVersion,
  isNightlyVersion,
  resolveUpdateAssetSizeBytes,
  resolveUpdateDownloadUrl,
  UpdateCheckResult,
} from '../lib/appUpdate';
import { copy, isSupportedLang, Lang, SUPPORTED_LANGUAGES } from '../lib/i18n';
import { getLocalApiAdapter } from '../lib/localAdapter';
import {
  AuthUser,
  FamilyMemberSummary,
  MiStatusResponse,
  UserProfileSettings,
  UserRole,
} from '../lib/types';
import { AppFooter, DONATE_URL, SHOW_DONATE } from './AppFooter';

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

const MI_REGIONS: ReadonlyArray<{
  code: string;
  labelZhTw: string;
  labelZhCn: string;
  labelEn: string;
}> = [
  {
    code: 'sg',
    labelZhTw: '台灣／新加坡／亞洲 (sg)',
    labelZhCn: '台湾 / 新加坡 / 亚洲 (sg)',
    labelEn: 'Singapore / Taiwan / Asia (sg)',
  },
  { code: 'cn', labelZhTw: '中國大陸 (cn)', labelZhCn: '中国大陆 (cn)', labelEn: 'China (cn)' },
  { code: 'us', labelZhTw: '美國 (us)', labelZhCn: '美国 (us)', labelEn: 'United States (us)' },
  { code: 'de', labelZhTw: '歐洲 (de)', labelZhCn: '欧洲 (de)', labelEn: 'Europe (de)' },
  { code: 'ru', labelZhTw: '俄羅斯 (ru)', labelZhCn: '俄罗斯 (ru)', labelEn: 'Russia (ru)' },
  { code: 'i2', labelZhTw: '印度 (i2)', labelZhCn: '印度 (i2)', labelEn: 'India (i2)' },
];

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
  const isStandalone = localAdapter !== null;
  const [initialLoading, setInitialLoading] = useState(true);
  const [miStatus, setMiStatus] = useState<MiStatusResponse | null>(null);
  const [profile, setProfile] = useState<UserProfileSettings | null>(null);
  const [ageDraft, setAgeDraft] = useState('');
  const [syncIntervalDraft, setSyncIntervalDraft] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showMiPassword, setShowMiPassword] = useState(false);
  const [confirmDisconnectMi, setConfirmDisconnectMi] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [confirmRotateToken, setConfirmRotateToken] = useState(false);
  const [confirmDeleteMemberId, setConfirmDeleteMemberId] = useState<string | null>(null);
  const [captchaCode, setCaptchaCode] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSendCaptcha, setOtpSendCaptcha] = useState('');
  const [challenge, setChallenge] = useState<{
    type: 'otp' | 'captcha';
    challengeId: string;
    message: string;
    channel?: 'email' | 'phone';
    availableChannels?: Array<'email' | 'phone'>;
    maskedTarget?: string;
    notificationUrl?: string;
    captchaImageBase64?: string;
    otpSendNeedsCaptcha?: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [activeSyncDays, setActiveSyncDays] = useState<number | null>(null);
  const [bgSyncing, setBgSyncing] = useState<boolean>(
    () => localAdapter?.getSyncState?.().syncing ?? false,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [shortcutsError, setShortcutsError] = useState<string | null>(null);
  const [cacheMessage, setCacheMessage] = useState<string | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [showAccCurrentPass, setShowAccCurrentPass] = useState(false);
  const [showAccNewPass, setShowAccNewPass] = useState(false);
  const [appVersion, setAppVersion] = useState<string>('');
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(
    externalUpdateCheck ?? null,
  );
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [analyticsEnabled, setAnalyticsEnabledState] = useState<boolean>(() =>
    isAnalyticsEnabled(),
  );

  // Account & Personal Shortcuts Token state
  const [accountUser, setAccountUser] = useState<AuthUser | null>(currentUser);
  const [needsCurrentPassword, setNeedsCurrentPassword] = useState<boolean>(false);
  const [personalToken, setPersonalToken] = useState<string>('');
  const mountedRef = useRef(true);
  const savedTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const prevUserIdRef = useRef<string | null>(currentUser?.id ?? null);
  const [showPersonalToken, setShowPersonalToken] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [editingAccount, setEditingAccount] = useState(false);
  const [changePassword, setChangePassword] = useState(false);
  const [accDisplayName, setAccDisplayName] = useState(currentUser?.displayName ?? '');
  const [accUsername, setAccUsername] = useState(currentUser?.username ?? '');
  const [accCurrentPass, setAccCurrentPass] = useState('');
  const [accNewPass, setAccNewPass] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);

  // Family Members state (Admin)
  const [members, setMembers] = useState<FamilyMemberSummary[]>([]);
  const [familyError, setFamilyError] = useState<string | null>(null);
  const [familyMessage, setFamilyMessage] = useState<string | null>(null);
  const [familyBusy, setFamilyBusy] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('member');
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('member');

  function handleApiError(err: unknown, setter: (msg: string) => void) {
    if (err instanceof ApiAuthError) {
      onUnauthorized?.();
      return;
    }
    setter(err instanceof Error ? err.message : String(err));
  }

  async function refresh(isActive: () => boolean = () => true) {
    try {
      if (isStandalone) {
        const [status, settings] = await Promise.all([api.getMiStatus(), api.getSettings()]);
        if (!isActive()) return;
        setMiStatus(status);
        setProfile({ ...settings.profile, language: lang });
        setAgeDraft(String(settings.profile.age));
        setSyncIntervalDraft(String(settings.profile.syncIntervalMinutes));
        return;
      }
      const [status, settings, account] = await Promise.all([
        api.getMiStatus(),
        api.getSettings(),
        api.getAccount(),
      ]);
      if (!isActive()) return;
      setMiStatus(status);
      setProfile({ ...settings.profile, language: lang });
      setAgeDraft(String(settings.profile.age));
      setSyncIntervalDraft(String(settings.profile.syncIntervalMinutes));
      setAccountUser(account.user);
      setNeedsCurrentPassword(
        account.needsCurrentPassword ??
          (account.user.hasPassword || (authRequired && account.user.id === 'default')),
      );
      setAccDisplayName(account.user.displayName);
      setAccUsername(account.user.username);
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
      handleApiError(err, setError);
    } finally {
      if (isActive()) setInitialLoading(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const nextUserId = currentUser?.id ?? null;
    const userChanged = prevUserIdRef.current !== nextUserId;
    prevUserIdRef.current = nextUserId;
    // Reset account-scoped transient UI state only when switching users (not on same-user token rotation)
    if (userChanged) {
      setError(null);
      setMessage(null);
      setAccountError(null);
      setAccountMessage(null);
      setFamilyError(null);
      setFamilyMessage(null);
      setMembers([]);
      setShowPersonalToken(false);
      setEditingAccount(false);
      setChangePassword(false);
      setAddingMember(false);
      setEditingMemberId(null);
      setChallenge(null);
      setCaptchaCode('');
      setOtpCode('');
      setOtpSendCaptcha('');
    }
    void refresh(() => active);
    return () => {
      active = false;
    };
  }, [api, currentUser?.id]);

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

  useEffect(() => {
    setProfile((prev) => (prev ? { ...prev, language: lang } : prev));
  }, [lang]);

  useEffect(() => {
    if (externalUpdateCheck) {
      setUpdateResult(externalUpdateCheck);
    }
  }, [externalUpdateCheck]);

  useEffect(() => {
    let active = true;
    void getCurrentAppVersion().then((ver) => {
      if (!active) return;
      setAppVersion(ver);
      if (!IS_DEMO_MODE && !externalUpdateCheck) {
        const cached = getCachedUpdateResult(ver);
        if (cached) setUpdateResult(cached);
      }
    });
    return () => {
      active = false;
    };
  }, [externalUpdateCheck]);

  async function handleCheckUpdate() {
    setUpdateError(null);
    setUpdateBusy(true);
    try {
      const res = await checkForAppUpdate({ force: true });
      setAppVersion(res.currentVersion);
      setUpdateResult(res);
      onUpdateChecked?.(res);
    } catch {
      setUpdateError(t.updateCheckFailed);
    } finally {
      setUpdateBusy(false);
    }
  }

  async function handleRegionChange(newRegion: string) {
    const prevRegion = miStatus?.region ?? null;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await api.updateMiRegion(newRegion);
      void trackMiRegionChanged(prevRegion, res.region);
      setMessage(t.regionUpdatedMsg.replace('{host}', res.healthHost));
      await refresh();
    } catch (err) {
      handleApiError(err, setError);
    } finally {
      setBusy(false);
    }
  }

  async function handlePasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    if (challenge?.type === 'captcha' && !captchaCode.trim()) return;
    if (challenge?.type === 'otp') {
      if (challenge.otpSendNeedsCaptcha) {
        if (!otpSendCaptcha.trim()) return;
        await handleResendOtp({
          channel: challenge.channel,
          captchaCode: otpSendCaptcha.trim(),
        });
        return;
      }
      if (!otpCode.trim()) return;
    }
    setError(null);
    setMessage(null);
    setBusy(true);
    const loginStep: MiLoginStep =
      challenge?.type === 'otp' ? 'otp' : challenge?.type === 'captcha' ? 'captcha' : 'password';
    try {
      if (challenge?.type === 'otp') {
        const otpRes = await api.verifyMiOtp(challenge.challengeId, otpCode.trim());
        void trackMiLoginResult({ status: 'success', step: loginStep, region: otpRes.region });
        setPassword('');
        setOtpCode('');
        setOtpSendCaptcha('');
        setChallenge(null);
        setMessage(t.loginSuccessQuickSync);
        await refresh();
        if (onMiConnected) {
          onMiConnected();
        } else {
          onDataChanged();
        }
        return;
      }

      const res = await api.loginMiPassword(
        challenge?.type === 'captcha'
          ? { challengeId: challenge.challengeId, captchaCode: captchaCode.trim() }
          : { email, password },
      );
      if (res.challenge) {
        void trackMiLoginResult({
          status: 'challenge',
          step: loginStep,
          challenge: res.challenge.type,
        });
        setChallenge(res.challenge);
        setCaptchaCode('');
        setOtpCode('');
        setOtpSendCaptcha('');
        return;
      }
      void trackMiLoginResult({ status: 'success', step: loginStep, region: res.region });
      setPassword('');
      setCaptchaCode('');
      setOtpCode('');
      setOtpSendCaptcha('');
      setChallenge(null);
      setMessage(t.loginSuccessQuickSync);
      await refresh();
      if (onMiConnected) {
        onMiConnected();
      } else {
        onDataChanged();
      }
    } catch (err) {
      void trackMiLoginResult({ status: 'error', step: loginStep, error: err });
      // Server consumes & deletes captcha challengeId on submission; clear stale challenge
      // so the user isn't trapped resubmitting an expired challengeId.
      const errMsg = err instanceof Error ? err.message : String(err);
      if (
        challenge?.type === 'captcha' ||
        (challenge?.type === 'otp' &&
          /verification session expired|sign in again|sign in here again|account\.xiaomi\.com/i.test(
            errMsg,
          ))
      ) {
        setChallenge(null);
        setCaptchaCode('');
        setOtpCode('');
        setOtpSendCaptcha('');
      }
      handleApiError(err, setError);
    } finally {
      setBusy(false);
    }
  }

  async function handleResendOtp(options?: { channel?: 'email' | 'phone'; captchaCode?: string }) {
    if (!challenge || challenge.type !== 'otp') return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await api.resendMiOtp(challenge.challengeId, options);
      const nextChannel = res.channel ?? options?.channel ?? challenge.channel ?? 'email';
      const nextAvailable = res.availableChannels ?? challenge.availableChannels;
      const needsCaptcha = Boolean(res.otpSendNeedsCaptcha && res.captchaImageBase64);
      setChallenge((prev) =>
        prev && prev.type === 'otp'
          ? {
              ...prev,
              channel: nextChannel,
              availableChannels: nextAvailable,
              maskedTarget: res.maskedTarget || prev.maskedTarget,
              captchaImageBase64: needsCaptcha ? res.captchaImageBase64 : undefined,
              otpSendNeedsCaptcha: needsCaptcha || undefined,
              message: res.message || prev.message,
            }
          : prev,
      );
      setOtpSendCaptcha('');
      if (!needsCaptcha) {
        setOtpCode('');
        setMessage(
          res.maskedTarget
            ? t.otpResentTo.replace('{target}', res.maskedTarget)
            : nextChannel === 'phone'
              ? t.otpResentSmsGeneric
              : t.otpResentGeneric,
        );
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/verification session expired|sign in again/i.test(errMsg)) {
        setChallenge(null);
        setOtpCode('');
        setOtpSendCaptcha('');
      }
      handleApiError(err, setError);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnectMi() {
    setConfirmDisconnectMi(false);
    setError(null);
    setBusy(true);
    try {
      await api.logoutMi();
      await refresh();
      onDataChanged();
    } catch (err) {
      handleApiError(err, setError);
    } finally {
      setBusy(false);
    }
  }

  async function handleSync(days: number) {
    setError(null);
    setMessage(null);
    setSyncBusy(true);
    setActiveSyncDays(days);
    try {
      const res = await api.syncNow(days);
      const r = res.result;
      setMessage(
        t.syncedSummaryMsg
          .replace('{hr}', String(r.heartRate ?? 0))
          .replace('{sleep}', String(r.sleep ?? 0))
          .replace('{hrv}', String(r.hrvSessionsFound ?? 0))
          .replace('{rhr}', String(r.restingHr ?? 0))
          .replace('{spo2}', String(r.spo2 ?? 0)),
      );
      await refresh();
      if (!isStandalone) {
        onDataChanged();
      }
    } catch (err) {
      handleApiError(err, setError);
    } finally {
      setSyncBusy(false);
      setActiveSyncDays(null);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || profileSaving) return;
    setProfileError(null);
    setProfileSaving(true);
    const parsedAge = Math.min(110, Math.max(10, Math.round(Number(ageDraft) || profile.age || 30)));
    const parsedInterval = Math.min(
      1440,
      Math.max(0, Math.round(syncIntervalDraft.trim() === '' ? 0 : Number(syncIntervalDraft) || 0)),
    );
    const nextProfile: UserProfileSettings = {
      ...profile,
      age: parsedAge,
      syncIntervalMinutes: parsedInterval,
      language: lang,
    };
    try {
      const res = await api.updateSettings(nextProfile);
      if (!mountedRef.current) return;
      setProfile({ ...res.profile, language: lang });
      setAgeDraft(String(res.profile.age));
      setSyncIntervalDraft(String(res.profile.syncIntervalMinutes));
      setSavedNotice(true);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setSavedNotice(false);
      }, 2000);
      onDataChanged();
    } catch (err) {
      handleApiError(err, setProfileError);
    } finally {
      if (mountedRef.current) setProfileSaving(false);
    }
  }

  async function handleSaveAccount(e: React.FormEvent) {
    e.preventDefault();
    setAccountError(null);
    setAccountMessage(null);
    setAccountBusy(true);
    try {
      const res = await api.updateAccount({
        displayName: accDisplayName,
        username: accUsername,
        ...(changePassword && accNewPass
          ? { currentPassword: accCurrentPass, newPassword: accNewPass }
          : {}),
      });
      if (!mountedRef.current) return;
      setAccountUser(res.user);
      if (changePassword && accNewPass) {
        setNeedsCurrentPassword(true);
      }
      setAccCurrentPass('');
      setAccNewPass('');
      setChangePassword(false);
      setEditingAccount(false);
      setAccountMessage(t.saved);
      onUserUpdated(res.user);
      if (res.token) {
        onSessionTokenChanged(res.token, res.user);
      }
      const activeApi = res.token ? new PulseApiClient(res.token) : api;
      if (res.user.role === 'admin') {
        const usersRes = await activeApi.listUsers();
        if (!mountedRef.current) return;
        setMembers(usersRes.users);
      }
      // When token rotated, onSessionTokenChanged triggers App's new-api effect (avoid stale-token 401)
      if (!res.token) {
        onUsersChanged();
      }
    } catch (err) {
      handleApiError(err, setAccountError);
    } finally {
      setAccountBusy(false);
    }
  }

  async function handleRotatePersonalToken() {
    setConfirmRotateToken(false);
    setShortcutsError(null);
    try {
      const res = await api.rotatePersonalToken();
      setPersonalToken(res.personalApiToken);
      setShowPersonalToken(true);
    } catch (err) {
      handleApiError(err, setShortcutsError);
    }
  }

  async function handleCopyPersonalToken() {
    if (!personalToken) return;
    try {
      await navigator.clipboard.writeText(personalToken);
      if (!mountedRef.current) return;
      setCopiedToken(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedToken(false);
      }, 1800);
    } catch {
      // fallback: reveal token for manual copy
      setShowPersonalToken(true);
    }
  }

  async function handleCreateMember(e: React.FormEvent) {
    e.preventDefault();
    setFamilyError(null);
    setFamilyMessage(null);
    setFamilyBusy(true);
    try {
      await api.createUser({
        displayName: newName,
        username: newUsername,
        password: newPassword || undefined,
        role: newRole,
      });
      setNewName('');
      setNewUsername('');
      setNewPassword('');
      setNewRole('member');
      setAddingMember(false);
      setFamilyMessage(t.memberAddedMsg);
      const usersRes = await api.listUsers();
      setMembers(usersRes.users);
      onUsersChanged();
    } catch (err) {
      handleApiError(err, setFamilyError);
    } finally {
      setFamilyBusy(false);
    }
  }

  async function handleSaveMemberEdit(e: React.FormEvent, memberId: string) {
    e.preventDefault();
    setFamilyError(null);
    setFamilyMessage(null);
    setFamilyBusy(true);
    try {
      const isSelfEdit = memberId === activeUser?.id;
      const res = await api.updateUser(memberId, {
        displayName: editName,
        username: editUsername,
        role: editRole,
        ...(!isSelfEdit && editPassword ? { password: editPassword } : {}),
      });
      if (!mountedRef.current) return;
      setEditingMemberId(null);
      setEditPassword('');
      setFamilyMessage(t.memberUpdatedMsg);
      if (isSelfEdit) {
        setAccountUser(res.user);
        setAccDisplayName(res.user.displayName);
        setAccUsername(res.user.username);
        onUserUpdated(res.user);
      }
      if (res.token) {
        onSessionTokenChanged(res.token, res.user);
      }
      const activeApi = res.token ? new PulseApiClient(res.token) : api;
      const stillAdmin = isSelfEdit ? res.user.role === 'admin' : activeUser?.role === 'admin';
      if (stillAdmin) {
        const usersRes = await activeApi.listUsers();
        if (!mountedRef.current) return;
        setMembers(usersRes.users);
      } else {
        setMembers([]);
      }
      if (!res.token) {
        onUsersChanged();
      }
    } catch (err) {
      handleApiError(err, setFamilyError);
    } finally {
      setFamilyBusy(false);
    }
  }

  async function handleDeleteMember(member: FamilyMemberSummary) {
    setConfirmDeleteMemberId(null);
    setFamilyError(null);
    setFamilyMessage(null);
    setFamilyBusy(true);
    try {
      await api.deleteUser(member.id);
      const usersRes = await api.listUsers();
      setMembers(usersRes.users);
      onUsersChanged();
    } catch (err) {
      handleApiError(err, setFamilyError);
    } finally {
      setFamilyBusy(false);
    }
  }

  async function handleClearLocalCache() {
    if (!localAdapter?.clearLocalData) return;
    setConfirmClearCache(false);
    setCacheError(null);
    setCacheMessage(null);
    setBusy(true);
    try {
      await localAdapter.clearLocalData();
      setCacheMessage(t.clearLocalCacheDone);
      await refresh();
      if (!isStandalone) {
        onDataChanged();
      }
    } catch (err) {
      handleApiError(err, setCacheError);
    } finally {
      setBusy(false);
    }
  }

  const exportUrl = `${window.location.origin}/api/export/hrv?days=7`;
  const activeUser = accountUser ?? currentUser;
  const isAdmin = !isStandalone && activeUser?.role === 'admin';

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Mi Fitness Account Card */}
        <div className="flex flex-col rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              {t.miAccountSection}
            </h3>
            {!initialLoading && (
              <span
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  miStatus?.connected
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                    : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                {miStatus?.connected ? t.miConnected : t.miDisconnected}
              </span>
            )}
          </div>

          {error && (
            <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
          {message && (
            <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              {message}
            </div>
          )}

          {initialLoading ? (
            <div className="mt-3 space-y-2.5">
              <div className="h-24 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800/50" />
              <div className="h-10 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800/50" />
            </div>
          ) : miStatus?.connected ? (
            <div className="mt-3 flex flex-1 flex-col gap-3">
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50 p-3 text-xs text-zinc-700 dark:border-transparent dark:bg-zinc-950/80 dark:text-zinc-300">
                <div>
                  {t.userIdLabel}:{' '}
                  <span className="font-mono text-zinc-900 dark:text-zinc-100">
                    {miStatus.userId}
                  </span>
                </div>
                {(miStatus.deviceModelName || miStatus.syncStatus.deviceModel) && (
                  <div className="mt-1">
                    {t.deviceModelLabel}:{' '}
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      {miStatus.deviceModelName ?? miStatus.syncStatus.deviceModel}
                    </span>
                  </div>
                )}
                <div className="mt-2">
                  <label className="mb-1 block text-[11px] text-zinc-500 dark:text-zinc-400">
                    {t.regionOverride}
                  </label>
                  <div className="relative">
                    <select
                      value={miStatus.region ?? 'sg'}
                      disabled={busy || syncBusy || bgSyncing}
                      onChange={(e) => void handleRegionChange(e.target.value)}
                      className="h-9 w-full appearance-none rounded-lg border border-zinc-200 bg-white pl-2.5 pr-10 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-emerald-400/60"
                    >
                      {MI_REGIONS.map((r) => (
                        <option key={r.code} value={r.code}>
                          {lang === 'zh-TW' ? r.labelZhTw : lang === 'zh-CN' ? r.labelZhCn : r.labelEn}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                  </div>
                </div>
                {miStatus.syncStatus.lastSyncAt && (
                  <div className="mt-1.5 text-zinc-500 dark:text-zinc-400">
                    {t.lastSyncLabel}:{' '}
                    {new Date(miStatus.syncStatus.lastSyncAt * 1000).toLocaleString()}
                  </div>
                )}
                {miStatus.syncStatus.lastSyncError && (
                  <div className="mt-1 text-rose-600 dark:text-rose-400">
                    {miStatus.syncStatus.lastSyncError}
                  </div>
                )}
              </div>

              {/* Primary everyday sync action */}
              <div className="space-y-1.5">
                <button
                  type="button"
                  disabled={syncBusy || bgSyncing}
                  onClick={() => handleSync(7)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-xs font-semibold text-white shadow-xs transition active:scale-[0.99] hover:bg-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      (syncBusy && activeSyncDays === 7) || bgSyncing ? 'animate-spin' : ''
                    }`}
                  />
                  <span>
                    {bgSyncing && !syncBusy
                      ? t.syncing
                      : syncBusy && activeSyncDays === 7
                        ? t.syncing
                        : t.syncLatestBtn}
                  </span>
                  <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-medium dark:bg-zinc-950/20">
                    {t.syncLatestBadge}
                  </span>
                </button>
                <p className="px-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.syncLatestHint}
                </p>
              </div>

              {/* Secondary historical backfill section (collapsed by default to keep UI clean) */}
              <details className="rounded-xl border border-zinc-200/80 bg-zinc-50/80 px-3 py-2.5 dark:border-white/8 dark:bg-zinc-950/60">
                <summary className="cursor-pointer select-none text-[11px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100">
                  {t.backfillSectionTitle}
                </summary>
                <div className="mt-2.5 space-y-2">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {[
                      { days: 30, label: t.backfill30Btn },
                      { days: 60, label: t.backfill60Btn },
                    ].map((opt) => (
                      <button
                        key={opt.days}
                        type="button"
                        disabled={syncBusy || bgSyncing}
                        onClick={() => handleSync(opt.days)}
                        className="flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[11px] font-medium text-zinc-700 transition active:scale-[0.98] hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <RefreshCw
                          className={`h-3 w-3 shrink-0 ${
                            syncBusy && activeSyncDays === opt.days ? 'animate-spin' : ''
                          }`}
                        />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {t.backfillHint}
                  </p>
                </div>
              </details>

              {confirmDisconnectMi ? (
                <div className="mt-auto rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                  <p className="text-xs leading-relaxed text-rose-800 dark:text-rose-200">
                    {t.disconnectMiConfirm}
                  </p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || syncBusy || bgSyncing}
                      onClick={() => void handleDisconnectMi()}
                      className="flex-1 rounded-lg bg-rose-600 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {t.disconnectMi}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDisconnectMi(false)}
                      className="flex-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                    >
                      {t.cancel}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy || syncBusy || bgSyncing}
                  onClick={() => setConfirmDisconnectMi(true)}
                  className="mt-auto w-full rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-medium text-rose-700 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
                >
                  {t.disconnectMi}
                </button>
              )}
            </div>
          ) : (
            <form onSubmit={handlePasswordLogin} className="mt-3 flex flex-1 flex-col gap-3">
              <div>
                <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">
                  {t.emailLabel}
                </label>
                <input
                  type="text"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (challenge) {
                      setChallenge(null);
                      setCaptchaCode('');
                      setOtpCode('');
                    }
                  }}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="username"
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">
                  {t.miPasswordLabel}
                </label>
                <div className="relative">
                  <input
                    type={showMiPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (challenge) {
                        setChallenge(null);
                        setCaptchaCode('');
                        setOtpCode('');
                      }
                    }}
                    autoComplete="current-password"
                    className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                  />
                  <button
                    type="button"
                    onClick={() => setShowMiPassword((v) => !v)}
                    aria-label={showMiPassword ? t.hideToken : t.showToken}
                    className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                  >
                    {showMiPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {challenge?.type === 'captcha' && challenge.captchaImageBase64 && (
                <div className="space-y-2 rounded-xl border border-amber-400/40 bg-zinc-50 p-3 dark:border-amber-400/30 dark:bg-zinc-950">
                  <img
                    src={challenge.captchaImageBase64}
                    alt="Captcha"
                    className="h-12 rounded bg-white p-1"
                  />
                  <input
                    type="text"
                    value={captchaCode}
                    onChange={(e) => setCaptchaCode(e.target.value)}
                    placeholder={t.captchaLabel}
                    className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setChallenge(null);
                      setCaptchaCode('');
                      setError(null);
                    }}
                    className="rounded-lg border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/15 dark:text-zinc-300 dark:hover:bg-white/5"
                  >
                    {t.cancel}
                  </button>
                </div>
              )}

              {challenge?.type === 'otp' && (
                <div className="space-y-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-800 dark:border-amber-400/30 dark:text-amber-200">
                  <p>{challenge.message}</p>
                  {challenge.otpSendNeedsCaptcha && challenge.captchaImageBase64 ? (
                    <div className="space-y-2">
                      <img
                        src={challenge.captchaImageBase64}
                        alt="Xiaomi captcha"
                        className="h-12 rounded bg-white p-1"
                      />
                      <input
                        type="text"
                        value={otpSendCaptcha}
                        onChange={(e) => setOtpSendCaptcha(e.target.value)}
                        placeholder={t.captchaLabel}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-emerald-400/60"
                      />
                    </div>
                  ) : (
                    <input
                      type="text"
                      inputMode="numeric"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder={
                        challenge.channel === 'phone'
                          ? t.otpPlaceholderSms
                          : challenge.channel === 'email'
                            ? t.otpPlaceholderEmail
                            : t.otpPlaceholder
                      }
                      className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-emerald-400/60"
                    />
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResendOtp({ channel: challenge.channel })}
                        className="rounded-lg border border-amber-500/40 px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-500/15 disabled:opacity-50 dark:border-amber-300/30 dark:text-amber-200 dark:hover:bg-amber-400/10"
                      >
                        {t.resendOtp}
                      </button>
                      {challenge.availableChannels &&
                        challenge.availableChannels.length > 1 &&
                        (() => {
                          const altChannel = challenge.availableChannels.find(
                            (ch) => ch !== (challenge.channel ?? 'email'),
                          );
                          if (!altChannel) return null;
                          return (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleResendOtp({ channel: altChannel })}
                              className="rounded-lg border border-amber-500/40 px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-500/15 disabled:opacity-50 dark:border-amber-300/30 dark:text-amber-200 dark:hover:bg-amber-400/10"
                            >
                              {altChannel === 'phone' ? t.otpSwitchToSms : t.otpSwitchToEmail}
                            </button>
                          );
                        })()}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setChallenge(null);
                          setOtpCode('');
                          setOtpSendCaptcha('');
                          setError(null);
                        }}
                        className="rounded-lg border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/15 dark:text-zinc-300 dark:hover:bg-white/5"
                      >
                        {t.cancel}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={
                  busy ||
                  (challenge?.type === 'otp' &&
                    (challenge.otpSendNeedsCaptcha ? !otpSendCaptcha.trim() : !otpCode.trim())) ||
                  (challenge?.type === 'captcha' && !captchaCode.trim())
                }
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-xs font-semibold text-white transition active:scale-[0.99] hover:bg-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {busy
                    ? challenge?.type === 'otp'
                      ? t.verifyingOtp
                      : t.signingInMi
                    : challenge?.type === 'otp'
                      ? challenge.otpSendNeedsCaptcha
                        ? t.otpSendWithCaptchaBtn
                        : t.verifyOtpBtn
                      : t.signInMiShort}
                </span>
              </button>
            </form>
          )}
        </div>

        {/* Physiology Profile & Daily Goals (prioritized right at top alongside Mi Account) */}
        {profile ? (
          <form
            onSubmit={handleSaveProfile}
            className="flex flex-col gap-3 rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5"
          >
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              <Sliders className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
              {t.profileSection}
            </h3>

            {profileError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {profileError}
              </div>
            )}

            <div className="grid grid-cols-2 items-end gap-3">
              <div>
                <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                  {t.age}
                </label>
                <input
                  type="number"
                  min={10}
                  max={110}
                  value={ageDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setAgeDraft(val);
                    const n = Number(val);
                    if (val.trim() !== '' && Number.isFinite(n)) {
                      setProfile({ ...profile, age: n });
                    }
                  }}
                  onBlur={() => {
                    const fallbackAge = Number.isFinite(profile.age) ? profile.age : 30;
                    const clamped = Math.min(
                      110,
                      Math.max(10, Math.round(Number(ageDraft) || fallbackAge)),
                    );
                    setAgeDraft(String(clamped));
                    setProfile({ ...profile, age: clamped });
                  }}
                  className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                  {t.sex}
                </label>
                <div className="relative">
                  <select
                    value={profile.sex}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        sex: e.target.value as UserProfileSettings['sex'],
                      })
                    }
                    className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                  >
                    <option value="male">{t.male}</option>
                    <option value="female">{t.female}</option>
                    <option value="other">{t.other}</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 items-end gap-3">
              <div>
                <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                  {t.heightCmLabel}
                </label>
                <input
                  type="number"
                  min={100}
                  max={250}
                  step="any"
                  value={profile.heightCm ?? ''}
                  onChange={(e) =>
                    setProfile({
                      ...profile,
                      heightCm: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  placeholder="175 cm"
                  className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                  {t.weightKgLabel}
                </label>
                <input
                  type="number"
                  min={30}
                  max={250}
                  step="0.1"
                  value={profile.weightKg ?? ''}
                  onChange={(e) =>
                    setProfile({
                      ...profile,
                      weightKg: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  placeholder="70 kg"
                  className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">
                {t.customMaxHr}
              </label>
              <input
                type="number"
                min={120}
                max={230}
                value={profile.customMaxHr ?? ''}
                onChange={(e) =>
                  setProfile({
                    ...profile,
                    customMaxHr: e.target.value ? Number(e.target.value) : null,
                  })
                }
                placeholder={`${Math.round(208 - 0.7 * profile.age)} bpm`}
                className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
              />
            </div>

            <div className={`grid items-end gap-3 ${IS_DEMO_MODE ? 'grid-cols-1' : 'grid-cols-2'}`}>
              <div>
                <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                  {t.baseSleepNeed}
                </label>
                <div className="relative">
                  <select
                    value={profile.baseSleepNeedMin}
                    onChange={(e) =>
                      setProfile({ ...profile, baseSleepNeedMin: Number(e.target.value) || 450 })
                    }
                    className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                  >
                    {Array.from({ length: 19 }, (_, idx) => 330 + idx * 15).map((min) => (
                      <option key={min} value={min}>
                        {Math.floor(min / 60)}h {String(min % 60).padStart(2, '0')}m
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                </div>
              </div>
              {!IS_DEMO_MODE && (
                <div>
                  <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                    {t.syncInterval}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1440}
                    value={syncIntervalDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSyncIntervalDraft(val);
                      const n = Number(val);
                      if (val.trim() !== '' && Number.isFinite(n)) {
                        setProfile({ ...profile, syncIntervalMinutes: n });
                      }
                    }}
                    onBlur={() => {
                      const clamped = Math.min(
                        1440,
                        Math.max(
                          0,
                          Math.round(
                            syncIntervalDraft.trim() === '' ? 0 : Number(syncIntervalDraft) || 0,
                          ),
                        ),
                      );
                      setSyncIntervalDraft(String(clamped));
                      setProfile({ ...profile, syncIntervalMinutes: clamped });
                    }}
                    className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 items-end gap-3">
              <div>
                <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                  {t.stepGoalLabel}
                </label>
                <div className="relative">
                  <select
                    value={profile.stepGoal ?? 8000}
                    onChange={(e) =>
                      setProfile({ ...profile, stepGoal: Number(e.target.value) || 8000 })
                    }
                    className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                  >
                    {Array.from({ length: 35 }, (_, idx) => 3000 + idx * 500).map((n) => (
                      <option key={n} value={n}>
                        {n.toLocaleString()} {t.stepsUnit}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400">
                  {t.language}
                </label>
                <div className="relative">
                  <select
                    value={lang}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (isSupportedLang(next)) {
                        onChangeLang(next);
                        setProfile({ ...profile, language: next });
                      }
                    }}
                    className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                  >
                    {SUPPORTED_LANGUAGES.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.nativeLabel}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={profileSaving}
              className="mt-auto flex w-full items-center justify-center gap-1.5 rounded-xl bg-zinc-900 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
            >
              {profileSaving ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  {t.saving}
                </>
              ) : savedNotice ? (
                <>
                  <Check className="h-4 w-4 text-emerald-400 dark:text-emerald-600" />
                  {t.saved}
                </>
              ) : (
                t.saveProfile
              )}
            </button>
          </form>
        ) : initialLoading ? (
          <div className="h-80 animate-pulse rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-white/8 dark:bg-zinc-900/70" />
        ) : null}

      {/* Account Card (Server mode only, hidden in Demo) */}
      {!isStandalone && !IS_DEMO_MODE && activeUser && (
        <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <User className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                {t.accountSection}
              </h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  activeUser.role === 'admin'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                    : 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                }`}
              >
                {activeUser.role === 'admin' ? t.roleAdmin : t.roleMember}
              </span>
            </div>

            <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50 px-3.5 py-2.5 dark:border-transparent dark:bg-zinc-950/80">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-sm font-bold text-emerald-700 dark:text-emerald-400">
                  {activeUser.displayName.slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {activeUser.displayName}
                  </div>
                  <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                    @{activeUser.username}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingAccount((v) => !v);
                  setChangePassword(false);
                  setAccCurrentPass('');
                  setAccNewPass('');
                  setAccountError(null);
                  setAccountMessage(null);
                }}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <UserCog className="h-3.5 w-3.5" />
                {editingAccount ? t.cancel : t.editAccountBtn}
              </button>
            </div>

            {accountError && (
              <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {accountError}
              </div>
            )}
            {accountMessage && (
              <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                {accountMessage}
              </div>
            )}

            {editingAccount && (
              <form onSubmit={handleSaveAccount} className="mt-3 space-y-2.5 border-t border-zinc-200/80 pt-3 dark:border-white/8">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                      {t.displayNameLabel}
                    </label>
                    <input
                      type="text"
                      value={accDisplayName}
                      onChange={(e) => setAccDisplayName(e.target.value)}
                      className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                      {t.accountUsernameLabel}
                    </label>
                    <input
                      type="text"
                      value={accUsername}
                      autoCapitalize="none"
                      autoCorrect="off"
                      onChange={(e) => setAccUsername(e.target.value)}
                      className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                    />
                  </div>
                </div>

                <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-zinc-600 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    checked={changePassword}
                    onChange={(e) => {
                      setChangePassword(e.target.checked);
                      if (!e.target.checked) {
                        setAccCurrentPass('');
                        setAccNewPass('');
                      }
                    }}
                    className="h-3.5 w-3.5 rounded border-zinc-300 accent-emerald-600 dark:border-white/20 dark:accent-emerald-400"
                  />
                  <span>{t.changePasswordToggle}</span>
                </label>

                {changePassword && (
                  <div className="space-y-2.5">
                    {needsCurrentPassword && (
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                          {t.currentPasswordLabel}
                        </label>
                        <div className="relative">
                          <input
                            type={showAccCurrentPass ? 'text' : 'password'}
                            required={Boolean(accNewPass)}
                            value={accCurrentPass}
                            onChange={(e) => setAccCurrentPass(e.target.value)}
                            className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-9 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                          />
                          <button
                            type="button"
                            onClick={() => setShowAccCurrentPass((v) => !v)}
                            aria-label={showAccCurrentPass ? t.hideToken : t.showToken}
                            className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                          >
                            {showAccCurrentPass ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-600 dark:text-zinc-400">
                        {t.newPasswordLabel}
                      </label>
                      <div className="relative">
                        <input
                          type={showAccNewPass ? 'text' : 'password'}
                          minLength={accNewPass ? 4 : undefined}
                          value={accNewPass}
                          onChange={(e) => setAccNewPass(e.target.value)}
                          className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-9 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                        />
                        <button
                          type="button"
                          onClick={() => setShowAccNewPass((v) => !v)}
                          aria-label={showAccNewPass ? t.hideToken : t.showToken}
                          className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                        >
                          {showAccNewPass ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={accountBusy}
                  className="w-full rounded-xl bg-zinc-900 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                >
                  {t.saveAccountBtn}
                </button>
              </form>
            )}
          </div>
        )}

        {/* Family Members (Server Admin only, hidden in Demo) */}
        {isAdmin && !IS_DEMO_MODE && (
          <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <Users className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400" />
                {t.familySection}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setAddingMember((v) => !v);
                  setFamilyError(null);
                  setFamilyMessage(null);
                }}
                className="flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                <Plus className="h-3.5 w-3.5" />
                {addingMember ? t.cancel : t.addMemberBtn}
              </button>
            </div>

            <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {t.familyHint}
            </p>

            {familyError && (
              <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {familyError}
              </div>
            )}
            {familyMessage && (
              <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                {familyMessage}
              </div>
            )}

            {addingMember && (
              <form
                onSubmit={handleCreateMember}
                className="mt-3 space-y-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50 p-3 dark:border-white/10 dark:bg-zinc-950/75"
              >
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={t.newMemberNamePlaceholder}
                    className="h-9 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                  <input
                    type="text"
                    required
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder={t.newMemberUserPlaceholder}
                    className="h-9 rounded-lg border border-zinc-200 bg-white px-2.5 font-mono text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="password"
                    required={authRequired}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={
                      authRequired ? t.newMemberPassPlaceholder : t.newMemberPassOptional
                    }
                    className="col-span-2 h-9 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                  <div className="relative">
                    <select
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as UserRole)}
                      className="h-9 w-full appearance-none rounded-lg border border-zinc-200 bg-white pl-2.5 pr-7 text-xs text-zinc-900 focus:border-emerald-500 focus:outline-none dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      <option value="member">{t.roleMember}</option>
                      <option value="admin">{t.roleAdmin}</option>
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={familyBusy}
                  className="w-full rounded-lg bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950"
                >
                  {t.createMemberBtn}
                </button>
              </form>
            )}

            <div className="mt-3 space-y-2">
              {members.map((member) => {
                const isSelf = activeUser?.id === member.id;
                const isEditingThis = editingMemberId === member.id;
                return (
                  <div
                    key={member.id}
                    className="rounded-xl border border-zinc-200/80 bg-zinc-50 p-3 dark:border-white/6 dark:bg-zinc-950/70"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-200 text-xs font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                          {member.displayName.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                              {member.displayName}
                            </span>
                            <span className="shrink-0 rounded-full bg-zinc-200/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                              {member.role === 'admin' ? t.roleAdmin : t.roleMember}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                            <span className="font-mono">@{member.username}</span>
                            <span>·</span>
                            <span
                              className={`whitespace-nowrap ${
                                member.miConnected
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-zinc-500 dark:text-zinc-400'
                              }`}
                            >
                              {member.miConnected ? t.miConnected : t.miDisconnected}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 pl-[42px] sm:pl-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditingThis) {
                              setEditingMemberId(null);
                            } else {
                              setEditingMemberId(member.id);
                              setEditName(member.displayName);
                              setEditUsername(member.username);
                              setEditRole(member.role);
                              setEditPassword('');
                            }
                          }}
                          className="h-8 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          {isEditingThis ? t.cancel : t.resetPasswordBtn}
                        </button>
                        {!isSelf && (
                          <button
                            type="button"
                            disabled={familyBusy}
                            onClick={() =>
                              setConfirmDeleteMemberId((cur) =>
                                cur === member.id ? null : member.id,
                              )
                            }
                            aria-label={t.deleteMemberBtn}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {confirmDeleteMemberId === member.id && (
                      <div className="mt-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                        <p className="text-xs leading-relaxed text-rose-800 dark:text-rose-200">
                          {t.deleteMemberConfirm}
                        </p>
                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={familyBusy}
                            onClick={() => void handleDeleteMember(member)}
                            className="flex-1 rounded-lg bg-rose-600 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                          >
                            {t.deleteMemberBtn}
                          </button>
                          <button
                            type="button"
                            disabled={familyBusy}
                            onClick={() => setConfirmDeleteMemberId(null)}
                            className="flex-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                          >
                            {t.cancel}
                          </button>
                        </div>
                      </div>
                    )}

                    {isEditingThis && (
                      <form
                        onSubmit={(e) => void handleSaveMemberEdit(e, member.id)}
                        className="mt-2.5 space-y-2 border-t border-zinc-200/70 pt-2.5 dark:border-white/8"
                      >
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            required
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            placeholder={t.displayNameLabel}
                            className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                          />
                          <input
                            type="text"
                            required
                            autoCapitalize="none"
                            value={editUsername}
                            onChange={(e) => setEditUsername(e.target.value)}
                            placeholder={t.accountUsernameLabel}
                            className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                          />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {isSelf ? (
                            <div className="col-span-2 flex items-center text-[11px] text-zinc-500 dark:text-zinc-400">
                              {t.selfPasswordHint}
                            </div>
                          ) : (
                            <input
                              type="password"
                              value={editPassword}
                              onChange={(e) => setEditPassword(e.target.value)}
                              placeholder={t.newPasswordLabel}
                              className="col-span-2 h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                            />
                          )}
                          <div className="relative">
                            <select
                              value={editRole}
                              onChange={(e) => setEditRole(e.target.value as UserRole)}
                              className="h-8 w-full appearance-none rounded-lg border border-zinc-200 bg-white pl-2 pr-6 text-xs text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                            >
                              <option value="member">{t.roleMember}</option>
                              <option value="admin">{t.roleAdmin}</option>
                            </select>
                            <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                          </div>
                        </div>
                        <button
                          type="submit"
                          disabled={familyBusy}
                          className="w-full rounded-lg bg-zinc-900 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                        >
                          {t.saveAccountBtn}
                        </button>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Standalone On-Device Storage & Maintenance (Mobile app — placed lower as rare maintenance) */}
        {isStandalone ? (
          <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                {t.standaloneSection}
              </h3>
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                {localAdapter.platform === 'ios'
                  ? 'iOS'
                  : localAdapter.platform === 'android'
                    ? 'Android'
                    : t.standaloneBadge}
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {t.standaloneStorageSummary}
            </p>
            <details className="group mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              <summary className="inline-flex cursor-pointer list-none select-none items-center gap-1 font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100 [&::-webkit-details-marker]:hidden">
                <span>{t.standaloneDetailsSummary}</span>
                <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
              </summary>
              <p className="mt-1.5 rounded-lg bg-zinc-50 px-2.5 py-2 leading-relaxed text-zinc-600 dark:bg-zinc-950/70 dark:text-zinc-400">
                {t.standaloneStorageHint}
              </p>
            </details>
            {cacheError && (
              <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {cacheError}
              </div>
            )}
            {cacheMessage && (
              <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                {cacheMessage}
              </div>
            )}
            {localAdapter.clearLocalData && (
              confirmClearCache ? (
                <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                  <p className="text-xs leading-relaxed text-rose-800 dark:text-rose-200">
                    {t.clearLocalCacheConfirm}
                  </p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || syncBusy || bgSyncing}
                      onClick={() => void handleClearLocalCache()}
                      className="flex-1 rounded-lg bg-rose-600 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {t.clearLocalCacheBtn}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmClearCache(false)}
                      className="flex-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                    >
                      {t.cancel}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy || syncBusy || bgSyncing}
                  onClick={() => setConfirmClearCache(true)}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t.clearLocalCacheBtn}
                </button>
              )
            )}
          </div>
        ) : !IS_DEMO_MODE ? (
          <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:p-5">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              <Smartphone className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              {t.shortcutsSection}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {t.shortcutsHint}
            </p>
            <div className="mt-2 overflow-x-auto whitespace-nowrap rounded-xl border border-zinc-200/80 bg-zinc-50 px-3 py-2 font-mono text-[11px] text-emerald-700 dark:border-transparent dark:bg-zinc-950 dark:text-emerald-300">
              GET {exportUrl}
            </div>

            {shortcutsError && (
              <div className="mt-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {shortcutsError}
              </div>
            )}

            {personalToken && (
              <div className="mt-3 space-y-2">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    {t.personalTokenLabel}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowPersonalToken((v) => !v)}
                      className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      {showPersonalToken ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" /> {t.hideTokenBtn}
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" /> {t.showTokenBtn}
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyPersonalToken()}
                      className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {copiedToken ? t.copiedBtn : t.copyTokenBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRotateToken((v) => !v)}
                      className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:border-amber-400/30 dark:text-amber-300"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> {t.rotateTokenBtn}
                    </button>
                  </div>
                </div>
                {confirmRotateToken && (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3">
                    <p className="text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                      {t.rotateTokenConfirm}
                    </p>
                    <div className="mt-2.5 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleRotatePersonalToken()}
                        className="flex-1 rounded-lg bg-amber-500 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
                      >
                        {t.rotateTokenBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRotateToken(false)}
                        className="flex-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                      >
                        {t.cancel}
                      </button>
                    </div>
                  </div>
                )}
                <div className="overflow-x-auto whitespace-nowrap rounded-xl border border-zinc-200/80 bg-zinc-50 px-3 py-2 font-mono text-[11px] text-zinc-700 dark:border-transparent dark:bg-zinc-950 dark:text-zinc-300">
                  {showPersonalToken
                    ? personalToken
                    : `${personalToken.slice(0, 8)}••••••••••••••••${personalToken.slice(-4)}`}
                </div>
              </div>
            )}
          </div>
        ) : null}

      {/* Version & Update Check Card */}
      <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
            <Download className="h-3.5 w-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
            <span className="truncate">{t.updateSectionTitle}</span>
          </h3>
          <button
            type="button"
            disabled={updateBusy}
            onClick={() => void handleCheckUpdate()}
            className="flex shrink-0 items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-medium text-zinc-800 transition active:scale-95 hover:bg-zinc-100 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${updateBusy ? 'animate-spin text-cyan-600 dark:text-cyan-400' : ''}`} />
            <span>{updateBusy ? t.checkingUpdate : t.checkUpdateBtn}</span>
          </button>
        </div>

        {appVersion && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 font-mono text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              v{appVersion}
            </span>
            {isNightlyVersion(appVersion) && (
              <span className="rounded-full border border-violet-500/30 bg-violet-500/12 px-2 py-0.5 text-[10px] font-semibold text-violet-700 dark:border-violet-400/30 dark:bg-violet-400/15 dark:text-violet-300">
                {t.nightlyChannelBadge}
              </span>
            )}
          </div>
        )}

        <p className="mt-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          {localAdapter ? t.updateCheckHintMobile : t.updateCheckHintServer}
        </p>

        {updateError && (
          <div className="mt-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {updateError}
          </div>
        )}

        {updateResult && !updateError && (
          <div
            className={`mt-2.5 rounded-xl border px-3 py-2.5 text-xs ${
              updateResult.hasUpdate
                ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-900 dark:border-cyan-400/25 dark:bg-cyan-500/12 dark:text-cyan-100'
                : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/20 dark:bg-emerald-500/10 dark:text-emerald-200'
            }`}
          >
            {updateResult.hasUpdate ? (
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="font-semibold">
                    {t.updateFoundMsg.replace('{version}', updateResult.latest.version)}
                    {formatApkSize(
                      resolveUpdateAssetSizeBytes(
                        updateResult.latest,
                        localAdapter?.platform ?? null,
                      ),
                    ) && (
                      <span className="ml-1.5 font-normal opacity-75">
                        (
                        {formatApkSize(
                          resolveUpdateAssetSizeBytes(
                            updateResult.latest,
                            localAdapter?.platform ?? null,
                          ),
                        )}
                        )
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] opacity-85">
                    {localAdapter?.platform === 'android' && updateResult.latest.apkUrl
                      ? t.updateBannerAndroidHint
                      : localAdapter?.platform === 'ios' && updateResult.latest.ipaUrl
                        ? t.updateBannerIosHint
                        : t.updateBannerGenericHint}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <a
                    href={resolveUpdateDownloadUrl(
                      updateResult.latest,
                      localAdapter?.platform ?? null,
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95 hover:bg-cyan-500 dark:bg-cyan-400 dark:text-zinc-950 dark:hover:bg-cyan-300"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>
                      {localAdapter?.platform === 'android' && updateResult.latest.apkUrl
                        ? t.updateDownloadApkBtn
                        : localAdapter?.platform === 'ios' && updateResult.latest.ipaUrl
                          ? t.updateDownloadIpaBtn
                          : t.updateOpenReleaseBtn}
                    </span>
                  </a>
                  <a
                    href={updateResult.latest.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-600/30 px-2.5 py-1.5 text-[11px] font-medium text-cyan-800 hover:bg-cyan-500/15 dark:border-cyan-400/30 dark:text-cyan-200 dark:hover:bg-cyan-400/15"
                  >
                    <span>{t.releaseNotesLink}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="flex items-center gap-1.5 font-medium">
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    {isNightlyVersion(updateResult.currentVersion)
                      ? t.upToDateNightlyMsg.replace('{version}', updateResult.latest.version)
                      : t.upToDateMsg.replace('{version}', updateResult.currentVersion)}
                  </span>
                </span>
                <a
                  href={updateResult.latest.releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium underline underline-offset-2 opacity-80 hover:opacity-100"
                >
                  {t.releaseNotesLink}
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </div>
        )}

        {!IS_DEMO_MODE && isAnalyticsBuildEnabled() && (
          <div className="mt-3.5 flex items-start justify-between gap-3 border-t border-zinc-200/80 pt-3 dark:border-white/8">
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                {t.analyticsToggleTitle}
              </div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.analyticsToggleHint}
              </p>
              <details className="group mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                <summary className="inline-flex cursor-pointer list-none select-none items-center gap-1 font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100 [&::-webkit-details-marker]:hidden">
                  <span>{t.analyticsDetailsSummary}</span>
                  <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                </summary>
                <p className="mt-1.5 rounded-lg bg-zinc-50 px-2.5 py-2 leading-relaxed text-zinc-600 dark:bg-zinc-950/70 dark:text-zinc-400">
                  {t.analyticsDetailsBody}
                </p>
              </details>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={analyticsEnabled}
              aria-label={t.analyticsToggleTitle}
              onClick={() => {
                const next = !analyticsEnabled;
                setAnalyticsEnabled(next);
                setAnalyticsEnabledState(next);
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                analyticsEnabled
                  ? 'bg-emerald-600 dark:bg-emerald-500'
                  : 'bg-zinc-300 dark:bg-zinc-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                  analyticsEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        )}
      </div>

        {!isStandalone && authRequired && (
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
            <ExternalLink className="h-3 w-3 opacity-75" />
          </a>
        </div>
      )}

      <AppFooter className="pt-2 md:col-span-2" lang={lang} hideDonate={SHOW_DONATE} />
    </div>
  );
}
