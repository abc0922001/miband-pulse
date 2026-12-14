import { useState } from 'react';
import { ChevronDown, ShieldCheck, Trash2 } from 'lucide-react';
import { copy, type Lang } from '../../lib/i18n';
import type { LocalApiAdapter } from '../../lib/localAdapter';

interface LocalStorageCardProps {
  lang: Lang;
  localAdapter: LocalApiAdapter;
  syncBusy: boolean;
  bgSyncing: boolean;
  onCleared: () => Promise<void>;
}

export function LocalStorageCard({
  lang,
  localAdapter,
  syncBusy,
  bgSyncing,
  onCleared,
}: LocalStorageCardProps) {
  const t = copy[lang];
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cacheMessage, setCacheMessage] = useState<string | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);

  async function handleClearLocalCache() {
    if (!localAdapter.clearLocalData) return;
    setConfirmClearCache(false);
    setCacheError(null);
    setCacheMessage(null);
    setBusy(true);
    try {
      await localAdapter.clearLocalData();
      setCacheMessage(t.clearLocalCacheDone);
      await onCleared();
    } catch (err) {
      setCacheError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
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
      {localAdapter.clearLocalData &&
        (confirmClearCache ? (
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
        ))}
    </div>
  );
}
