import { Activity, Footprints, Heart, Wind } from 'lucide-react';
import { memo } from 'react';
import { copy, formatMinutes, type Lang } from '../../lib/i18n';
import type { DailyOverview } from '../../lib/types';
import { recoveryZoneHex } from '../../lib/zones';
import { GaugeRing } from '../GaugeRing';
import { InfoTip } from '../InfoTip';

interface HeroVitalsSectionProps {
  lang: Lang;
  data: DailyOverview | null;
  loading: boolean;
}

export const HeroVitalsSection = memo(function HeroVitalsSection({
  lang,
  data,
  loading,
}: HeroVitalsSectionProps) {
  const t = copy[lang];
  const stepGoal = data?.stepGoal && data.stepGoal > 0 ? data.stepGoal : 8000;

  const recoveryColor = data ? recoveryZoneHex(data.recovery.zone) : '#71717a';

  const recoveryPillCls =
    data?.recovery.zone === 'green'
      ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400'
      : data?.recovery.zone === 'yellow'
        ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400'
        : data?.recovery.zone === 'red'
          ? 'bg-rose-500/15 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400'
          : 'bg-zinc-500/15 text-zinc-600 dark:bg-zinc-500/15 dark:text-zinc-400';

  const zoneText = !data
    ? '—'
    : data.recovery.zone === 'green'
      ? t.zoneGreen
      : data.recovery.zone === 'yellow'
        ? t.zoneYellow
        : data.recovery.zone === 'red'
          ? t.zoneRed
          : data.recovery.zone === 'pending'
            ? t.zonePending
            : t.zoneCalibrating;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <div className="flex flex-col justify-between rounded-3xl border border-zinc-200/90 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900/75 dark:shadow-lg md:p-6 lg:col-span-7">
        <div className="grid grid-cols-3 gap-2 sm:gap-4">
          <GaugeRing
            value={data?.recovery.score ?? null}
            label={t.recovery}
            sublabel={
              data?.recovery.score != null && data.recovery.calibrating
                ? t.calibratingShort
                : undefined
            }
            color={recoveryColor}
          />
          <GaugeRing
            value={data ? data.strain.strainPct : null}
            label={t.strain}
            sublabel={data ? `${data.strain.strainIndex.toFixed(1)} / 21` : undefined}
            color="#06b6d4"
          />
          <GaugeRing
            value={data?.sleep.score ?? null}
            label={t.sleep}
            sublabel={
              data && data.sleep.durationMin > 0 ? formatMinutes(data.sleep.durationMin) : undefined
            }
            color="#6366f1"
          />
        </div>
        <div className="mt-4 flex items-center justify-center">
          <span className={`rounded-full px-3 py-1 text-xs font-medium ${recoveryPillCls}`}>
            {loading && !data ? '...' : zoneText}
          </span>
        </div>
      </div>

      {/* Vitals Grid: 2x2 on phones & desktop sidebar, 4-across on foldable/tablet (equal height cards) */}
      <div
        data-vitals-grid="true"
        className="grid grid-cols-2 auto-rows-fr gap-3 md:grid-cols-4 lg:col-span-5 lg:grid-cols-2"
      >
        <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
          <div>
            <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
              <span className="flex items-center gap-1">
                {t.hrv}
                <InfoTip text={t.tipHrv} align="left" />
              </span>
              <Activity className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                {data?.hrvMs != null ? data.hrvMs : '—'}
              </span>
              {data?.hrvMs != null && (
                <span className="text-xs text-zinc-500 dark:text-zinc-400">ms</span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            {data?.recovery.hrvDeltaPct != null ? (
              <span
                className={
                  data.recovery.hrvDeltaPct >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }
              >
                {data.recovery.hrvDeltaPct >= 0 ? '+' : ''}
                {data.recovery.hrvDeltaPct}% · {t.baseline}{' '}
                <span className="whitespace-nowrap">{data.recovery.hrvBaseline?.mean} ms</span>
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
        </div>

        <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
          <div>
            <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
              <span className="flex items-center gap-1">
                {t.rhr}
                <InfoTip text={t.tipRhr} align="right" />
              </span>
              <Heart className="h-4 w-4 text-rose-500 dark:text-rose-400" />
            </div>
            <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                {data?.restingHrBpm != null ? data.restingHrBpm : '—'}
              </span>
              {data?.restingHrBpm != null && (
                <span className="text-xs text-zinc-500 dark:text-zinc-400">bpm</span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            {data?.recovery.rhrDeltaBpm != null ? (
              <span
                className={
                  data.recovery.rhrDeltaBpm <= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }
              >
                {data.recovery.rhrDeltaBpm > 0 ? '+' : ''}
                {data.recovery.rhrDeltaBpm} bpm · {t.baseline}{' '}
                <span className="whitespace-nowrap">{data.recovery.rhrBaseline?.mean} bpm</span>
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
        </div>

        <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
          <div>
            <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
              <span>{t.spo2}</span>
              <Wind className="h-4 w-4 text-sky-500 dark:text-sky-400" />
            </div>
            <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                {data?.spo2Avg != null ? data.spo2Avg : '—'}
              </span>
              {data?.spo2Avg != null && (
                <span className="text-xs text-zinc-500 dark:text-zinc-400">%</span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
            {data?.spo2Avg == null ? (
              <span>—</span>
            ) : data.spo2Avg >= 95 ? (
              <span className="text-sky-600 dark:text-sky-400">{t.spo2NormalNote}</span>
            ) : (
              <span className="text-amber-600 dark:text-amber-400">{t.spo2LowNote}</span>
            )}
          </div>
        </div>

        <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
          <div>
            <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
              <span>{t.steps}</span>
              <Footprints className="h-4 w-4 text-amber-500 dark:text-amber-400" />
            </div>
            <div className="mt-2.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums">
              <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                {data ? data.steps.toLocaleString() : '—'}
              </span>
              {data && (
                <span className="whitespace-nowrap text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  / {stepGoal.toLocaleString()}
                </span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
            {data ? (
              <>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={`h-full rounded-full ${
                      data.steps >= stepGoal ? 'bg-emerald-500' : 'bg-amber-500 dark:bg-amber-400'
                    }`}
                    style={{ width: `${Math.min(100, (data.steps / stepGoal) * 100)}%` }}
                  />
                </div>
                <div className="mt-1.5">
                  {data.steps >= stepGoal ? (
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {t.stepGoalReached} · {Math.round((data.steps / stepGoal) * 100)}%
                    </span>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400">
                      {Math.round((data.steps / stepGoal) * 100)}% ·{' '}
                      {t.stepGoalRemaining.replace('{n}', (stepGoal - data.steps).toLocaleString())}
                    </span>
                  )}
                </div>
              </>
            ) : (
              <span>—</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
