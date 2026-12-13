import {
  Bike,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Flame,
  Footprints,
  Heart,
  HeartPulse,
  Mountain,
  Timer,
  Wind,
} from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import { copy, Lang } from '../lib/i18n';
import { WorkoutSummary } from '../lib/types';

const PAGE_SIZE = 5;

interface WorkoutsCardProps {
  lang: Lang;
  workouts: WorkoutSummary[];
  days?: number;
  compact?: boolean;
  loading?: boolean;
}

const SPORT_NAME_KEY_MAP: Record<string, keyof (typeof copy)['en']> = {
  outdoor_running: 'sportOutdoorRunning',
  running: 'sportOutdoorRunning',
  indoor_running: 'sportIndoorRunning',
  treadmill: 'sportIndoorRunning',
  outdoor_walking: 'sportOutdoorWalking',
  walking: 'sportOutdoorWalking',
  indoor_walking: 'sportIndoorWalking',
  outdoor_riding: 'sportOutdoorRiding',
  cycling: 'sportOutdoorRiding',
  riding: 'sportOutdoorRiding',
  indoor_riding: 'sportIndoorRiding',
  spinning: 'sportIndoorRiding',
  pool_swimming: 'sportPoolSwimming',
  swimming: 'sportPoolSwimming',
  free_training: 'sportFreeTraining',
  strength_training: 'sportFreeTraining',
  hiking: 'sportHiking',
  mountaineering: 'sportHiking',
  badminton: 'sportBadminton',
  yoga: 'sportYoga',
  elliptical: 'sportElliptical',
  rowing: 'sportRowing',
};

