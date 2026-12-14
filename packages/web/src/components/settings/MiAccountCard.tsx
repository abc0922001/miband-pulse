import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Eye, EyeOff, RefreshCw } from 'lucide-react';
import {
  type MiLoginStep,
  trackMiLoginResult,
  trackMiRegionChanged,
} from '../../lib/analytics';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { copy, type Lang } from '../../lib/i18n';
import type { MiStatusResponse } from '../../lib/types';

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

type LoginChallenge = {
  type: 'otp' | 'captcha';
  challengeId: string;
  message: string;
  channel?: 'email' | 'phone';
  availableChannels?: Array<'email' | 'phone'>;
  maskedTarget?: string;
  notificationUrl?: string;
  captchaImageBase64?: string;
  otpSendNeedsCaptcha?: boolean;
};

interface MiAccountCardProps {
  lang: Lang;
  api: PulseApiClient;
  userId: string | null;
  isStandalone: boolean;
  initialLoading: boolean;
  miStatus: MiStatusResponse | null;
  bgSyncing: boolean;
  externalError?: string | null;
  onRefresh: () => Promise<void>;
  onDataChanged: () => void;
  onMiConnected?: () => void;
  onUnauthorized?: () => void;
  onSyncBusyChange?: (busy: boolean) => void;
}

export function MiAccountCard({
  lang,
  api,
  userId,
  isStandalone,
  initialLoading,
  miStatus,
  bgSyncing,
  externalError,
  onRefresh,
  onDataChanged,
  onMiConnected,
  onUnauthorized,
  onSyncBusyChange,
}: MiAccountCardProps) {
  const t = copy[lang];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showMiPassword, setShowMiPassword] = useState(false);
  const [confirmDisconnectMi, setConfirmDisconnectMi] = useState(false);
  const [captchaCode, setCaptchaCode] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSendCaptcha, setOtpSendCaptcha] = useState('');
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [activeSyncDays, setActiveSyncDays] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prevUserIdRef = useRef<string | null>(userId);

  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      setError(null);
      setMessage(null);
      setChallenge(null);
      setCaptchaCode('');
      setOtpCode('');
      setOtpSendCaptcha('');
      setConfirmDisconnectMi(false);
    }
  }, [userId]);

  useEffect(() => {
    onSyncBusyChange?.(syncBusy);
  }, [syncBusy, onSyncBusyChange]);

  function handleApiError(err: unknown) {
    if (err instanceof ApiAuthError) {
      onUnauthorized?.();
      return;
    }
    setError(err instanceof Error ? err.message : String(err));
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
      await onRefresh();
    } catch (err) {
      handleApiError(err);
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
        await onRefresh();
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
      await onRefresh();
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
      handleApiError(err);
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
      handleApiError(err);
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
      await onRefresh();
      onDataChanged();
    } catch (err) {
      handleApiError(err);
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
      await onRefresh();
      if (!isStandalone) {
        onDataChanged();
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setSyncBusy(false);
      setActiveSyncDays(null);
    }
  }

  const shownError = error ?? externalError ?? null;

  return (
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

      {shownError && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {shownError}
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
              <span className="font-mono text-zinc-900 dark:text-zinc-100">{miStatus.userId}</span>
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
  );
}
