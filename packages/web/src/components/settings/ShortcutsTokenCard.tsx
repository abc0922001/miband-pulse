import { useEffect, useRef, useState } from 'react';
import { Copy, Eye, EyeOff, RefreshCw, Smartphone } from 'lucide-react';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { copy, type Lang } from '../../lib/i18n';

interface ShortcutsTokenCardProps {
  lang: Lang;
  api: PulseApiClient;
  userId: string | null;
  personalToken: string;
  onTokenRotated: (token: string) => void;
  onUnauthorized?: () => void;
}

export function ShortcutsTokenCard({
  lang,
  api,
  userId,
  personalToken,
  onTokenRotated,
  onUnauthorized,
}: ShortcutsTokenCardProps) {
  const t = copy[lang];
  const [showPersonalToken, setShowPersonalToken] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [confirmRotateToken, setConfirmRotateToken] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [shortcutsError, setShortcutsError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);
  const prevUserIdRef = useRef(userId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      setShowPersonalToken(false);
      setConfirmRotateToken(false);
      setShortcutsError(null);
    }
  }, [userId]);

  async function handleRotatePersonalToken() {
    if (rotating) return;
    setRotating(true);
    setConfirmRotateToken(false);
    setShortcutsError(null);
    try {
      const res = await api.rotatePersonalToken();
      if (!mountedRef.current) return;
      onTokenRotated(res.personalApiToken);
      setShowPersonalToken(true);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
      } else {
        setShortcutsError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) setRotating(false);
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

  const exportUrl = `${window.location.origin}/api/export/hrv?days=7`;

  return (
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
                disabled={rotating}
                onClick={() => setConfirmRotateToken((v) => !v)}
                className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 disabled:opacity-50 dark:border-amber-400/30 dark:text-amber-300"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${rotating ? 'animate-spin' : ''}`} /> {t.rotateTokenBtn}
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
                  disabled={rotating}
                  onClick={() => void handleRotatePersonalToken()}
                  className="flex-1 rounded-lg bg-amber-500 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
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
  );
}