function localizeSportName(sportKey: string, category: string, lang: Lang): string {
  const t = copy[lang];
  const keyProp = SPORT_NAME_KEY_MAP[sportKey.toLowerCase()];
  if (keyProp) return t[keyProp];
  const catProp = SPORT_NAME_KEY_MAP[category.toLowerCase()];
  if (catProp) return t[catProp];
  return sportKey
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function sportVisual(sportKey: string, category: string) {
  const s = `${sportKey} ${category}`.toLowerCase();
  if (s.includes('riding') || s.includes('cycl')) {
    return { Icon: Bike, badgeCls: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400' };
  }
  if (s.includes('run')) {
    return { Icon: Flame, badgeCls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' };
  }
  if (s.includes('walk') || s.includes('hik')) {
    return { Icon: Footprints, badgeCls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' };
  }
  return { Icon: Dumbbell, badgeCls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400' };
}

function formatDurationSec(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const totalMin = Math.round(safe / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${totalMin}m`;
}

function formatZoneSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0m';
  if (sec < 60) return '<1m';
  return `${Math.round(sec / 60)}m`;
}

function formatPace(secPerKm: number): string {
  const total = Math.max(0, Math.round(secPerKm));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}'${String(sec).padStart(2, '0')}"`;
}

function formatUtcOffsetShort(offsetMin: number): string {
  const rounded = Math.round(offsetMin);
  if (rounded === 0) return 'UTC+0';
  const sign = rounded > 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

function formatWorkoutTime(
  startTime: number,
  compact?: boolean,
  tzOffsetMin?: number | null,
): { timeText: string; tzTag: string | null } {
  if (
    typeof tzOffsetMin === 'number' &&
    Number.isFinite(tzOffsetMin) &&
    tzOffsetMin >= -720 &&
    tzOffsetMin <= 840
  ) {
    const shifted = new Date((startTime + tzOffsetMin * 60) * 1000);
    const hh = String(shifted.getUTCHours()).padStart(2, '0');
    const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
    const mon = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const day = String(shifted.getUTCDate()).padStart(2, '0');
    const localOffsetMin = -new Date(startTime * 1000).getTimezoneOffset();
    const tzTag =
      Math.round(tzOffsetMin) !== localOffsetMin ? formatUtcOffsetShort(tzOffsetMin) : null;
    return {
      timeText: compact ? `${hh}:${mm}` : `${mon}/${day} ${hh}:${mm}`,
      tzTag,
    };
  }
  const d = new Date(startTime * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (compact) return { timeText: `${hh}:${mm}`, tzTag: null };
  const mon = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return { timeText: `${mon}/${day} ${hh}:${mm}`, tzTag: null };
}

type SportFilterKey = 'all' | 'run' | 'ride' | 'walk' | 'other';

function classifySportGroup(sportKey: string, category: string): Exclude<SportFilterKey, 'all'> {
  const s = `${sportKey} ${category}`.toLowerCase();
  if (s.includes('run')) return 'run';
  if (s.includes('rid') || s.includes('cycl') || s.includes('spin')) return 'ride';
  if (s.includes('walk') || s.includes('hik') || s.includes('mount')) return 'walk';
  return 'other';
}

export const WorkoutsCard = memo(function WorkoutsCard({
  lang,
  workouts,
  days,
  compact = false,
  loading = false,
}: WorkoutsCardProps) {
  const t = copy[lang];
  const [page, setPage] = useState(1);
  const [sportFilter, setSportFilter] = useState<SportFilterKey>('all');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const workoutListSignature = useMemo(
    () => workouts.map((w) => `${w.startTime}-${w.sportKey}`).join('|'),
    [workouts],
  );

  useEffect(() => {
    setPage(1);
    setSportFilter('all');
    setExpandedKeys({});
  }, [days, workoutListSignature]);

  const sportCounts = useMemo(() => {
    const counts: Record<Exclude<SportFilterKey, 'all'>, number> = {
      run: 0,
      ride: 0,
      walk: 0,
      other: 0,
    };
    for (const w of workouts) {
      counts[classifySportGroup(w.sportKey, w.category)] += 1;
    }
    return counts;
  }, [workouts]);

  const activeFilterOptions = useMemo(() => {
    if (compact) return [];
    const present = (['run', 'ride', 'walk', 'other'] as const).filter(
      (k) => sportCounts[k] > 0,
    );
    if (present.length < 2) return [];
    const labels: Record<SportFilterKey, string> = {
      all: t.workoutFilterAll,
      run: t.workoutFilterRun,
      ride: t.workoutFilterRide,
      walk: t.workoutFilterWalk,
      other: t.workoutFilterOther,
    };
    return [
      { key: 'all' as const, label: labels.all, count: workouts.length },
      ...present.map((k) => ({ key: k, label: labels[k], count: sportCounts[k] })),
    ];
  }, [compact, sportCounts, t, workouts.length]);

  const filteredWorkouts = useMemo(() => {
    if (compact || sportFilter === 'all') return workouts;
    return workouts.filter((w) => classifySportGroup(w.sportKey, w.category) === sportFilter);
  }, [compact, sportFilter, workouts]);

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const { totalSec, totalDistKm, totalKcal } = useMemo(() => {
    let sec = 0;
    let dist = 0;
    let kcal = 0;
    for (const w of filteredWorkouts) {
      sec += w.durationSec;
      dist += w.distanceM ?? 0;
      kcal += w.calories ?? 0;
    }
    return { totalSec: sec, totalDistKm: dist / 1000, totalKcal: kcal };
  }, [filteredWorkouts]);

  const totalPages = Math.max(1, Math.ceil(filteredWorkouts.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const visibleWorkouts = compact
    ? filteredWorkouts
    : filteredWorkouts.slice(startIdx, startIdx + PAGE_SIZE);

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <Timer className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{compact ? t.todayWorkoutsTitle : t.workoutsTitle}</span>
        </h3>
        {!compact && days != null && (
          <span className="shrink-0 whitespace-nowrap rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
            {days}D · {filteredWorkouts.length}{' '}
            {lang === 'en' && filteredWorkouts.length === 1 ? 'workout' : t.workoutCountUnit}
          </span>
        )}
      </div>

      {activeFilterOptions.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {activeFilterOptions.map((opt) => {
            const active = sportFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setSportFilter(opt.key);
                  setPage(1);
                }}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-300'
                    : 'border-zinc-200/90 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900/70 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <span>{opt.label}</span>
                <span className="text-[10px] tabular-nums opacity-70">{opt.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {!compact && workouts.length > 0 && (
        <div className="mt-3.5 grid grid-cols-3 gap-2 sm:gap-3">
          <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
            <div className="truncate text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              {t.totalDurationLabel}
            </div>
            <div className="mt-1.5 whitespace-nowrap text-base font-bold leading-none tabular-nums text-zinc-900 dark:text-zinc-100 sm:text-xl">
              {formatDurationSec(totalSec)}
            </div>
          </div>
          <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
            <div className="truncate text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              {t.totalDistanceLabel}
            </div>
            <div className="mt-1.5 flex items-baseline gap-1 whitespace-nowrap tabular-nums">
              <span className="text-base font-bold leading-none text-cyan-600 dark:text-cyan-400 sm:text-xl">
                {totalDistKm.toFixed(1)}
              </span>
              <span className="text-[10px] font-medium text-zinc-500">km</span>
            </div>
          </div>
          <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
            <div className="truncate text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              {t.totalCaloriesLabel}
            </div>
            <div className="mt-1.5 flex items-baseline gap-1 whitespace-nowrap tabular-nums">
              <span className="text-base font-bold leading-none text-amber-600 dark:text-amber-400 sm:text-xl">
                {Math.round(totalKcal).toLocaleString()}
              </span>
              <span className="text-[10px] font-medium text-zinc-500">kcal</span>
            </div>
          </div>
        </div>
      )}

      {loading && workouts.length === 0 ? (
        <div className="mt-3.5 space-y-2.5">
          {[0, 1].map((idx) => (
            <div
              key={idx}
              className="h-20 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800/50"
            />
          ))}
        </div>
      ) : workouts.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          {t.workoutsEmpty}
        </p>
      ) : (
        <>
          <div className="mt-3.5 space-y-2.5">
            {visibleWorkouts.map((w) => {
              const rowKey = `${w.startTime}-${w.sportKey}`;
              const isExpanded = Boolean(expandedKeys[rowKey]);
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
              const totalZoneSec =
                w.zonesSec.warmup +
                w.zonesSec.fatBurn +
                w.zonesSec.aerobic +
                w.zonesSec.anaerobic +
                w.zonesSec.extreme;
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
                {
                  key: 'warmup',
                  label: t.workoutZoneWarmup,
                  sec: w.zonesSec.warmup,
                  dot: 'bg-zinc-400 dark:bg-zinc-500',
                },
                {
                  key: 'fatBurn',
                  label: t.workoutZoneFatBurn,
                  sec: w.zonesSec.fatBurn,
                  dot: 'bg-sky-400',
                },
                {
                  key: 'aerobic',
                  label: t.workoutZoneAerobic,
                  sec: w.zonesSec.aerobic,
                  dot: 'bg-emerald-400',
                },
                {
                  key: 'anaerobic',
                  label: t.workoutZoneAnaerobic,
                  sec: w.zonesSec.anaerobic,
                  dot: 'bg-amber-400',
                },
                {
                  key: 'extreme',
                  label: t.workoutZoneExtreme,
                  sec: w.zonesSec.extreme,
                  dot: 'bg-rose-500',
                },
              ];

              return (
                <div
                  key={rowKey}
                  className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-white/6 dark:bg-zinc-950/65"
                >
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-center justify-between gap-2.5 sm:justify-start">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${badgeCls}`}
                        >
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
                      {hasExpandableDetails && (
                        <button
                          type="button"
                          onClick={() => toggleExpanded(rowKey)}
                          aria-expanded={isExpanded}
                          aria-controls={`workout-details-${rowKey}`}
                          aria-label={`${sportName} ${timeText} — ${isExpanded ? t.workoutDetailsCollapse : t.workoutDetailsExpand}`}
                          className="inline-flex h-7 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-zinc-200/80 bg-white/80 px-2 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900/70 dark:text-zinc-300 dark:hover:bg-zinc-800 sm:hidden"
                        >
                          <span>
                            {isExpanded ? t.workoutDetailsCollapse : t.workoutDetailsExpand}
                          </span>
                          <ChevronDown
                            className={`h-3.5 w-3.5 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                          />
                        </button>
                      )}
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
                      {hasExpandableDetails && (
                        <button
                          type="button"
                          onClick={() => toggleExpanded(rowKey)}
                          aria-expanded={isExpanded}
                          aria-controls={`workout-details-${rowKey}`}
                          aria-label={`${sportName} ${timeText} — ${isExpanded ? t.workoutDetailsCollapse : t.workoutDetailsExpand}`}
                          className="ml-1 hidden h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-zinc-200/80 bg-white/80 px-2 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900/70 dark:text-zinc-300 dark:hover:bg-zinc-800 sm:inline-flex"
                        >
                          <span>
                            {isExpanded ? t.workoutDetailsCollapse : t.workoutDetailsExpand}
                          </span>
                          <ChevronDown
                            className={`h-3.5 w-3.5 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                          />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Vitals strip: Avg/Max HR, Pace/Speed, Elevation Gain, SpO2, VO2 max */}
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

                  {/* 5-color HR zone bar */}
                  {totalZoneSec > 0 && (
                    <div className="mt-2">
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                        {[
                          { sec: w.zonesSec.warmup, cls: 'bg-zinc-400 dark:bg-zinc-500' },
                          { sec: w.zonesSec.fatBurn, cls: 'bg-sky-400' },
                          { sec: w.zonesSec.aerobic, cls: 'bg-emerald-400' },
                          { sec: w.zonesSec.anaerobic, cls: 'bg-amber-400' },
                          { sec: w.zonesSec.extreme, cls: 'bg-rose-500' },
                        ].map(
                          (seg, i) =>
                            seg.sec > 0 && (
                              <div
                                key={i}
                                className={seg.cls}
                                style={{ width: `${(seg.sec / totalZoneSec) * 100}%` }}
                              />
                            ),
                        )}
                      </div>
                    </div>
                  )}

                  {/* Expandable advanced details: 5-zone breakdown, elevation, training effect, running dynamics */}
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
                                  <span className="font-normal text-zinc-400 dark:text-zinc-500">
                                    {pct}%
                                  </span>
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
                              <span className="truncate text-zinc-500 dark:text-zinc-400">
                                {item.label}
                              </span>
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
            })}
          </div>
          {!compact && totalPages > 1 && (
            <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-zinc-200/80 pt-3 dark:border-white/8">
              <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {startIdx + 1}–{Math.min(startIdx + PAGE_SIZE, filteredWorkouts.length)} /{' '}
                {filteredWorkouts.length}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="flex h-8 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 text-[11px] font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 disabled:opacity-35 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:shadow-none dark:hover:bg-zinc-800"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>{t.prevPage}</span>
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="flex h-8 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 text-[11px] font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 disabled:opacity-35 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:shadow-none dark:hover:bg-zinc-800"
                >
                  <span>{t.nextPage}</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
});
