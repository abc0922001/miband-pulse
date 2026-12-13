import { useMemo } from 'react';
import { Brain, Flame, Footprints, HeartPulse } from 'lucide-react';
import { copy, Lang } from '../lib/i18n';
import { CardioFitnessRating, TrainingLoadStatus, TrendsResponse } from '../lib/types';
import {
  BaselineLineChart,
  CaloriesTrendChart,
  RecoveryStrainChart,
  StressTrendChart,
} from './Charts';
import { InfoTip } from './InfoTip';
import { WorkoutsCard } from './WorkoutsCard';

interface TrendsViewProps {
  lang: Lang;
  trends: TrendsResponse | null;
  days: number;
  loading?: boolean;
  onChangeDays: (days: number) => void;
}

export function TrendsView({ lang, trends, days, loading = false, onChangeDays }: TrendsViewProps) {
  const t = copy[lang];
  const load = trends?.trainingLoad;
  const fitness = trends?.cardioFitness;

  const ratingBadgeMap: Record<CardioFitnessRating, { label: string; cls: string }> = {
    superior: {
      label: t.ratingSuperior,
      cls: 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
    },
    excellent: {
      label: t.ratingExcellent,
      cls: 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400',
    },
    good: {
      label: t.ratingGood,
      cls: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300',
    },
    fair: {
      label: t.ratingFair,
      cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    },
    poor: {
      label: t.ratingPoor,
      cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    },
  };

  const wornDays = load?.wornDays ?? load?.activeSpanDays ?? 0;
  const hasFullBaseButLowWeek = wornDays >= 14 && load?.status === 'calibrating';

  const loadBadgeMap: Record<TrainingLoadStatus, { label: string; cls: string }> = {
    calibrating: {
      label: hasFullBaseButLowWeek
        ? t.loadStatusWeeklyNeeded
        : wornDays > 0
          ? `${t.loadStatusCalibrating} · ${Math.min(wornDays, 14)}/14${t.daysShortUnit}`
          : t.loadStatusCalibrating,
      cls: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
    },
    undertraining: {
      label: t.loadStatusUndertraining,
      cls: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300',
    },
    maintaining: {
      label: t.loadStatusMaintaining,
      cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    },
    productive: {
      label: t.loadStatusProductive,
      cls: 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400',
    },
    overreaching: {
      label: t.loadStatusOverreaching,
      cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    },
  };

  const loadSummaryMap: Record<TrainingLoadStatus, string> = {
    calibrating: hasFullBaseButLowWeek
      ? t.loadSummaryWeeklyNeeded
      : t.loadSummaryCalibrating.replace('{days}', String(Math.min(wornDays, 14))),
    undertraining: t.loadSummaryUndertraining,
    maintaining: t.loadSummaryMaintaining,
    productive: t.loadSummaryProductive,
    overreaching: t.loadSummaryOverreaching,
  };

  const hrvPoints = useMemo(
    () => (trends?.points ?? []).map((p) => ({ date: p.date, value: p.hrvMs })),
    [trends?.points],
  );
  const rhrPoints = useMemo(
    () => (trends?.points ?? []).map((p) => ({ date: p.date, value: p.restingHrBpm })),
    [trends?.points],
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          {t.trendsTitle}
        </h2>
        <div className="flex gap-1 rounded-xl border border-zinc-200 bg-white p-1 shadow-xs dark:border-white/8 dark:bg-zinc-900 dark:shadow-none">
          {[7, 30, 60].map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => onChangeDays(d)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                days === d
                  ? 'bg-zinc-900 text-white dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              {d}D
            </button>
          ))}
        </div>
      </div>

      <div className={`grid grid-cols-1 gap-4 transition-opacity duration-200 lg:grid-cols-2 ${loading && trends ? 'opacity-65' : ''}`}>
        {/* 7d vs 28d Training Load Balance (ACWR + Weekly Fat-Burn Aerobic Goal) */}
        {load && (
          <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <Flame className="h-3.5 w-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                <span>{t.trainingLoadTitle}</span>
              </h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${loadBadgeMap[load.status].cls}`}
              >
                {loadBadgeMap[load.status].label}
              </span>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {loadSummaryMap[load.status]}
            </p>

            <div className="mt-3.5 grid grid-cols-3 gap-2 sm:gap-3">
              <div className="flex min-w-0 flex-col justify-between rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3.5">
                <div className="flex items-center gap-1 text-[10px] font-medium leading-4 text-zinc-500 dark:text-zinc-400 sm:text-[11px]">
                  <span className="truncate">{t.acute7dLabel}</span>
                  <InfoTip text={t.tipAcuteLoad} align="left" />
                </div>
                <div className="mt-2 flex flex-wrap items-baseline gap-1 tabular-nums">
                  <span className="text-base font-bold leading-none text-cyan-600 dark:text-cyan-400 sm:text-2xl">
                    {load.acuteTrimp7d}
                  </span>
                  <span className="whitespace-nowrap text-[10px] font-medium text-zinc-500">
                    {t.loadUnit}
                  </span>
                </div>
                <div className="mt-1.5 text-[10px] leading-tight text-zinc-500">
                  {t.acute7dSub}
                </div>
              </div>
              <div className="flex min-w-0 flex-col justify-between rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3.5">
                <div className="flex items-center gap-1 text-[10px] font-medium leading-4 text-zinc-500 dark:text-zinc-400 sm:text-[11px]">
                  <span className="truncate">{t.chronic28dLabel}</span>
                  <InfoTip text={t.tipChronicLoad} align="center" />
                </div>
                <div className="mt-2 flex flex-wrap items-baseline gap-1 tabular-nums">
                  <span className="text-base font-bold leading-none text-zinc-900 dark:text-zinc-100 sm:text-2xl">
                    {load.chronicTrimp28d}
                  </span>
                  <span className="whitespace-nowrap text-[10px] font-medium text-zinc-500">
                    {t.loadUnit}
                  </span>
                </div>
                <div className="mt-1.5 text-[10px] leading-tight text-zinc-500">
                  {t.chronic28dSub}
                </div>
              </div>
              <div className="flex min-w-0 flex-col justify-between rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3.5">
                <div className="flex items-center gap-1 text-[10px] font-medium leading-4 text-zinc-500 dark:text-zinc-400 sm:text-[11px]">
                  <span className="truncate">{t.acwrLabel}</span>
                  <InfoTip text={t.tipAcwr} align="right" />
                </div>
                <div className="mt-2 flex items-baseline gap-1.5 tabular-nums">
                  <span
                    className={`text-base font-bold leading-none sm:text-2xl ${
                      load.status === 'overreaching'
                        ? 'text-amber-600 dark:text-amber-400'
                        : load.status === 'undertraining'
                          ? 'text-sky-600 dark:text-sky-400'
                          : load.status === 'calibrating'
                            ? 'text-zinc-600 dark:text-zinc-300'
                            : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {load.acwr != null ? `${load.acwr.toFixed(2)}×` : '—'}
                  </span>
                </div>
                <div className="mt-1.5 text-[10px] leading-tight text-zinc-500">
                  {t.acwrSweetSpot}
                </div>
              </div>
            </div>

            <div className="mt-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1 text-zinc-600 dark:text-zinc-300">
                  <span>{t.weeklyAerobicLabel}</span>
                  <InfoTip text={t.tipWeeklyAerobic} align="left" />
                </span>
                <span className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {load.weeklyAerobicMin} / {load.weeklyAerobicGoalMin} {t.weeklyAerobicUnit}
                  <span className="ml-1.5 hidden text-[11px] font-normal text-zinc-500 sm:inline">
                    ({t.weeklyAerobicGoal})
                  </span>
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-emerald-500 transition-all duration-500 dark:from-cyan-400 dark:to-emerald-400"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round((load.weeklyAerobicMin / load.weeklyAerobicGoalMin) * 100),
                    )}%`,
                  }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Cardio Fitness: Est. VO2 max & Fitness Age */}
        {fitness && (
          <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <HeartPulse className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>{t.cardioFitnessTitle}</span>
                <InfoTip text={t.tipCardioFitness} align="left" />
              </h3>
              <div className="flex items-center gap-1.5">
                {(fitness.method === 'running_calibrated' ||
                  fitness.method === 'walking_calibrated') && (
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                    {fitness.method === 'running_calibrated'
                      ? `${t.methodRunningCalibrated} · ${t.estimatedBadge}`
                      : `${t.methodWalkingCalibrated} · ${t.estimatedBadge}`}
                  </span>
                )}
                {fitness.rating && (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${ratingBadgeMap[fitness.rating].cls}`}
                  >
                    {ratingBadgeMap[fitness.rating].label}
                  </span>
                )}
              </div>
            </div>

            {fitness.vo2Max == null || fitness.fitnessAge == null ? (
              <div className="mt-3 flex items-start gap-2.5 rounded-xl bg-zinc-100/90 p-3.5 dark:bg-zinc-950/75">
                <Footprints className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="space-y-1">
                  <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                    {t.cardioFitnessUncalibratedTitle}
                  </p>
                  <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {t.cardioFitnessCalibrating}
                  </p>
                  {fitness.normRange && (
                    <p className="pt-0.5 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      {t.vo2NormRangeLabel} ({fitness.actualAge} {t.yearsUnit}):{' '}
                      {fitness.normRange.goodMin.toFixed(1)}–{fitness.normRange.excellentMin.toFixed(1)}{' '}
                      mL/kg/min
                    </p>
                  )}
                  {(fitness.excludedHillyWorkoutsCount ?? 0) > 0 && (
                    <p className="pt-0.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                      {t.cardioFitnessHillyExcludedHint.replace(
                        '{n}',
                        String(fitness.excludedHillyWorkoutsCount),
                      )}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:gap-3">
                  <div className="flex flex-col rounded-xl bg-zinc-100/90 p-3 dark:bg-zinc-950/75 sm:p-3.5">
                    <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      {t.vo2MaxLabel}
                    </div>
                    <div className="mt-2 flex items-baseline gap-1.5 tabular-nums">
                      <span className="text-2xl font-bold leading-none text-emerald-600 dark:text-emerald-400">
                        {fitness.vo2Max.toFixed(1)}
                      </span>
                      <span className="text-[11px] font-medium text-zinc-500">mL/kg/min</span>
                    </div>
                    {fitness.normRange && (
                      <div className="mt-1.5 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                        {t.vo2NormRangeLabel}:{' '}
                        <span className="whitespace-nowrap">
                          {fitness.normRange.goodMin.toFixed(1)}–
                          {fitness.normRange.excellentMin.toFixed(1)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col rounded-xl bg-zinc-100/90 p-3 dark:bg-zinc-950/75 sm:p-3.5">
                    <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      {t.fitnessAgeLabel}
                    </div>
                    <div className="mt-2 flex flex-wrap items-baseline gap-2 tabular-nums">
                      <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-100">
                        {fitness.fitnessAge}
                        <span className="ml-1 text-xs font-medium text-zinc-500">
                          {t.yearsUnit}
                        </span>
                      </span>
                      {fitness.ageDelta != null && (
                        <span
                          className={`text-[11px] font-medium ${
                            fitness.ageDelta <= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {fitness.ageDelta < 0
                            ? t.youngerBy.replace('{n}', String(Math.abs(fitness.ageDelta)))
                            : fitness.ageDelta > 0
                              ? t.olderBy.replace('{n}', String(fitness.ageDelta))
                              : t.sameAsActualAge}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {fitness.normRange &&
                  (() => {
                    const nr = fitness.normRange;
                    const rawScaleMin =
                      Math.round((nr.fairMin - (nr.goodMin - nr.fairMin)) * 10) / 10;
                    const scaleMin = Math.max(
                      8,
                      Math.min(rawScaleMin, Math.max(8, Math.round((nr.fairMin - 2) * 10) / 10)),
                    );
                    const scaleMax =
                      Math.round((nr.superiorMin + (nr.superiorMin - nr.excellentMin)) * 10) / 10;
                    const span = Math.max(1, scaleMax - scaleMin);
                    const pct = (v: number) => Math.max(0, Math.min(100, ((v - scaleMin) / span) * 100));
                    const markerPct = Math.max(2, Math.min(98, pct(fitness.vo2Max!)));
                    const segs = [
                      { from: scaleMin, to: nr.fairMin, cls: 'bg-rose-500/75' },
                      { from: nr.fairMin, to: nr.goodMin, cls: 'bg-amber-400/80' },
                      { from: nr.goodMin, to: nr.excellentMin, cls: 'bg-cyan-500/80' },
                      { from: nr.excellentMin, to: nr.superiorMin, cls: 'bg-teal-500/85' },
                      { from: nr.superiorMin, to: scaleMax, cls: 'bg-emerald-400' },
                    ];
                    const ticks = [nr.fairMin, nr.goodMin, nr.excellentMin, nr.superiorMin];

                    return (
                      <div className="mt-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                          <span>
                            {t.vo2ScaleCaption.replace('{age}', String(fitness.actualAge))}
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="flex items-center gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-rose-500/75" />
                              {t.ratingPoor}
                            </span>
                            <span className="flex items-center gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-cyan-500/80" />
                              {t.ratingGood}
                            </span>
                            <span className="flex items-center gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                              {t.ratingSuperior}
                            </span>
                          </div>
                        </div>

                        <div className="relative mt-2 h-2 w-full">
                          <div className="flex h-full w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                            {segs.map((s, idx) => (
                              <div
                                key={idx}
                                className={s.cls}
                                style={{ width: `${((s.to - s.from) / span) * 100}%` }}
                              />
                            ))}
                          </div>
                          <div
                            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-zinc-900 shadow dark:border-zinc-950 dark:bg-white"
                            style={{ left: `${markerPct}%` }}
                          />
                        </div>

                        <div className="relative mt-1.5 h-3.5 text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
                          {ticks.map((v) => (
                            <span
                              key={v}
                              className="absolute -translate-x-1/2"
                              style={{ left: `${pct(v)}%` }}
                            >
                              {v.toFixed(1)}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                {(fitness.excludedHillyWorkoutsCount ?? 0) > 0 && (
                  <p className="mt-2.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {t.cardioFitnessHillyExcludedHint.replace(
                      '{n}',
                      String(fitness.excludedHillyWorkoutsCount),
                    )}
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {/* Recovery vs Strain (Hero full-width chart on desktop) */}
        <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              <span>{t.recoveryStrainTitle}</span>
              <InfoTip text={t.tipRecoveryStrain} align="left" />
            </h3>
            <div className="flex items-center gap-3 text-[10px] text-zinc-500 dark:text-zinc-400">
              <span className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                  <span className="h-2 w-2 rounded-full bg-emerald-500/85 dark:bg-emerald-400/80" />
                  <span className="h-2 w-2 rounded-full bg-amber-500/85 dark:bg-amber-400/80" />
                  <span className="h-2 w-2 rounded-full bg-rose-500/85 dark:bg-rose-400/80" />
                </span>
                {t.recovery}
              </span>
              <span className="flex items-center gap-1">
                <span className="h-0.5 w-3 bg-cyan-500 dark:bg-cyan-400" />
                {t.strain}
              </span>
            </div>
          </div>
          <div className="mt-3">
            <RecoveryStrainChart
              points={trends?.points ?? []}
              recoveryLabel={t.recovery}
              strainLabel={t.strain}
            />
          </div>
        </div>

        {/* HRV Trend */}
        <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              <span>{t.hrvTrendTitle}</span>
              <InfoTip text={t.tipHrvTrend} align="left" />
            </h3>
            {trends?.hrvBaselineMean != null && (
              <span className="shrink-0 whitespace-nowrap text-[11px] font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
                {t.baseline} {trends.hrvBaselineMean} ms
                {trends.hrvBaselineStd != null ? ` ± ${trends.hrvBaselineStd}` : ''}
              </span>
            )}
          </div>
          <div className="mt-3">
            <BaselineLineChart
              points={hrvPoints}
              mean={trends?.hrvBaselineMean ?? null}
              std={trends?.hrvBaselineStd ?? null}
              color="#10b981"
              tooltipValueClassName="text-emerald-700 dark:text-emerald-400"
              unit="ms"
            />
          </div>
        </div>

        {/* RHR Trend */}
        <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              <span>{t.rhrTrendTitle}</span>
              <InfoTip text={t.tipRhrTrend} align="left" />
            </h3>
            {trends?.rhrBaselineMean != null && (
              <span className="shrink-0 whitespace-nowrap text-[11px] font-medium tabular-nums text-rose-600 dark:text-rose-400">
                {t.baseline} {trends.rhrBaselineMean} bpm
                {trends.rhrBaselineStd != null ? ` ± ${trends.rhrBaselineStd}` : ''}
              </span>
            )}
          </div>
          <div className="mt-3">
            <BaselineLineChart
              points={rhrPoints}
              mean={trends?.rhrBaselineMean ?? null}
              std={trends?.rhrBaselineStd ?? null}
              color="#f43f5e"
              tooltipValueClassName="text-rose-700 dark:text-rose-400"
              unit="bpm"
            />
          </div>
        </div>

        {/* Daily Calorie Burn Trend + Daily Stress Trend (2 columns on desktop when stress trend exists) */}
        {(() => {
          const hasStressTrend = Boolean(
            trends && trends.points.some((p) => p.stressAvg != null && p.stressAvg > 0),
          );
          return (
            <>
              <div
                className={`flex h-full flex-col rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5${
                  hasStressTrend ? '' : ' lg:col-span-2'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                    <Flame className="h-3.5 w-3.5 shrink-0 text-amber-500 dark:text-amber-400" />
                    <span>{t.caloriesTrendTitle}</span>
                    <InfoTip text={t.tipCaloriesTrend} align="left" />
                  </h3>
                  {trends?.avgActiveCalories != null && (
                    <span className="shrink-0 text-[11px] font-medium tabular-nums text-amber-600 dark:text-amber-400">
                      {t.avgDailyActiveLabel} {trends.avgActiveCalories.toLocaleString()} kcal
                      {trends.bmrCalories != null && (
                        <span className="ml-1.5 text-zinc-500 dark:text-zinc-400">
                          · {t.estTotalShort} ≈{' '}
                          {(trends.avgActiveCalories + trends.bmrCalories).toLocaleString()} kcal
                        </span>
                      )}
                    </span>
                  )}
                </div>
                <div className="mt-3">
                  <CaloriesTrendChart
                    points={trends?.points ?? []}
                    avgActiveCalories={trends?.avgActiveCalories ?? null}
                    bmrCalories={trends?.bmrCalories ?? null}
                    activeLabel={t.activeCaloriesLabel}
                    totalLabel={t.estTotalShort}
                  />
                </div>
              </div>

              {/* Daily Stress Trend & Next-Day HRV Correlation */}
              {hasStressTrend && trends && (
                <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                        <Brain className="h-3.5 w-3.5 shrink-0 text-sky-500 dark:text-sky-400" />
                        <span>{t.stressTrendTitle}</span>
                        <InfoTip text={t.tipStressTrend} align="left" />
                      </h3>
                      {trends.avgStress != null && (
                        <span className="shrink-0 whitespace-nowrap text-[11px] font-medium tabular-nums text-sky-600 dark:text-sky-400">
                          {t.avgStressLabel} {trends.avgStress}
                        </span>
                      )}
                    </div>
                    <div className="mt-3">
                      <StressTrendChart
                        points={trends.points}
                        avgStress={trends.avgStress ?? null}
                        avgLabel={t.stressAvgLabel}
                        highTimeLabel={t.stressHighTimeLabel}
                      />
                    </div>
                  </div>
                  {trends.stressHrvCorrelation && (() => {
                    const corr = trends.stressHrvCorrelation;
                    const diffAbs = Math.abs(corr.hrvDiffPct);
                    const text =
                      corr.hrvDiffPct < 0
                        ? t.stressHrvInsightLower
                            .replace('{th}', String(corr.thresholdStress))
                            .replace('{high}', String(corr.highStressNextHrvAvg))
                            .replace('{calm}', String(corr.calmNextHrvAvg))
                            .replace('{diff}', String(diffAbs))
                        : corr.hrvDiffPct > 0
                          ? t.stressHrvInsightHigher
                              .replace('{th}', String(corr.thresholdStress))
                              .replace('{high}', String(corr.highStressNextHrvAvg))
                              .replace('{calm}', String(corr.calmNextHrvAvg))
                              .replace('{diff}', String(diffAbs))
                          : t.stressHrvInsightFlat
                              .replace('{th}', String(corr.thresholdStress))
                              .replace('{calm}', String(corr.calmNextHrvAvg))
                              .replace('{days}', String(corr.pairedDays));
                    return (
                      <div className="mt-3 rounded-xl bg-zinc-100/90 px-3 py-2.5 dark:bg-zinc-950/75">
                        <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200">
                          {t.stressHrvCalloutTitle}
                        </div>
                        <p className="mt-0.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                          {text}
                        </p>
                      </div>
                    );
                  })()}
                </div>
              )}
            </>
          );
        })()}

        {/* Workout Log */}
        <WorkoutsCard
          lang={lang}
          workouts={trends?.workouts ?? []}
          days={days}
          loading={loading || trends === null}
        />
      </div>
    </div>
  );
}
