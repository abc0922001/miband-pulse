import { useEffect, useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { copy, Lang } from '../lib/i18n';

const DISMISS_KEY = 'miband_pulse_install_banner_dismissed_v1';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return true;
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
  return Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

function detectIosPlatform(): { isIos: boolean; isIosNonSafari: boolean } {
  if (typeof navigator === 'undefined') return { isIos: false, isIosNonSafari: false };
  const ua = navigator.userAgent;
  const isIos =
    /iphone|ipad|ipod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isIosNonSafari =
    isIos && /crios|fxios|edgios|opios|line|fbav|instagram/i.test(ua);
  return { isIos, isIosNonSafari };
}

interface InstallBannerProps {
  lang: Lang;
  deferredPrompt?: BeforeInstallPromptEvent | null;
  onClearPrompt?: () => void;
}

export function InstallBanner({
  lang,
  deferredPrompt: externalPrompt = null,
  onClearPrompt,
}: InstallBannerProps) {
  const t = copy[lang];
  const [visible, setVisible] = useState<boolean>(() => {
    if (isRunningStandalone()) return false;
    try {
      return localStorage.getItem(DISMISS_KEY) !== '1';
    } catch {
      return true;
    }
  });
  const [localPrompt, setLocalPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const deferredPrompt = externalPrompt ?? localPrompt;
  const { isIos, isIosNonSafari } = detectIosPlatform();

  useEffect(() => {
    function handleBeforeInstallPrompt(e: Event) {
      e.preventDefault();
      setLocalPrompt(e as BeforeInstallPromptEvent);
    }

    function handleAppInstalled() {
      try {
        localStorage.setItem(DISMISS_KEY, '1');
      } catch {
        // ignore storage errors
      }
      setLocalPrompt(null);
      onClearPrompt?.();
      setVisible(false);
    }

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [onClearPrompt]);

  const isTouchMobile =
    typeof navigator !== 'undefined' &&
    (/android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent) || isIos);

  if (!visible) return null;
  if (!deferredPrompt && !isTouchMobile) return null;

  function handleDismiss() {
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // ignore storage errors
    }
    setVisible(false);
  }

  async function handleInstallClick() {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        handleDismiss();
      }
    } catch {
      // Prompt may already have been consumed or cancelled by the browser
    } finally {
      setLocalPrompt(null);
      onClearPrompt?.();
    }
  }

  const description = deferredPrompt
    ? t.installBannerPrompt
    : isIosNonSafari
      ? t.installBannerIosOtherBrowser
      : isIos
        ? t.installBannerIos
        : t.installBannerGeneric;

  return (
    <div className="mb-4 rounded-2xl border border-emerald-500/25 bg-gradient-to-r from-emerald-500/10 via-white to-cyan-500/10 p-3.5 shadow-xs dark:border-emerald-400/20 dark:via-zinc-900/90 dark:shadow-none">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-500/30 dark:ring-emerald-400/30">
          {isIos && !isIosNonSafari && !deferredPrompt ? (
            <Share className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <Smartphone className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              {t.installBannerTitle}
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
              {description}
            </p>
          </div>

          {deferredPrompt && (
            <button
              type="button"
              onClick={() => void handleInstallClick()}
              className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              <Download className="h-3.5 w-3.5" />
              {t.installBannerBtn}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label={t.dismiss}
          className="-mr-1 -mt-1 rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-white/10 dark:hover:text-zinc-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
