import {
  Bike,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Flame,
  Footprints,
  Heart,
  HeartPulse,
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

function formatPace(secPerKm: number): string {
  const total = Math.max(0, Math.round(secPerKm));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}'${String(sec).padStart(2, '0')}"`;
}

function formatWorkoutTime(startTime: number, compact?: boolean): string {
  const d = new Date(startTime * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (compact) return `${hh}:${mm}`;
  const mon = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${mon}/${day} ${hh}:${mm}`;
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

  useEffect(() => {
    setPage(1);
  }, [days, workouts]);

  const { totalSec, totalDistKm, totalKcal } = useMemo(() => {
    let sec = 0;
    let dist = 0;
    let kcal = 0;
    for (const w of workouts) {
      sec += w.durationSec;
      dist += w.distanceM ?? 0;
      kcal += w.calories ?? 0;
    }
    return { totalSec: sec, totalDistKm: dist / 1000, totalKcal: kcal };
  }, [workouts]);

  const totalPages = Math.max(1, Math.ceil(workouts.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const visibleWorkouts = compact ? workouts : workouts.slice(startIdx, startIdx + PAGE_SIZE);

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <Timer className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{compact ? t.todayWorkoutsTitle : t.workoutsTitle}</span>
        </h3>
        {!compact && days != null && (
          <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
            {days}D · {workouts.length}{' '}
            {lang === 'en' && workouts.length === 1 ? 'workout' : t.workoutCountUnit}
          </span>
        )}
      </div>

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
            const { Icon, badgeCls } = sportVisual(w.sportKey, w.category);
            const sportName = localizeSportName(w.sportKey, w.category, lang);
            const isRide = /(rid|cycl|spin)/i.test(`${w.sportKey} ${w.category}`);
            const avgSpeedKmh =
              w.distanceM && w.durationSec > 0 ? (w.distanceM / 1000) / (w.durationSec / 3600) : null;
            const totalZoneSec =
              w.zonesSec.warmup +
              w.zonesSec.fatBurn +
              w.zonesSec.aerobic +
              w.zonesSec.anaerobic +
              w.zonesSec.extreme;

            return (
              <div
                key={`${w.startTime}-${w.sportKey}`}
                className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-white/6 dark:bg-zinc-950/65"
              >
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${badgeCls}`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {sportName}
                      </div>
                      <div className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                        {formatWorkoutTime(w.startTime, compact)}
                      </div>
                    </div>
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
                  </div>
                </div>

                {/* Vitals strip: Avg/Max HR, Pace/Speed, SpO2, VO2 max */}
                {(w.avgHr != null ||
                  (!isRide && w.avgPaceSecPerKm != null && w.avgPaceSecPerKm > 0) ||
                  (isRide && avgSpeedKmh != null) ||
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
              </div>
            );
          })}
          </div>
          {!compact && totalPages > 1 && (
            <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-zinc-200/80 pt-3 dark:border-white/8">
              <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {startIdx + 1}–{Math.min(startIdx + PAGE_SIZE, workouts.length)} / {workouts.length}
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
