import { Flame } from 'lucide-react';
import { memo } from 'react';
import { copy, type Lang } from '../../lib/i18n';
import type { TargetAdviceCode, TargetStrainGuidance } from '../../lib/types';
import { InfoTip } from '../InfoTip';

interface TargetStrainCardProps {
  lang: Lang;
  target: TargetStrainGuidance;
}

export const TargetStrainCard = memo(function TargetStrainCard({
  lang,
  target,
}: TargetStrainCardProps) {
  const t = copy[lang];
  const adviceMap: Record<TargetAdviceCode, string> = {
    green_push: t.adviceGreenPush,
    green_boost: t.adviceGreenBoost,
    yellow_steady: t.adviceYellowSteady,
    red_recover: t.adviceRedRecover,
    health_alert_rest: t.adviceHealthAlertRest,
    capped_overreach: t.adviceCappedOverreach,
    in_zone_done: t.adviceInZoneDone,
    above_target: t.adviceAboveTarget,
    calibrating_moderate: t.adviceCalibratingModerate,
    awaiting_sleep: t.adviceAwaitingSleep,
  };

  const isAwaitingSleep = target.adviceCode === 'awaiting_sleep';

  return (
    <div className="rounded-2xl border border-cyan-500/25 bg-white p-4 shadow-xs dark:border-cyan-400/15 dark:bg-zinc-900/75 dark:shadow-none md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
            <Flame className="h-3.5 w-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
            <span>{t.targetStrainTitle}</span>
            <InfoTip text={t.tipTargetStrain} align="left" />
          </h3>
          {!isAwaitingSleep && (
            <span
              className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                target.progressStatus === 'in_zone'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                  : target.progressStatus === 'above'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
              }`}
            >
              {target.progressStatus === 'in_zone'
                ? t.targetInZoneBadge
                : target.progressStatus === 'above'
                  ? t.targetAboveBadge
                  : t.targetBelowBadge}
            </span>
          )}
        </div>
        {!isAwaitingSleep && (
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            {t.targetRangeLabel}:{' '}
            <strong className="text-zinc-900 dark:text-zinc-100">
              {target.minPct}–{target.maxPct}%
            </strong>{' '}
            <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
              ({target.minIndex.toFixed(1)}–{target.maxIndex.toFixed(1)} / 21)
            </span>
            <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
            {t.targetCurrentLabel}:{' '}
            <strong className="text-cyan-600 dark:text-cyan-400">{target.currentPct}%</strong>
          </div>
        )}
      </div>

      {!isAwaitingSleep && (
        <div className="relative mt-3.5 h-2.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div
            className="absolute inset-y-0 rounded-full bg-emerald-500/25 ring-1 ring-emerald-500/45 dark:bg-emerald-400/25 dark:ring-emerald-400/40"
            style={{
              left: `${target.minPct}%`,
              width: `${Math.max(4, target.maxPct - target.minPct)}%`,
            }}
          />
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              target.progressStatus === 'in_zone'
                ? 'bg-emerald-500 dark:bg-emerald-400'
                : target.progressStatus === 'above'
                  ? 'bg-amber-500 dark:bg-amber-400'
                  : 'bg-cyan-500 dark:bg-cyan-400'
            }`}
            style={{ width: `${Math.min(100, Math.max(0, target.currentPct))}%` }}
          />
          <div
            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-zinc-900 shadow dark:border-zinc-950 dark:bg-white"
            style={{ left: `${Math.min(100, Math.max(0, target.currentPct))}%` }}
          />
        </div>
      )}

      <p className="mt-3 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
        {adviceMap[target.adviceCode]}
      </p>
    </div>
  );
});
