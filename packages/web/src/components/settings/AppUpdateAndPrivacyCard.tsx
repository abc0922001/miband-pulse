import { useEffect, useState } from 'react';
import { Check, ChevronDown, Download, ExternalLink, RefreshCw } from 'lucide-react';
import {
  isAnalyticsBuildEnabled,
  isAnalyticsEnabled,
  setAnalyticsEnabled,
} from '../../lib/analytics';
import {
  checkForAppUpdate,
  formatApkSize,
  getCachedUpdateResult,
  getCurrentAppVersion,
  isNightlyVersion,
  resolveUpdateAssetSizeBytes,
  resolveUpdateDownloadUrl,
  type UpdateCheckResult,
} from '../../lib/appUpdate';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { copy, type Lang } from '../../lib/i18n';
import type { LocalApiAdapter } from '../../lib/localAdapter';

interface AppUpdateAndPrivacyCardProps {
  lang: Lang;
  localAdapter: LocalApiAdapter | null;
  externalUpdateCheck?: UpdateCheckResult | null;
  onUpdateChecked?: (result: UpdateCheckResult) => void;
}

export function AppUpdateAndPrivacyCard({
  lang,
  localAdapter,
  externalUpdateCheck,
  onUpdateChecked,
}: AppUpdateAndPrivacyCardProps) {
  const t = copy[lang];
  const [appVersion, setAppVersion] = useState<string>('');
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(
    externalUpdateCheck ?? null,
  );
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [analyticsEnabled, setAnalyticsEnabledState] = useState<boolean>(() =>
    isAnalyticsEnabled(),
  );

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

  const assetSizeText = updateResult
    ? formatApkSize(
        resolveUpdateAssetSizeBytes(updateResult.latest, localAdapter?.platform ?? null),
      )
    : null;

  return (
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
          <RefreshCw
            className={`h-3.5 w-3.5 ${updateBusy ? 'animate-spin text-cyan-600 dark:text-cyan-400' : ''}`}
          />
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
                  {assetSizeText && (
                    <span className="ml-1.5 font-normal opacity-75">({assetSizeText})</span>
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
  );
}
