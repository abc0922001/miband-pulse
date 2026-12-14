import type {
  HeartRateSample,
  SleepStage,
  SpO2Sample,
  StressSample,
} from '../domain/types.js';
import type {
  StoredSleepRow,
  StoredWorkoutRow,
  UserProfileSettings,
} from '../storage/types.js';
import { isValidTzOffsetMin, shiftIsoDate } from '../time/index.js';
import type { PeriodComparisonResult } from './comparison.js';
import { calculateHrEnergy, type SleepInterval } from './energy.js';
import { type CardioFitnessResult, evaluateWorkoutVo2Detailed } from './fitness.js';
import type { HealthMonitorResult } from './healthMonitor.js';
import type { HrvStatusResult, RecoveryResult } from './recovery.js';
import { groupSleepEpisodes, type SleepAnalysisResult } from './sleep.js';
import { estimateMaxHr, type StrainResult } from './strain.js';
import type { StressAnalysisResult, StressHrvCorrelation } from './stress.js';
import type { TargetStrainGuidance, TrainingLoadSummary } from './trainingLoad.js';
import type { DailyTimezoneEntry, TravelStatusResult } from './travel.js';

export type CaloriesSource = 'heart_rate' | 'device' | 'none';

export interface WorkoutSummary extends StoredWorkoutRow {
  spo2Avg: number | null;
  spo2Min: number | null;
  spo2Max: number | null;
  vo2MaxEstimate: number | null;
  vo2ExcludedByElevation?: boolean;
}

export interface DailyOverview {
  date: string;
  recovery: RecoveryResult;
  healthMonitor: HealthMonitorResult;
  travelStatus: TravelStatusResult;
  strain: StrainResult;
  sleep: SleepAnalysisResult;
  stress: StressAnalysisResult;
  targetStrain: TargetStrainGuidance;
  trainingLoad: TrainingLoadSummary;
  cardioFitness: CardioFitnessResult;
  workouts: WorkoutSummary[];
  /** True when the user has any synced workout in the recent 60-day baseline window. */
  hasRecentWorkouts: boolean;
  /** Number of synced workouts in the rolling 7-day window ending on `date`. */
  recentWorkouts7d: number;
  /** True when any sleep session in the recent 60-day baseline window includes overnight HRV. */
  hasRecentHrv: boolean;
  hrvMs: number | null;
  hrvRange: { min: number; max: number } | null;
  restingHrBpm: number | null;
  spo2Avg: number | null;
  steps: number;
  activeCalories: number;
  caloriesSource: CaloriesSource;
  bmrCalories: number | null;
  totalCalories: number | null;
  stepGoal: number;
  sleepStages: SleepStage[];
  sleepWindow: { startTime: number; endTime: number } | null;
  heartRateSeries: Array<{ ts: number; bpm: number }>;
  hourlyStepsSeries?: Array<{ ts: number; steps: number }>;
  stressSeries: Array<{ ts: number; value: number }>;
}

export interface TrendPoint {
  date: string;
  recoveryScore: number | null;
  recoveryZone: RecoveryResult['zone'];
  strainPct: number;
  strainIndex: number;
  rawTrimp: number;
  aerobicMin: number;
  sleepScore: number | null;
  sleepDurationMin: number;
  hrvMs: number | null;
  restingHrBpm: number | null;
  spo2Avg: number | null;
  stressAvg: number | null;
  highStressMin: number;
  steps: number;
  activeCalories: number;
}

export interface TrendsResponse {
  days: number;
  hrvBaselineMean: number | null;
  hrvBaselineStd: number | null;
  hrvStatus?: HrvStatusResult | null;
  rhrBaselineMean: number | null;
  rhrBaselineStd: number | null;
  trainingLoad: TrainingLoadSummary;
  cardioFitness: CardioFitnessResult;
  avgActiveCalories: number | null;
  bmrCalories: number | null;
  avgStress: number | null;
  stressHrvCorrelation: StressHrvCorrelation | null;
  periodComparison: PeriodComparisonResult;
  workouts: WorkoutSummary[];
  points: TrendPoint[];
}

