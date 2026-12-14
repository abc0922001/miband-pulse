import { Download, RefreshCw, X } from 'lucide-react';
import { resolveUpdateDownloadUrl, type UpdateCheckResult } from '../../lib/appUpdate';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { copy, type Lang } from '../../lib/i18n';
import {
  getLocalApiAdapter,
  IS_MOBILE_BUILD,
  isStandaloneMobile,
  type MobileSyncState,
} from '../../lib/localAdapter';
import { type BeforeInstallPromptEvent, InstallBanner } from '../InstallBanner';

interface StatusBannersProps {
  lang: Lang;
  deferredInstallPrompt: BeforeInstallPromptEvent | null;
  onClearInstallPrompt: () => void;
  actionError: string | null;
  onDismissActionError: () => void;
  mobileSyncState: MobileSyncState;
  syncing: boolean;
  daySyncing: boolean;
  updateCheck: UpdateCheckResult | null;
  updateBannerDismissed: boolean;
  onDismissUpdateBanner: () => void;
}

export function StatusBanners({
  lang,
  deferredInstallPrompt,
  onClearInstallPrompt,
  actionError,
  onDismissActionError,
  mobileSyncState,
  syncing,
  daySyncing,
  updateCheck,
  updateBannerDismissed,
  onDismissUpdateBanner,
}: StatusBannersProps) {
  const t = copy[lang];
  const showSyncBanner =
    (mobileSyncState.syncing &&
      (mobileSyncState.phase === 'quick' ||
        mobileSyncState.phase === 'backfill' ||
        (!syncing && mobileSyncState.phase === 'auto'))) ||
    (!IS_MOBILE_BUILD && !isStandaloneMobile() && !syncing && daySyncing);

  const syncBannerText =
    mobileSyncState.phase === 'quick'
      ? t.syncBannerQuick
      : mobileSyncState.phase === 'backfill'
        ? t.syncBannerBackfill
        : t.syncBannerSyncing;

  const platform = getLocalApiAdapter()?.platform ?? null;

  return (
    <>
      {!IS_MOBILE_BUILD && !IS_DEMO_MODE && !isStandaloneMobile() && (
        <InstallBanner
          lang={lang}
          deferredPrompt={deferredInstallPrompt}
          onClearPrompt={onClearInstallPrompt}
        />
      )}

      {actionError && (
        <div
          role="alert"
          className="mb-3 flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-400/25 dark:text-rose-300"
        >
          <span className="min-w-0 break-words leading-snug">{actionError}</span>
          <button
            type="button"
            aria-label={t.dismiss}
            onClick={onDismissActionError}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg hover:bg-rose-500/15"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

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
                {platform === 'android' && updateCheck.latest.apkUrl
                  ? t.updateBannerAndroidHint
                  : platform === 'ios' && updateCheck.latest.ipaUrl
                    ? t.updateBannerIosHint
                    : t.updateBannerGenericHint}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <a
              href={resolveUpdateDownloadUrl(updateCheck.latest, platform)}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg bg-cyan-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition active:scale-95 hover:bg-cyan-500 dark:bg-cyan-400 dark:text-zinc-950 dark:hover:bg-cyan-300"
            >
              {platform === 'android' && updateCheck.latest.apkUrl
                ? t.updateDownloadApkBtn
                : platform === 'ios' && updateCheck.latest.ipaUrl
                  ? t.updateDownloadIpaBtn
                  : t.updateOpenReleaseBtn}
            </a>
            <button
              type="button"
              aria-label={t.dismiss}
              onClick={onDismissUpdateBanner}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-cyan-700/70 transition hover:bg-cyan-500/15 hover:text-cyan-900 dark:text-cyan-300/70 dark:hover:bg-cyan-400/15 dark:hover:text-cyan-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
