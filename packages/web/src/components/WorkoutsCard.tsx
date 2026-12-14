import { ChevronLeft, ChevronRight, Timer } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { copy, type Lang } from '../lib/i18n';
import type { WorkoutSummary } from '../lib/types';
import { Card } from './ui';
import { WorkoutRow } from './workouts/WorkoutRow';
import {
  classifySportGroup,
  formatDurationSec,
  type SportFilterKey,
} from './workouts/workoutMeta';

const PAGE_SIZE = 5;

interface WorkoutsCardProps {
  lang: Lang;
  workouts: WorkoutSummary[];
  days?: number;
  compact?: boolean;
  loading?: boolean;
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

  const toggleExpanded = useCallback((key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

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
    <Card className="lg:col-span-2">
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
              return (
                <WorkoutRow
                  key={rowKey}
                  workout={w}
                  rowKey={rowKey}
                  lang={lang}
                  compact={compact}
                  isExpanded={Boolean(expandedKeys[rowKey])}
                  onToggleExpand={toggleExpanded}
                />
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
    </Card>
  );
});