export interface DailySnapshot {
  effectiveDate: string;
  timeZone: string;
  todayInTz: string;
  nowHourInTz: number;
  profile: UserProfileSettings;
  sleepRows: StoredSleepRow[];
  sleepByDate: Map<string, StoredSleepRow[]>;
  primaryEpisodeByDate: Map<string, StoredSleepRow[]>;
  rhrMap: Map<string, number>;
  hrByDate: Map<string, HeartRateSample[]>;
  spo2Map: Map<string, number[]>;
  overnightSpo2Vals: number[];
  /** When timestamped SpO2 is available, maps each baseline date to its overnight sleep-window SpO2 values. */
  baselineOvernightSpo2ByDate?: Map<string, number[]>;
  todayStressSamples: StressSample[];
  stepsMap: Map<string, number>;
  todayHourlySteps: Array<{ ts: number; steps: number }>;
  caloriesMap: Map<string, number>;
  allRecentWorkouts: StoredWorkoutRow[];
  todayWorkouts: WorkoutSummary[];
}

export interface TrendsSnapshot {
  clampedDays: number;
  endDate: string;
  todayInTz: string;
  nowHourInTz: number;
  evalDates: string[];
  profile: UserProfileSettings;
  sleepByDate: Map<string, StoredSleepRow[]>;
  primaryEpisodeByDate: Map<string, StoredSleepRow[]>;
  rhrMap: Map<string, number>;
  hrByDate: Map<string, HeartRateSample[]>;
  spo2Map: Map<string, number[]>;
  overnightSpo2ByDate: Map<string, number[]>;
  stressByDate: Map<string, StressSample[]>;
  stepsMap: Map<string, number>;
  caloriesMap: Map<string, number>;
  allWorkouts: StoredWorkoutRow[];
  rangeWorkouts: WorkoutSummary[];
}

export { dedupeStoredWorkouts as dedupeWorkoutRows } from '../domain/dedupe.js';

export function isPartialDayForHr(
  date: string,
  todayInTz: string,
  hrSamples: HeartRateSample[],
  nowHourInTz: number,
): boolean {
  if (date !== todayInTz) return false;
  if (nowHourInTz < 20) {
    if (hrSamples.length < 2) return true;
    let minTs = hrSamples[0].timestamp;
    let maxTs = hrSamples[0].timestamp;
    for (const s of hrSamples) {
      if (s.timestamp < minTs) minTs = s.timestamp;
      if (s.timestamp > maxTs) maxTs = s.timestamp;
    }
    return maxTs - minTs < 16 * 3600;
  }
  return false;
}

export function getPrimaryOvernightEpisode(sessions: StoredSleepRow[]): StoredSleepRow[] | null {
  const episodes = groupSleepEpisodes(sessions);
  const overnight = episodes
    .map((ep) => ({ ep, totalMin: ep.reduce((sum, s) => sum + s.durationMin, 0) }))
    .filter((x) => x.totalMin >= 180)
    .sort((a, b) => b.totalMin - a.totalMin);
  return overnight[0]?.ep ?? null;
}

export function buildPrimaryOvernightMap(
  sleepByDate: Map<string, StoredSleepRow[]>,
): Map<string, StoredSleepRow[]> {
  const map = new Map<string, StoredSleepRow[]>();
  for (const [date, rows] of sleepByDate.entries()) {
    const primary = getPrimaryOvernightEpisode(rows);
    if (primary) {
      map.set(date, primary);
    }
  }
  return map;
}

export function getEpisodeWindow(episode: StoredSleepRow[]): { startTime: number; endTime: number } {
  return {
    startTime: Math.min(...episode.map((s) => s.startTime)),
    endTime: Math.max(...episode.map((s) => s.endTime)),
  };
}

export function mergeEpisodeStages(episode: StoredSleepRow[]): SleepStage[] {
  const raw = episode
    .flatMap((s) => s.stages)
    .sort((a, b) => a.startTime - b.startTime);
  if (raw.length <= 1) return raw;
  const out: SleepStage[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = out[out.length - 1];
    const curr = raw[i];
    if (curr.startTime - prev.endTime >= 60) {
      out.push({ startTime: prev.endTime, endTime: curr.startTime, stage: 5 });
    }
    out.push(curr);
  }
  return out;
}

