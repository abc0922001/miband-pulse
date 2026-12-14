import { Flame } from 'lucide-react';
import { memo } from 'react';
import { copy, type Lang } from '../../lib/i18n';
import type { DailyOverview } from '../../lib/types';
import { InfoTip } from '../InfoTip';
import { Card } from '../ui';

interface DailyBurnCardProps {
  lang: Lang;
  data: DailyOverview;
  onGoSettings: () => void;
}

export const DailyBurnCard = memo(function DailyBurnCard({
  lang,
  data,
  onGoSettings,
}: DailyBurnCardProps) {
  const t = copy[lang];

  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <Flame className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
          <span>{t.dailyBurnTitle}</span>
          <InfoTip text={t.tipDailyBurn} align="left" />
        </h3>
        <div className="flex items-center gap-2">
          {(data.caloriesSource === 'heart_rate' || data.caloriesSource === 'device') && (
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
              {data.caloriesSource === 'heart_rate' ? t.caloriesFromHr : t.caloriesFromDevice}
            </span>
          )}
          {data.bmrCalories == null && (
            <button
              type="button"
              onClick={onGoSettings}
              className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
            >
              {data.caloriesSource === 'heart_rate' ? t.addHeightForBmr : t.setBodyMetricsHint} →
            </button>
          )}
        </div>
      </div>

      {data.bmrCalories != null && data.totalCalories != null ? (
        <div className="mt-3 grid grid-cols-3 gap-2 sm:gap-3">
          <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
            <div className="text-[11px] font-medium leading-tight text-zinc-500 dark:text-zinc-400">
              {t.activeCaloriesLabel}
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-1 tabular-nums">
              <span className="text-base font-bold leading-none text-amber-600 dark:text-amber-400 sm:text-xl">
                {(data.activeCalories ?? 0).toLocaleString()}
              </span>
              <span className="text-[10px] font-medium text-zinc-500">kcal</span>
            </div>
          </div>
          <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
            <div className="text-[11px] font-medium leading-tight text-zinc-500 dark:text-zinc-400">
              {t.bmrLabel}
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-1 tabular-nums">
              <span className="text-base font-bold leading-none text-zinc-800 dark:text-zinc-200 sm:text-xl">
                {data.bmrCalories.toLocaleString()}
              </span>
              <span className="text-[10px] font-medium text-zinc-500">kcal</span>
            </div>
          </div>
          <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
            <div className="text-[11px] font-medium leading-tight text-zinc-500 dark:text-zinc-400">
              {t.totalBurnLabel}
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-1 tabular-nums">
              <span className="text-base font-bold leading-none text-emerald-600 dark:text-emerald-400 sm:text-xl">
                {data.totalCalories.toLocaleString()}
              </span>
              <span className="text-[10px] font-medium text-zinc-500">kcal</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            {t.activeCaloriesLabel}:
          </span>
          <span className="text-2xl font-bold leading-none text-amber-600 dark:text-amber-400">
            {(data.activeCalories ?? 0).toLocaleString()}
          </span>
          <span className="text-xs font-medium text-zinc-500">kcal</span>
        </div>
      )}
    </Card>
  );
});
