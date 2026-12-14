import { copy, Lang } from '../lib/i18n';

export const DONATE_URL = 'https://www.paypal.com/ncp/payment/9DTDTDPS7HE38';
export const SHOW_DONATE = import.meta.env.VITE_HIDE_DONATE !== 'true';

interface AppFooterProps {
  className?: string;
  lang?: Lang;
  hideDonate?: boolean;
}

export function AppFooter({ className = '', lang, hideDonate = false }: AppFooterProps) {
  const donateLabel = copy[lang ?? 'en'].supportTitle;
  return (
    <footer
      className={`text-center text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400 ${className}`.trim()}
    >
      <div>
        © 2026{' '}
        <a
          href="https://cmwang.dev"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-700 underline-offset-2 transition hover:text-emerald-600 hover:underline dark:text-zinc-300 dark:hover:text-emerald-400"
        >
          cmwang.dev
        </a>
        {' · '}
        <a
          href="https://github.com/chiehmin/miband-pulse"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-700 underline-offset-2 transition hover:text-emerald-600 hover:underline dark:text-zinc-300 dark:hover:text-emerald-400"
        >
          GitHub
        </a>
        {SHOW_DONATE && !hideDonate && (
          <>
            {' · '}
            <a
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-amber-700 underline-offset-2 transition hover:text-amber-600 hover:underline dark:text-amber-400 dark:hover:text-amber-300"
            >
              {donateLabel}
            </a>
          </>
        )}
      </div>
      <div className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
        MiBand Pulse ·{' '}
        <a
          href="https://creativecommons.org/licenses/by-nc-sa/4.0/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-600 underline-offset-2 transition hover:text-zinc-900 hover:underline dark:text-zinc-400 dark:hover:text-zinc-200"
        >
          CC BY-NC-SA 4.0
        </a>
      </div>
    </footer>
  );
}