export function extractHrvFromPrimaryEpisode(primaryEp: StoredSleepRow[] | null | undefined): {
  avg: number | null;
  range: { min: number; max: number } | null;
} {
  if (!primaryEp) return { avg: null, range: null };
  const withHrv = primaryEp.filter(
    (s) => s.avgHrvMs != null && Number.isFinite(s.avgHrvMs) && s.avgHrvMs >= 5 && s.avgHrvMs <= 300,
  );
  if (withHrv.length === 0) return { avg: null, range: null };

  const weightSum = withHrv.reduce((sum, s) => sum + Math.max(1, s.durationMin), 0);
  const weightedAvg =
    Math.round(
      (withHrv.reduce((sum, s) => sum + (s.avgHrvMs as number) * Math.max(1, s.durationMin), 0) /
        weightSum) *
        10,
    ) / 10;

  const mins = withHrv
    .map((s) => s.minHrvMs)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const maxs = withHrv
    .map((s) => s.maxHrvMs)
    .filter((v): v is number => v != null && Number.isFinite(v));

  return {
    avg: weightedAvg,
    range:
      mins.length > 0 && maxs.length > 0
        ? { min: Math.min(...mins), max: Math.max(...maxs) }
        : null,
  };
}

export function getOvernightEpisodeAvgHr(sessions: StoredSleepRow[]): number | null {
  const episodes = groupSleepEpisodes(sessions)
    .map((ep) => ({ ep, totalMin: ep.reduce((sum, s) => sum + s.durationMin, 0) }))
    .filter((x) => x.totalMin >= 180)
    .sort((a, b) => b.totalMin - a.totalMin);
  for (const { ep } of episodes) {
    const withHr = ep.filter((s) => s.avgHr != null && s.avgHr >= 25 && s.avgHr <= 220);
    if (withHr.length > 0) {
      const weightSum = withHr.reduce((sum, s) => sum + Math.max(1, s.durationMin), 0);
      const weightedHr = withHr.reduce(
        (sum, s) => sum + (s.avgHr as number) * Math.max(1, s.durationMin),
        0,
      );
      return Math.round(weightedHr / weightSum);
    }
  }
  return null;
}

export function groupSleepRowsByDate(sleepRows: StoredSleepRow[]): Map<string, StoredSleepRow[]> {
  // Deduplicate and merge split-night episodes across ALL rows first so split nights
  // crossing midnight (or cross-midnight duplicate streams) stay unified under their wake date.
  const episodes = groupSleepEpisodes(sleepRows);
  const byDate = new Map<string, StoredSleepRow[]>();
  for (const ep of episodes) {
    if (ep.length === 0) continue;
    const wakeDate = ep[ep.length - 1].date;
    const arr = byDate.get(wakeDate);
    if (arr) arr.push(...ep);
    else byDate.set(wakeDate, [...ep]);
  }
  return byDate;
}

export function extractSleepIntervalsForDate(
  date: string,
  sleepByDate: Map<string, StoredSleepRow[]>,
): SleepInterval[] {
  const nextDate = shiftIsoDate(date, 1);
  const rows = [...(sleepByDate.get(date) ?? []), ...(sleepByDate.get(nextDate) ?? [])];
  const intervals: SleepInterval[] = [];
  for (const s of rows) {
    if (s.stages.length > 0) {
      for (const st of s.stages) {
        if (st.stage !== 5 && st.endTime > st.startTime) {
          intervals.push({ startTime: st.startTime, endTime: st.endTime });
        }
      }
    } else if (s.endTime > s.startTime) {
      intervals.push({ startTime: s.startTime, endTime: s.endTime });
    }
  }
  return intervals;
}

