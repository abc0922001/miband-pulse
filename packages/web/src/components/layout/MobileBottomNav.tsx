import { memo } from 'react';
import type { Lang } from '../../lib/i18n';
import { type AppTab, buildNavItems } from './AppHeader';

interface MobileBottomNavProps {
  lang: Lang;
  tab: AppTab;
  onSelectTab: (tab: AppTab) => void;
}

export const MobileBottomNav = memo(function MobileBottomNav({
  lang,
  tab,
  onSelectTab,
}: MobileBottomNavProps) {
  const navItems = buildNavItems(lang);

  return (
    <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200/85 bg-white dark:border-white/10 dark:bg-zinc-950 md:hidden">
      <div className="mx-auto grid max-w-lg grid-cols-4 px-2 pt-1.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`flex flex-col items-center gap-0.5 py-1 text-[11px] font-medium transition active:scale-95 ${
                active
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300'
              }`}
            >
              <span
                className={`flex h-7 w-12 items-center justify-center rounded-full transition-colors ${
                  active ? 'bg-emerald-500/12 dark:bg-emerald-400/15' : 'bg-transparent'
                }`}
              >
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
});
