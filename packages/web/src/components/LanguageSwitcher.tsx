import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { copy, getLanguageMeta, Lang, SUPPORTED_LANGUAGES } from '../lib/i18n';

interface LanguageSwitcherProps {
  lang: Lang;
  onChangeLang: (lang: Lang) => void;
  size?: 'sm' | 'md';
  align?: 'right' | 'left';
}

/**
 * Compact, scalable multi-language popover menu.
 * Displays a clean Globe + short-code pill in the header and expands into a
 * scrollable native-name list that remains uncluttered as new locales are added.
 */
export function LanguageSwitcher({
  lang,
  onChangeLang,
  size = 'sm',
  align = 'right',
}: LanguageSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = getLanguageMeta(lang);
  const t = copy[lang];

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const handleHardwareBack = (e: Event) => {
      e.preventDefault();
      setOpen(false);
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('miband-pulse:back', handleHardwareBack, true);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('miband-pulse:back', handleHardwareBack, true);
    };
  }, [open]);

  const heightCls = size === 'md' ? 'h-9 px-2.5 text-xs' : 'h-8 px-2 text-[11px] sm:px-2.5';
  const menuTopCls = size === 'md' ? 'top-11' : 'top-10';
  const alignCls = align === 'left' ? 'left-0' : 'right-0';

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={t.language}
        title={`${t.language}: ${current.nativeLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-200 bg-white font-medium text-zinc-700 shadow-xs transition active:scale-95 hover:bg-zinc-100 hover:text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800 dark:hover:text-zinc-50 ${heightCls}`}
      >
        <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
        <span>{current.shortLabel}</span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-zinc-400 transition-transform duration-150 dark:text-zinc-500 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t.language}
          className={`absolute ${alignCls} ${menuTopCls} z-50 max-h-64 min-w-[152px] overflow-y-auto rounded-xl border border-zinc-200/90 bg-white/95 p-1 shadow-xl shadow-zinc-900/10 backdrop-blur-md dark:border-white/10 dark:bg-zinc-900/95 dark:shadow-black/50`}
        >
          {SUPPORTED_LANGUAGES.map((option) => {
            const active = option.code === lang;
            return (
              <button
                key={option.code}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  if (option.code !== lang) {
                    onChangeLang(option.code);
                  }
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                  active
                    ? 'bg-emerald-500/12 font-semibold text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
                    : 'font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-white/8 dark:hover:text-zinc-50'
                }`}
              >
                <span className="truncate">{option.nativeLabel}</span>
                {active && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