export function sliceSpO2ByTimestampRange(
  sortedSamples: SpO2Sample[],
  startTs: number,
  endTs: number,
): number[] {
  if (sortedSamples.length === 0 || endTs < startTs) return [];
  let lo = 0;
  let hi = sortedSamples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedSamples[mid].timestamp < startTs) lo = mid + 1;
    else hi = mid;
  }
  const out: number[] = [];
  for (let i = lo; i < sortedSamples.length && sortedSamples[i].timestamp <= endTs; i++) {
    out.push(sortedSamples[i].value);
  }
  return out;
}

export function meanValidRhr(vals: number[]): number | null {
  const valid = vals.filter((v) => Number.isFinite(v) && v >= 30 && v <= 130);
  if (valid.length === 0) return null;
  return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
}

export function findMissingRhrDateSpans(
  baselineDates: string[],
  hrFetchStart: string,
  rhrMap: Map<string, number>,
  sleepByDate: Map<string, StoredSleepRow[]>,
): Array<[string, string]> {
  const missing: string[] = [];
  for (const d of baselineDates) {
    if (d >= hrFetchStart) continue;
    if (rhrMap.has(d)) continue;
    if (getOvernightEpisodeAvgHr(sleepByDate.get(d) ?? []) != null) continue;
    missing.push(d);
  }
  if (missing.length === 0) return [];
  const spans: Array<[string, string]> = [];
  let spanStart = missing[0];
  let spanEnd = missing[0];
  for (let i = 1; i < missing.length; i++) {
    if (shiftIsoDate(spanEnd, 1) === missing[i]) {
      spanEnd = missing[i];
    } else {
      spans.push([spanStart, spanEnd]);
      spanStart = missing[i];
      spanEnd = missing[i];
    }
  }
  spans.push([spanStart, spanEnd]);
  return spans;
}

export function averageSpo2(vals: number[]): number | null {
  if (vals.length === 0) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
}

/**
 * Outlier-resistant overnight SpO2 summary for Recovery penalty:
 * requires >= 3 overnight samples and uses the median so a single loose-strap reading
 * or daytime wrist motion artifact can never deduct -15 Recovery points.
 */
