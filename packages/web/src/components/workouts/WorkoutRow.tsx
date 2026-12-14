import { ChevronDown, Heart, HeartPulse, Mountain, Wind } from 'lucide-react';
import { memo } from 'react';
import { copy, type Lang } from '../../lib/i18n';
import type { WorkoutSummary } from '../../lib/types';
import {
  formatDurationSec,
  formatPace,
  formatWorkoutTime,
  formatZoneSec,
  localizeSportName,
  sportVisual,
} from './workoutMeta';

interface WorkoutRowProps {
  workout: WorkoutSummary;
  rowKey: string;
  lang: Lang;
  compact: boolean;
  isExpanded: boolean;
  onToggleExpand: (rowKey: string) => void;
}

export const WorkoutRow = memo(function WorkoutRow({
  workout: w,
  rowKey,
  lang,
  compact,
  isExpanded,
  onToggleExpand,
}: WorkoutRowProps) {
  const t = copy[lang];
  const { Icon, badgeCls } = sportVisual(w.sportKey, w.category);
  const sportName = localizeSportName(w.sportKey, w.category, lang);
  const isRide = /(rid|cycl|spin)/i.test(`${w.sportKey} ${w.category}`);
  const avgSpeedKmh =
    w.distanceM != null &&
    Number.isFinite(w.distanceM) &&
    w.distanceM > 0 &&
    Number.isFinite(w.durationSec) &&
    w.durationSec > 0
      ? w.distanceM / 1000 / (w.durationSec / 3600)
      : null;
  const z = w.zonesSec;
  const totalZoneSec =
    (z?.warmup ?? 0) +
    (z?.fatBurn ?? 0) +
    (z?.aerobic ?? 0) +
    (z?.anaerobic ?? 0) +
    (z?.extreme ?? 0);
  const { timeText, tzTag } = formatWorkoutTime(w.startTime, compact, w.tzOffsetMin);

  const detailItems: Array<{ key: string; label: string; value: string }> = [];
  if (w.elevationGainM != null && w.elevationGainM > 0) {
    detailItems.push({
      key: 'elevGain',
      label: t.elevationGainLabel,
      value: `↗ ${Math.round(w.elevationGainM)} m`,
    });
  }
  if (w.elevationLossM != null && w.elevationLossM > 0) {
    detailItems.push({
      key: 'elevLoss',
      label: t.elevationLossLabel,
      value: `↘ ${Math.round(w.elevationLossM)} m`,
    });
  }
  if (w.aerobicEffect != null && w.aerobicEffect > 0) {
    detailItems.push({
      key: 'aerobicTe',
      label: t.aerobicEffectLabel,
      value: `${w.aerobicEffect.toFixed(1)} / 5.0`,
    });
  }
  if (w.anaerobicEffect != null && w.anaerobicEffect > 0) {
    detailItems.push({
      key: 'anaerobicTe',
      label: t.anaerobicEffectLabel,
      value: `${w.anaerobicEffect.toFixed(1)} / 5.0`,
    });
  }
  if (w.recoveryTimeHours != null && w.recoveryTimeHours > 0) {
    detailItems.push({
      key: 'recovery',
      label: t.recoveryTimeLabel,
      value:
        lang === 'en'
          ? `${w.recoveryTimeHours}${t.hoursUnitShort}`
          : `${w.recoveryTimeHours} ${t.hoursUnitShort}`,
    });
  }
  if (w.avgCadence != null && w.avgCadence > 0) {
    detailItems.push({
      key: 'cadence',
      label: isRide ? t.cyclingCadenceLabel : t.cadenceLabel,
      value: `${w.avgCadence} ${isRide ? 'rpm' : 'spm'}`,
    });
  }
  if (w.avgStrideCm != null && w.avgStrideCm > 0) {
    detailItems.push({
      key: 'stride',
      label: t.strideLabel,
      value: `${w.avgStrideCm} cm`,
    });
  }
  if (w.avgGroundContactMs != null && w.avgGroundContactMs > 0) {
    detailItems.push({
      key: 'gct',
      label: t.gctLabel,
      value: `${w.avgGroundContactMs} ms`,
    });
  }
  if (w.steps != null && w.steps > 0) {
    detailItems.push({
      key: 'steps',
      label: t.workoutStepsLabel,
      value: w.steps.toLocaleString(),
    });
  }
  if (w.maxSpeedKmh != null && w.maxSpeedKmh > 0) {
    detailItems.push({
      key: 'maxSpeed',
      label: t.maxSpeedLabel,
      value: `${w.maxSpeedKmh.toFixed(1)} km/h`,
    });
  }

  const hasExpandableDetails =
    totalZoneSec > 0 || detailItems.length > 0 || Boolean(w.vo2ExcludedByElevation);

  const zoneRows = [
    { key: 'warmup', label: t.workoutZoneWarmup, sec: w.zonesSec.warmup, dot: 'bg-zinc-400 dark:bg-zinc-500' },
    { key: 'fatBurn', label: t.workoutZoneFatBurn, sec: w.zonesSec.fatBurn, dot: 'bg-sky-400' },
    { key: 'aerobic', label: t.workoutZoneAerobic, sec: w.zonesSec.aerobic, dot: 'bg-emerald-400' },
    { key: 'anaerobic', label: t.workoutZoneAnaerobic, sec: w.zonesSec.anaerobic, dot: 'bg-amber-400' },
    { key: 'extreme', label: t.workoutZoneExtreme, sec: w.zonesSec.extreme, dot: 'bg-rose-500' },
  ];

  const renderExpandButton = (extraCls: string) =>
    hasExpandableDetails ? (
      <button
        type="button"
        onClick={() => onToggleExpand(rowKey)}
        aria-expanded={isExpanded}
        aria-controls={`workout-details-${rowKey}`}
        aria-label={`${sportName} ${timeText} — ${isExpanded ? t.workoutDetailsCollapse : t.workoutDetailsExpand}`}
        className={`shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-zinc-200/80 bg-white/80 px-2 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900/70 dark:text-zinc-300 dark:hover:bg-zinc-800 ${extraCls}`}
      >
        <span>{isExpanded ? t.workoutDetailsCollapse : t.workoutDetailsExpand}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
        />
      </button>
    ) : null;

  return (
    <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-white/6 dark:bg-zinc-950/65">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center justify-between gap-2.5 sm:justify-start">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${badgeCls}`}>
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                {sportName}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                <span>{timeText}</span>
                {tzTag && (
                  <span className="shrink-0 whitespace-nowrap rounded bg-zinc-200/80 px-1 py-px text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {tzTag}
                  </span>
                )}
              </div>
            </div>
          </div>
          {renderExpandButton('inline-flex h-7 sm:hidden')}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-[42px] text-xs font-semibold tabular-nums text-zinc-900 dark:text-zinc-100 sm:pl-0">
          <span>{formatDurationSec(w.durationSec)}</span>
          {w.distanceM != null && w.distanceM > 0 && (
            <>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="text-cyan-600 dark:text-cyan-400">
                {(w.distanceM / 1000).toFixed(2)} km
              </span>
            </>
          )}
          {w.calories != null && (
            <>
              <span className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="text-amber-600 dark:text-amber-400">
                {w.calories} {t.activeKcalUnit}
              </span>
            </>
          )}
          {renderExpandButton('ml-1 hidden h-6 sm:inline-flex')}
        </div>
      </div>

      {(w.avgHr != null ||
        (!isRide && w.avgPaceSecPerKm != null && w.avgPaceSecPerKm > 0) ||
        (isRide && avgSpeedKmh != null) ||
        (w.elevationGainM != null && w.elevationGainM >= 10) ||
        w.spo2Avg != null ||
        w.vo2MaxEstimate != null) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] tabular-nums text-zinc-600 dark:text-zinc-300">
          {w.avgHr != null && (
            <span className="flex items-center gap-1">
              <Heart className="h-3 w-3 text-rose-500 dark:text-rose-400" />
              <span>
                {t.avgHrShort} <strong>{w.avgHr}</strong>
                {w.maxHr != null ? ` / ${t.maxHrShort} ${w.maxHr}` : ''} bpm
              </span>
            </span>
          )}
          {!isRide && w.avgPaceSecPerKm != null && w.avgPaceSecPerKm > 0 && (
            <span>
              {t.paceLabel} <strong>{formatPace(w.avgPaceSecPerKm)}</strong>/km
            </span>
          )}
          {isRide && avgSpeedKmh != null && (
            <span>
              {t.speedLabel} <strong>{avgSpeedKmh.toFixed(1)}</strong> km/h
            </span>
          )}
          {w.elevationGainM != null && w.elevationGainM >= 10 && (
            <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
              <Mountain className="h-3 w-3 shrink-0" />
              <strong>↗ {Math.round(w.elevationGainM)} m</strong>
            </span>
          )}
          {w.spo2Avg != null && (
            <span className="flex items-center gap-1">
              <Wind className="h-3 w-3 text-sky-500 dark:text-sky-400" />
              <span>
                {t.spo2Short}{' '}
                <strong>
                  {w.spo2Min != null && w.spo2Max != null && w.spo2Min !== w.spo2Max
                    ? `${w.spo2Min}–${w.spo2Max}%`
                    : `${w.spo2Avg}%`}
                </strong>
              </span>
            </span>
          )}
          {w.vo2MaxEstimate != null && (
            <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
              <HeartPulse className="h-3 w-3 shrink-0" />
              <span>
                VO₂ max <strong>{w.vo2MaxEstimate.toFixed(1)}</strong>
              </span>
            </span>
          )}
        </div>
      )}

      {totalZoneSec > 0 && (
        <div className="mt-2">
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            {zoneRows.map(
              (seg) =>
                seg.sec > 0 && (
                  <div
                    key={seg.key}
                    className={seg.dot}
                    style={{ width: `${(seg.sec / totalZoneSec) * 100}%` }}
                  />
                ),
            )}
          </div>
        </div>
      )}

      {isExpanded && hasExpandableDetails && (
        <div
          id={`workout-details-${rowKey}`}
          className="mt-2.5 space-y-2.5 border-t border-zinc-200/80 pt-2.5 dark:border-white/8"
        >
          {totalZoneSec > 0 && (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
              {zoneRows.map((zr) => {
                const pct = Math.round((zr.sec / totalZoneSec) * 100);
                return (
                  <div
                    key={zr.key}
                    className="min-w-0 rounded-lg bg-white/80 px-2 py-1.5 dark:bg-zinc-900/80"
                  >
                    <div className="flex items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${zr.dot}`} />
                      <span className="truncate">{zr.label}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] font-semibold tabular-nums text-zinc-800 dark:text-zinc-200">
                      {formatZoneSec(zr.sec)}{' '}
                      <span className="font-normal text-zinc-400 dark:text-zinc-500">{pct}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {detailItems.length > 0 && (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {detailItems.map((item) => (
                <div
                  key={item.key}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] dark:bg-zinc-900/80"
                >
                  <span className="truncate text-zinc-500 dark:text-zinc-400">{item.label}</span>
                  <span className="shrink-0 font-semibold tabular-nums text-zinc-800 dark:text-zinc-100">
                    {item.value}
                  </span>
                </div>
              ))}
            </div>
          )}

          {w.vo2ExcludedByElevation && (
            <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
              <Mountain className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t.vo2ExcludedHillyNote}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
});