export function medianRecoverySpo2(overnightVals: number[]): number | null {
  if (overnightVals.length < 3) return null;
  const sorted = [...overnightVals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(med * 10) / 10;
}

function isValidPhysiologicalRhr(bpm: number | null | undefined): bpm is number {
  return bpm != null && Number.isFinite(bpm) && bpm >= 30 && bpm <= 130;
}

export function resolveRestingHr(
  date: string,
  explicitRhrMap: Map<string, number>,
  sessions: StoredSleepRow[],
  hrSamples: HeartRateSample[],
): number | null {
  const explicit = explicitRhrMap.get(date);
  if (isValidPhysiologicalRhr(explicit)) return explicit;
  // Pick the longest overnight sleep episode (>= 3h total, including split nights) with valid average HR.
  const overnightHr = getOvernightEpisodeAvgHr(sessions);
  if (isValidPhysiologicalRhr(overnightHr)) {
    return overnightHr;
  }
  // Require >= 6 hours of elapsed HR coverage (independent of 1m/10m/30m sampling rate or
  // 1-second workout bursts) and bucket per minute before taking 10th-percentile RHR.
  if (hrSamples.length >= 12) {
    let minTs = hrSamples[0].timestamp;
    let maxTs = hrSamples[0].timestamp;
    const perMinute = new Map<number, { sum: number; count: number }>();
    for (const s of hrSamples) {
      if (s.timestamp < minTs) minTs = s.timestamp;
      if (s.timestamp > maxTs) maxTs = s.timestamp;
      const minBucket = Math.floor(s.timestamp / 60);
      const cur = perMinute.get(minBucket);
      if (cur) {
        cur.sum += s.bpm;
        cur.count += 1;
      } else {
        perMinute.set(minBucket, { sum: s.bpm, count: 1 });
      }
    }
    if (maxTs - minTs >= 6 * 3600 && perMinute.size >= 12) {
      const sortedBpms = [...perMinute.values()]
        .map((m) => Math.round(m.sum / m.count))
        .sort((a, b) => a - b);
      const p10 = sortedBpms[Math.floor(sortedBpms.length * 0.1)];
      return isValidPhysiologicalRhr(p10) ? p10 : null;
    }
  }
  return null;
}

export function downsampleHr(
  samples: HeartRateSample[],
  maxPoints = 180,
): Array<{ ts: number; bpm: number }> {
  if (samples.length <= maxPoints) {
    return samples.map((s) => ({ ts: s.timestamp, bpm: s.bpm }));
  }
  const bucketSize = Math.ceil(samples.length / maxPoints);
  const out: Array<{ ts: number; bpm: number }> = [];
  for (let i = 0; i < samples.length; i += bucketSize) {
    const slice = samples.slice(i, i + bucketSize);
    const avgBpm = Math.round(slice.reduce((a, s) => a + s.bpm, 0) / slice.length);
    out.push({ ts: slice[Math.floor(slice.length / 2)].timestamp, bpm: avgBpm });
  }
  return out;
}

const STEP_BASED_WORKOUT_RE = /(run|walk|hike|jog|treadmill|elliptical|stair|climb)/i;

function extractNonStepWorkoutIntervals(workouts: StoredWorkoutRow[]): SleepInterval[] {
  const out: SleepInterval[] = [];
  for (const w of workouts) {
    if (w.endTime <= w.startTime) continue;
    if (!STEP_BASED_WORKOUT_RE.test(`${w.category} ${w.sportKey}`)) {
      out.push({ startTime: w.startTime, endTime: w.endTime });
    }
  }
  return out;
}

function unmonitoredWorkoutCalories(hr: HeartRateSample[], workouts: StoredWorkoutRow[]): number {
  let extra = 0;
  for (const w of workouts) {
    if (w.calories == null || !Number.isFinite(w.calories) || w.calories <= 0) continue;
    if (w.endTime <= w.startTime) continue;
    const hasHrInside = hr.some((s) => s.timestamp >= w.startTime && s.timestamp <= w.endTime);
    if (!hasHrInside) {
      extra += w.calories;
    }
  }
  return extra;
}

/**
 * Active calories: when body weight is set and wearable HR coverage is substantial (>= 2h),
 * trust the calibrated Flex-HR + Keytel Eq2 + non-exercise step NEAT model directly (while
 * still crediting any logged workout that had zero HR samples during its window) so inflated
 * device sedentary estimates never override calibrated HR physiology. Fall back to device
 * calories when weight is unset or HR coverage is sparse (< 2h).
 */
export function resolveActiveCalories(
  hr: HeartRateSample[],
  profile: UserProfileSettings,
  restingHr: number | null,
  deviceKcal: number,
  calibratedVo2Max?: number | null,
  sleepIntervals?: SleepInterval[],
  dailySteps?: number | null,
  dayWorkouts?: StoredWorkoutRow[],
): { kcal: number; source: CaloriesSource } {
  const nonStepIntervals = dayWorkouts ? extractNonStepWorkoutIntervals(dayWorkouts) : undefined;
  const est = calculateHrEnergy(
    hr,
    profile,
    restingHr,
    calibratedVo2Max,
    sleepIntervals,
    dailySteps,
    nonStepIntervals,
  );
  const extraUnmonitored = dayWorkouts ? unmonitoredWorkoutCalories(hr, dayWorkouts) : 0;
  if (est && est.coverageMinutes >= 120) {
    return { kcal: Math.round(est.activeKcal + extraUnmonitored), source: 'heart_rate' };
  }
  const combinedHrKcal = est ? Math.round(est.activeKcal + extraUnmonitored) : 0;
  if (est && est.coverageMinutes >= 30 && combinedHrKcal >= deviceKcal) {
    return { kcal: combinedHrKcal, source: 'heart_rate' };
  }
  if (deviceKcal > 0) return { kcal: Math.round(deviceKcal), source: 'device' };
  if (est && est.coverageMinutes >= 30) {
    return { kcal: combinedHrKcal, source: 'heart_rate' };
  }
  return { kcal: 0, source: 'none' };
}

export function summarizeWorkoutSpO2(w: StoredWorkoutRow, windowVals: number[]): WorkoutSummary {
  if (windowVals.length === 0) {
    return { ...w, spo2Avg: null, spo2Min: null, spo2Max: null, vo2MaxEstimate: null };
  }
  const spo2Avg = Math.round((windowVals.reduce((a, b) => a + b, 0) / windowVals.length) * 10) / 10;
  const spo2Min = Math.min(...windowVals);
  const spo2Max = Math.max(...windowVals);
  return { ...w, spo2Avg, spo2Min, spo2Max, vo2MaxEstimate: null };
}

export function attachWorkoutVo2Estimates(
  workouts: WorkoutSummary[],
  profile: UserProfileSettings,
  resolveRhrForDate: (date: string) => number | null,
): WorkoutSummary[] {
  const actualAge = Math.min(100, Math.max(12, Math.round(Number.isFinite(profile.age) ? profile.age : 30)));
  const maxHrUsed = estimateMaxHr(actualAge, profile.customMaxHr);
  return workouts.map((w) => {
    const rhr = resolveRhrForDate(w.date);
    if (rhr == null) return { ...w, vo2MaxEstimate: null, vo2ExcludedByElevation: false };
    const evalResult = evaluateWorkoutVo2Detailed(w, {
      actualAge,
      sex: profile.sex,
      maxHrUsed,
      restingHrUsed: rhr,
      weightKg: profile.weightKg,
    });
    return {
      ...w,
      vo2MaxEstimate: evalResult.estimate ? evalResult.estimate.vo2Max : null,
      vo2ExcludedByElevation: evalResult.excludedByElevation,
    };
  });
}

export function extractEpisodeTzOffsetMin(episode: StoredSleepRow[]): number | null {
  if (episode.length === 0) return null;
  const ordered = [...episode].sort((a, b) => a.endTime - b.endTime);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const tz = ordered[i].tzOffsetMin;
    if (isValidTzOffsetMin(tz)) {
      return tz;
    }
  }
  return null;
}

export function collectDailyTzOffsets(
  dates: string[],
  sleepByDate: Map<string, StoredSleepRow[]>,
  primaryEpisodeByDate: Map<string, StoredSleepRow[]>,
  workouts: StoredWorkoutRow[],
): DailyTimezoneEntry[] {
  const workoutTzByDate = new Map<string, { startTime: number; tzOffsetMin: number }>();
  for (const w of workouts) {
    if (isValidTzOffsetMin(w.tzOffsetMin)) {
      const prev = workoutTzByDate.get(w.date);
      if (!prev || w.startTime >= prev.startTime) {
        workoutTzByDate.set(w.date, { startTime: w.startTime, tzOffsetMin: w.tzOffsetMin });
      }
    }
  }

  const out: DailyTimezoneEntry[] = [];
  for (const d of dates) {
    const sessions = sleepByDate.get(d) ?? [];
    const primaryEp = primaryEpisodeByDate.get(d) ?? null;
    const tz =
      (primaryEp ? extractEpisodeTzOffsetMin(primaryEp) : null) ??
      extractEpisodeTzOffsetMin(sessions) ??
      workoutTzByDate.get(d)?.tzOffsetMin ??
      null;
    if (tz != null) {
      out.push({ date: d, tzOffsetMin: tz });
    }
  }
  return out;
}

export function extractOvernightBreathRate(
  primaryEp: StoredSleepRow[] | null | undefined,
): number | null {
  if (!primaryEp) return null;
  const withRate = primaryEp.filter(
    (s) => s.breathRate != null && Number.isFinite(s.breathRate) && s.breathRate >= 6 && s.breathRate <= 40,
  );
  if (withRate.length === 0) return null;
  const wSum = withRate.reduce((acc, s) => acc + Math.max(1, s.durationMin), 0);
  return Math.round(
    (withRate.reduce((acc, s) => acc + (s.breathRate as number) * Math.max(1, s.durationMin), 0) / wSum) * 10,
  ) / 10;
}
