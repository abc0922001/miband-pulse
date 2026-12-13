import { dedupeStoredWorkouts, formatDateInTz } from '../miclient/parsers.js';
import { HeartRateSample, SleepStage, SpO2Sample, StressSample } from '../miclient/types.js';
import {
  AsyncPulseDataReader,
  DEFAULT_USER_ID,
  PulseDataReader,
  StoredSleepRow,
  StoredWorkoutRow,
  UserProfileSettings,
} from '../storage/types.js';
import { calculateBmrKcal, calculateHrEnergy, SleepInterval } from './energy.js';
import {
  calculateCardioFitness,
  CardioFitnessResult,
  evaluateWorkoutVo2Detailed,
} from './fitness.js';
import { calculateHealthMonitor, HealthMonitorResult } from './healthMonitor.js';
import {
  calculateHrvStatus,
  calculateRecovery,
  HrvStatusResult,
  RecoveryResult,
} from './recovery.js';
import {
  calculateOvernightHrDip,
  calculateSleepAnalysis,
  calculateSleepRegularity,
  evaluateBreathStatus,
  groupSleepEpisodes,
  SleepAnalysisResult,
} from './sleep.js';
import { calculateDailyStrain, estimateMaxHr, StrainResult } from './strain.js';
import {
  calculateDailyStress,
  calculateStressHrvCorrelation,
  downsampleStress,
  StressAnalysisResult,
  StressHrvCorrelation,
} from './stress.js';
import {
  calculateTargetStrain,
  calculateTrainingLoad,
  DailyLoadEntry,
  TargetStrainGuidance,
  TRAINING_LOAD_EWMA_DAYS,
  TrainingLoadSummary,
} from './trainingLoad.js';
import {
  calculateTravelStatus,
  DailyTimezoneEntry,
  TravelStatusResult,
} from './travel.js';
import {
  computePeriodComparison,
  PeriodComparisonResult,
} from './comparison.js';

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

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function buildDateList(endDate: string, count: number): string[] {
  const dates: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    dates.push(shiftIsoDate(endDate, -i));
  }
  return dates;
}

function extractHrvForDay(sessions: StoredSleepRow[]): {
  avg: number | null;
  range: { min: number; max: number } | null;
} {
  // Mirror getOvernightEpisodeAvgHr: restrict HRV to the primary >= 3h overnight episode
  // and duration-weight across split-night segments (excluding daytime naps).
  const primaryEp = getPrimaryOvernightEpisode(sessions);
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

const hourFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getLocalHourInTz(epochSec: number, timeZone: string): number {
  let fmt = hourFormatterCache.get(timeZone);
  if (!fmt) {
    if (hourFormatterCache.size >= 64) hourFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hourCycle: 'h23',
    });
    hourFormatterCache.set(timeZone, fmt);
  }
  const parsed = Number(fmt.format(new Date(epochSec * 1000)));
  return Number.isFinite(parsed) ? parsed : 12;
}

function isPartialDayForHr(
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

function getPrimaryOvernightEpisode(sessions: StoredSleepRow[]): StoredSleepRow[] | null {
  const episodes = groupSleepEpisodes(sessions);
  const overnight = episodes
    .map((ep) => ({ ep, totalMin: ep.reduce((sum, s) => sum + s.durationMin, 0) }))
    .filter((x) => x.totalMin >= 180)
    .sort((a, b) => b.totalMin - a.totalMin);
  return overnight[0]?.ep ?? null;
}

function getEpisodeWindow(episode: StoredSleepRow[]): { startTime: number; endTime: number } {
  return {
    startTime: Math.min(...episode.map((s) => s.startTime)),
    endTime: Math.max(...episode.map((s) => s.endTime)),
  };
}

function mergeEpisodeStages(episode: StoredSleepRow[]): SleepStage[] {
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

function getOvernightEpisodeAvgHr(sessions: StoredSleepRow[]): number | null {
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

function groupSleepRowsByDate(sleepRows: StoredSleepRow[]): Map<string, StoredSleepRow[]> {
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

function extractSleepIntervalsForDate(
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

function sliceSpO2ByTimestampRange(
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

function meanValidRhr(vals: number[]): number | null {
  const valid = vals.filter((v) => Number.isFinite(v) && v >= 30 && v <= 130);
  if (valid.length === 0) return null;
  return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
}

function findMissingRhrDateSpans(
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

function averageSpo2(vals: number[]): number | null {
  if (vals.length === 0) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
}

/**
 * Outlier-resistant overnight SpO2 summary for Recovery penalty:
 * requires >= 3 overnight samples and uses the median so a single loose-strap reading
 * or daytime wrist motion artifact can never deduct -15 Recovery points.
 */
function medianRecoverySpo2(overnightVals: number[]): number | null {
  if (overnightVals.length < 3) return null;
  const sorted = [...overnightVals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(med * 10) / 10;
}

function isValidPhysiologicalRhr(bpm: number | null | undefined): bpm is number {
  return bpm != null && Number.isFinite(bpm) && bpm >= 30 && bpm <= 130;
}

function resolveRestingHr(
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

function downsampleHr(samples: HeartRateSample[], maxPoints = 180): Array<{ ts: number; bpm: number }> {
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

export type CaloriesSource = 'heart_rate' | 'device' | 'none';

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
function resolveActiveCalories(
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
  if (est && est.coverageMinutes >= 120) {
    const extraUnmonitored = dayWorkouts ? unmonitoredWorkoutCalories(hr, dayWorkouts) : 0;
    return { kcal: Math.round(est.activeKcal + extraUnmonitored), source: 'heart_rate' };
  }
  if (est && est.coverageMinutes >= 30 && est.activeKcal >= deviceKcal) {
    return { kcal: est.activeKcal, source: 'heart_rate' };
  }
  if (deviceKcal > 0) return { kcal: Math.round(deviceKcal), source: 'device' };
  if (est && est.coverageMinutes >= 30) {
    return { kcal: est.activeKcal, source: 'heart_rate' };
  }
  return { kcal: 0, source: 'none' };
}

function summarizeWorkoutSpO2(w: StoredWorkoutRow, windowVals: number[]): WorkoutSummary {
  if (windowVals.length === 0) {
    return { ...w, spo2Avg: null, spo2Min: null, spo2Max: null, vo2MaxEstimate: null };
  }
  const spo2Avg = Math.round((windowVals.reduce((a, b) => a + b, 0) / windowVals.length) * 10) / 10;
  const spo2Min = Math.min(...windowVals);
  const spo2Max = Math.max(...windowVals);
  return { ...w, spo2Avg, spo2Min, spo2Max, vo2MaxEstimate: null };
}

function attachWorkoutVo2Estimates(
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

function extractEpisodeTzOffsetMin(episode: StoredSleepRow[]): number | null {
  if (episode.length === 0) return null;
  const ordered = [...episode].sort((a, b) => a.endTime - b.endTime);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const tz = ordered[i].tzOffsetMin;
    if (typeof tz === 'number' && Number.isFinite(tz) && tz >= -720 && tz <= 840) {
      return tz;
    }
  }
  return null;
}

function collectDailyTzOffsets(
  dates: string[],
  sleepByDate: Map<string, StoredSleepRow[]>,
  workouts: StoredWorkoutRow[],
): DailyTimezoneEntry[] {
  const workoutTzByDate = new Map<string, { startTime: number; tzOffsetMin: number }>();
  for (const w of workouts) {
    if (
      typeof w.tzOffsetMin === 'number' &&
      Number.isFinite(w.tzOffsetMin) &&
      w.tzOffsetMin >= -720 &&
      w.tzOffsetMin <= 840
    ) {
      const prev = workoutTzByDate.get(w.date);
      if (!prev || w.startTime >= prev.startTime) {
        workoutTzByDate.set(w.date, { startTime: w.startTime, tzOffsetMin: w.tzOffsetMin });
      }
    }
  }

  const out: DailyTimezoneEntry[] = [];
  for (const d of dates) {
    const sessions = sleepByDate.get(d) ?? [];
    const primaryEp = getPrimaryOvernightEpisode(sessions);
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

function extractOvernightBreathRate(sessions: StoredSleepRow[]): number | null {
  const primaryEp = getPrimaryOvernightEpisode(sessions);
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

interface DailySnapshot {
  effectiveDate: string;
  timeZone: string;
  todayInTz: string;
  nowHourInTz: number;
  profile: UserProfileSettings;
  sleepRows: StoredSleepRow[];
  sleepByDate: Map<string, StoredSleepRow[]>;
  rhrMap: Map<string, number>;
  hrByDate: Map<string, HeartRateSample[]>;
  spo2Map: Map<string, number[]>;
  overnightSpo2Vals: number[];
  todayStressSamples: StressSample[];
  stepsMap: Map<string, number>;
  todayHourlySteps: Array<{ ts: number; steps: number }>;
  caloriesMap: Map<string, number>;
  allRecentWorkouts: StoredWorkoutRow[];
  todayWorkouts: WorkoutSummary[];
}

function computeDailyOverview(snapshot: DailySnapshot): DailyOverview {
  const {
    effectiveDate,
    timeZone,
    todayInTz,
    nowHourInTz,
    profile,
    sleepRows,
    sleepByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    todayStressSamples,
    stepsMap,
    todayHourlySteps,
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  } = snapshot;
  const yesterday = shiftIsoDate(effectiveDate, -1);

  // Rolling 60-day baseline windows (excluding targetDate itself), shared identically with buildTrends.
  const baselineDates = buildDateList(shiftIsoDate(effectiveDate, -1), 60);
  const dailyTzOffsets = collectDailyTzOffsets(
    [...baselineDates, effectiveDate],
    sleepByDate,
    allRecentWorkouts,
  );
  const travelStatus = calculateTravelStatus(dailyTzOffsets, effectiveDate);
  const baselineHrvValues: number[] = [];
  const baselineRhrValues: number[] = [];
  const baselineSpo2Values: number[] = [];
  const baselineBreathRates: number[] = [];
  const dailyRhrCache = new Map<string, number | null>();
  for (const date of baselineDates) {
    const sessions = sleepByDate.get(date) ?? [];
    const hrv = extractHrvForDay(sessions).avg;
    if (hrv != null) baselineHrvValues.push(hrv);
    const breath = extractOvernightBreathRate(sessions);
    if (breath != null) baselineBreathRates.push(breath);
    const daySpo2Med = medianRecoverySpo2(spo2Map.get(date) ?? []);
    if (daySpo2Med != null) baselineSpo2Values.push(daySpo2Med);
    const rhr = resolveRestingHr(date, rhrMap, sessions, hrByDate.get(date) ?? []);
    dailyRhrCache.set(date, rhr);
    if (rhr != null) baselineRhrValues.push(rhr);
  }
  const rhrBaselineMean = meanValidRhr(baselineRhrValues);

  // Yesterday strain & sleep deficit for dynamic Sleep Need
  const ySessions = sleepByDate.get(yesterday) ?? [];
  const yHr = hrByDate.get(yesterday) ?? [];
  const yRhr = dailyRhrCache.get(yesterday) ?? resolveRestingHr(yesterday, rhrMap, ySessions, yHr);
  const yStrain = calculateDailyStrain(yHr, {
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHr: yRhr ?? rhrBaselineMean,
  });
  const ySleep = calculateSleepAnalysis(ySessions, profile.baseSleepNeedMin);

  // Today metrics (only carry over sleep debt if yesterday had an actual overnight sleep)
  const todaySessions = sleepByDate.get(effectiveDate) ?? [];
  const todayHr = hrByDate.get(effectiveDate) ?? [];
  const todayHrv = extractHrvForDay(todaySessions);
  const todayRhr = resolveRestingHr(effectiveDate, rhrMap, todaySessions, todayHr);
  const effectiveTodayRhr = todayRhr ?? rhrBaselineMean;
  const baseTodaySleep = calculateSleepAnalysis(
    todaySessions,
    profile.baseSleepNeedMin,
    ySleep.hasOvernight ? ySleep.debtMin : 0,
    yStrain.strainPct,
  );

  // 14-day Sleep Regularity (circular bedtime/wake SD + Social Jetlag) & 60-day respiratory baseline
  const regularityDates = buildDateList(effectiveDate, 14);
  const overnightNights: Array<{
    date: string;
    startTime: number;
    endTime: number;
    tzOffsetMin?: number | null;
  }> = [];
  for (const d of regularityDates) {
    const ep = getPrimaryOvernightEpisode(sleepByDate.get(d) ?? []);
    if (ep) {
      const win = getEpisodeWindow(ep);
      overnightNights.push({
        date: d,
        startTime: win.startTime,
        endTime: win.endTime,
        tzOffsetMin: extractEpisodeTzOffsetMin(ep),
      });
    }
  }
  const sleepRegularity = calculateSleepRegularity(overnightNights, timeZone);
  const breathEval = evaluateBreathStatus(
    baseTodaySleep.breathRate ?? null,
    baseTodaySleep.breathQuality ?? null,
    baselineBreathRates,
  );
  const primaryEpisode = getPrimaryOvernightEpisode(todaySessions);
  const fallbackSleep = [...todaySessions].sort((a, b) => b.durationMin - a.durationMin)[0] ?? null;
  const sleepStages = primaryEpisode ? mergeEpisodeStages(primaryEpisode) : (fallbackSleep?.stages ?? []);
  const sleepWindow = primaryEpisode
    ? getEpisodeWindow(primaryEpisode)
    : fallbackSleep
      ? { startTime: fallbackSleep.startTime, endTime: fallbackSleep.endTime }
      : null;
  const hrDip =
    baseTodaySleep.hasOvernight && sleepWindow
      ? calculateOvernightHrDip([...yHr, ...todayHr], sleepWindow.startTime, sleepWindow.endTime)
      : null;
  const todaySleep: SleepAnalysisResult = {
    ...baseTodaySleep,
    breathRateBaseline: breathEval.breathRateBaseline,
    breathStatus: breathEval.breathStatus,
    regularity: sleepRegularity,
    hrDip,
  };

  // Display prefers overnight SpO2 (daytime fallback), while Recovery SpO2 penalty strictly
  // requires >= 3 overnight samples (median) so a single noisy or daytime reading never penalizes -15 pts.
  const todaySpo2Vals = spo2Map.get(effectiveDate) ?? [];
  const spo2Avg =
    overnightSpo2Vals.length > 0 ? averageSpo2(overnightSpo2Vals) : averageSpo2(todaySpo2Vals);
  const recoverySpo2Avg = medianRecoverySpo2(overnightSpo2Vals);

  const todayStrain = calculateDailyStrain(todayHr, {
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHr: effectiveTodayRhr,
  });

  const todayRecovery = calculateRecovery({
    hrvMs: todayHrv.avg,
    restingHrBpm: todayRhr,
    sleepScore: todaySleep.score,
    spo2Avg: recoverySpo2Avg,
    baselineHrvValues,
    baselineRhrValues,
    jetLagProtection: travelStatus.active,
  });

  const healthMonitor = calculateHealthMonitor({
    hrvMs: todayHrv.avg,
    restingHrBpm: todayRhr,
    overnightSpo2Median: recoverySpo2Avg,
    breathRate: todaySleep.breathRate ?? null,
    baselineHrvValues,
    baselineRhrValues,
    baselineSpo2Values,
    baselineBreathRateValues: baselineBreathRates,
    jetLagProtection: travelStatus.active,
  });

  // 56-day EWMA lookback for converged 7d/28d Training Load Balance & Recovery-guided Target Strain
  const loadDates = buildDateList(effectiveDate, TRAINING_LOAD_EWMA_DAYS);
  const loadEntries: DailyLoadEntry[] = loadDates.map((d) => {
    if (d === effectiveDate) {
      return {
        date: d,
        rawTrimp: todayStrain.rawTrimp,
        strainPct: todayStrain.strainPct,
        aerobicMin:
          todayStrain.zones.zone2 +
          todayStrain.zones.zone3 +
          todayStrain.zones.zone4 +
          todayStrain.zones.zone5,
        hasHrData: todayHr.length > 0,
        isPartialDay: isPartialDayForHr(d, todayInTz, todayHr, nowHourInTz),
      };
    }
    if (d === yesterday) {
      return {
        date: d,
        rawTrimp: yStrain.rawTrimp,
        strainPct: yStrain.strainPct,
        aerobicMin:
          yStrain.zones.zone2 +
          yStrain.zones.zone3 +
          yStrain.zones.zone4 +
          yStrain.zones.zone5,
        hasHrData: yHr.length > 0,
        isPartialDay: isPartialDayForHr(d, todayInTz, yHr, nowHourInTz),
      };
    }
    const dayHr = hrByDate.get(d) ?? [];
    if (dayHr.length === 0) {
      return { date: d, rawTrimp: 0, strainPct: 0, aerobicMin: 0, hasHrData: false };
    }
    const dayRhr =
      dailyRhrCache.get(d) ?? resolveRestingHr(d, rhrMap, sleepByDate.get(d) ?? [], dayHr);
    const dayStrain = calculateDailyStrain(dayHr, {
      age: profile.age,
      sex: profile.sex,
      customMaxHr: profile.customMaxHr,
      restingHr: dayRhr ?? rhrBaselineMean,
    });
    return {
      date: d,
      rawTrimp: dayStrain.rawTrimp,
      strainPct: dayStrain.strainPct,
      aerobicMin:
        dayStrain.zones.zone2 +
        dayStrain.zones.zone3 +
        dayStrain.zones.zone4 +
        dayStrain.zones.zone5,
      hasHrData: true,
      isPartialDay: isPartialDayForHr(d, todayInTz, dayHr, nowHourInTz),
    };
  });
  const trainingLoad = calculateTrainingLoad(loadEntries);
  const targetStrain = calculateTargetStrain({
    recoveryScore: todayRecovery.score,
    recoveryZone: todayRecovery.zone,
    currentStrainPct: todayStrain.strainPct,
    trainingLoad,
    healthAlert: healthMonitor.recommendRest,
  });

  const cardioFitness = calculateCardioFitness({
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    weightKg: profile.weightKg,
    restingHrBaseline: todayRecovery.rhrBaseline?.mean ?? todayRhr,
    workouts: allRecentWorkouts,
  });

  const enrichedTodayWorkouts = attachWorkoutVo2Estimates(
    todayWorkouts,
    profile,
    () => cardioFitness.restingHrUsed,
  );
  const calibratedVo2 =
    cardioFitness.method === 'running_calibrated' || cardioFitness.method === 'walking_calibrated'
      ? cardioFitness.vo2Max
      : null;
  const workoutKcalFallback = todayWorkouts.reduce((sum, w) => sum + (w.calories ?? 0), 0);
  const todaySleepIntervals = extractSleepIntervalsForDate(effectiveDate, sleepByDate);
  const todaySteps = stepsMap.get(effectiveDate) ?? 0;
  const { kcal: activeCalories, source: caloriesSource } = resolveActiveCalories(
    todayHr,
    profile,
    effectiveTodayRhr,
    Math.max(caloriesMap.get(effectiveDate) ?? 0, workoutKcalFallback),
    calibratedVo2,
    todaySleepIntervals,
    todaySteps,
    todayWorkouts,
  );
  const bmrCalories = calculateBmrKcal(profile);
  const totalCalories = bmrCalories != null ? bmrCalories + activeCalories : null;

  const todayStress = calculateDailyStress(todayStressSamples, todaySleepIntervals);
  const stressSeries = downsampleStress(todayStressSamples, 180, todaySleepIntervals);

  const sevenDayStart = shiftIsoDate(effectiveDate, -6);
  const recentWorkouts7d = allRecentWorkouts.filter(
    (w) => w.date >= sevenDayStart && w.date <= effectiveDate,
  ).length;
  const hasRecentHrv = sleepRows.some((s) => s.avgHrvMs != null);

  return {
    date: effectiveDate,
    recovery: todayRecovery,
    healthMonitor,
    travelStatus,
    strain: todayStrain,
    sleep: todaySleep,
    stress: todayStress,
    targetStrain,
    trainingLoad,
    cardioFitness,
    workouts: enrichedTodayWorkouts,
    hasRecentWorkouts: allRecentWorkouts.length > 0,
    recentWorkouts7d,
    hasRecentHrv,
    hrvMs: todayHrv.avg,
    hrvRange: todayHrv.range,
    restingHrBpm: todayRhr,
    spo2Avg,
    steps: stepsMap.get(effectiveDate) ?? 0,
    activeCalories,
    caloriesSource,
    bmrCalories,
    totalCalories,
    stepGoal: profile.stepGoal,
    sleepStages,
    sleepWindow,
    heartRateSeries: downsampleHr(todayHr),
    hourlyStepsSeries: todayHourlySteps,
    stressSeries,
  };
}

interface TrendsSnapshot {
  clampedDays: number;
  endDate: string;
  todayInTz: string;
  nowHourInTz: number;
  evalDates: string[];
  profile: UserProfileSettings;
  sleepByDate: Map<string, StoredSleepRow[]>;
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

function computeTrends(snapshot: TrendsSnapshot): TrendsResponse {
  const {
    clampedDays,
    endDate,
    todayInTz,
    nowHourInTz,
    evalDates,
    profile,
    sleepByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2ByDate,
    stressByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    rangeWorkouts,
  } = snapshot;

  const workoutCalsByDate = new Map<string, number>();
  const workoutsByDate = new Map<string, StoredWorkoutRow[]>();
  for (const w of allWorkouts) {
    if (w.calories != null && w.calories > 0) {
      workoutCalsByDate.set(w.date, (workoutCalsByDate.get(w.date) ?? 0) + w.calories);
    }
    const list = workoutsByDate.get(w.date);
    if (list) list.push(w);
    else workoutsByDate.set(w.date, [w]);
  }

  const allDatesInFetch = buildDateList(endDate, evalDates.length + 60);
  const allDailyTzOffsets = collectDailyTzOffsets(allDatesInFetch, sleepByDate, allWorkouts);
  const dailyHrv = new Map<string, number>();
  const dailyRhr = new Map<string, number>();
  for (const d of allDatesInFetch) {
    const sess = sleepByDate.get(d) ?? [];
    const hrv = extractHrvForDay(sess).avg;
    if (hrv != null) dailyHrv.set(d, hrv);
    const rhr = resolveRestingHr(d, rhrMap, sess, hrByDate.get(d) ?? []);
    if (rhr != null) dailyRhr.set(d, rhr);
  }

  const computeRollingRhrBaseline = (targetDate: string): number | null => {
    const winStart = shiftIsoDate(targetDate, -60);
    const vals: number[] = [];
    for (const [bd, val] of dailyRhr.entries()) {
      if (bd >= winStart && bd < targetDate && Number.isFinite(val) && val >= 30 && val <= 130) {
        vals.push(val);
      }
    }
    return vals.length > 0
      ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10
      : (dailyRhr.get(targetDate) ?? null);
  };

  // Compute Cardio Fitness using the exact same 60-day RHR baseline ending on endDate
  // as buildDailyOverview so VO2 max & Fitness Age never jump when toggling 7D / 30D / 60D.
  const fitnessWindowStart = shiftIsoDate(endDate, -60);
  const fitnessRhrBaseline = computeRollingRhrBaseline(endDate);

  const cardioFitness = calculateCardioFitness({
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    weightKg: profile.weightKg,
    restingHrBaseline: fitnessRhrBaseline,
    workouts: allWorkouts.filter((w) => w.date >= fitnessWindowStart && w.date <= endDate),
  });
  // Match buildDailyOverview(w.date): evaluate each workout's VO2 max using the rolling 60-day
  // RHR baseline as of that workout's own date rather than endDate's baseline.
  const enrichedRangeWorkouts = attachWorkoutVo2Estimates(
    rangeWorkouts,
    profile,
    (wDate) => computeRollingRhrBaseline(wDate),
  );

  // Match Today's 1-day lookback sleep debt + 60-day rolling baselines + overnight SpO2
  // so every date has identical Recovery, Sleep, Strain & Active Calories across Today and Trends.
  const prev0 = shiftIsoDate(evalDates[0], -1);
  const prev0Hr = hrByDate.get(prev0) ?? [];
  const prev0Rhr =
    dailyRhr.get(prev0) ??
    resolveRestingHr(prev0, rhrMap, sleepByDate.get(prev0) ?? [], prev0Hr) ??
    computeRollingRhrBaseline(prev0);
  let prevStrain = calculateDailyStrain(prev0Hr, {
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHr: prev0Rhr,
  });
  let prevBaseSleep = calculateSleepAnalysis(
    sleepByDate.get(prev0) ?? [],
    profile.baseSleepNeedMin,
  );

  const allEvalPoints: TrendPoint[] = evalDates.map((d) => {
    const baselineStart = shiftIsoDate(d, -60);
    const baseHrv: number[] = [];
    const baseRhr: number[] = [];
    for (const [bd, val] of dailyHrv.entries()) {
      if (bd >= baselineStart && bd < d) baseHrv.push(val);
    }
    for (const [bd, val] of dailyRhr.entries()) {
      if (bd >= baselineStart && bd < d) baseRhr.push(val);
    }
    const dayRhrBaseline = meanValidRhr(baseRhr);

    const sess = sleepByDate.get(d) ?? [];
    const hr = hrByDate.get(d) ?? [];
    const hrvMs = dailyHrv.get(d) ?? null;
    const restingHrBpm = dailyRhr.get(d) ?? null;
    const effectiveRhr = restingHrBpm ?? dayRhrBaseline;
    const sleep = calculateSleepAnalysis(
      sess,
      profile.baseSleepNeedMin,
      prevBaseSleep.hasOvernight ? prevBaseSleep.debtMin : 0,
      prevStrain.strainPct,
    );
    const strain = calculateDailyStrain(hr, {
      age: profile.age,
      sex: profile.sex,
      customMaxHr: profile.customMaxHr,
      restingHr: effectiveRhr,
    });
    const overnightSpo2 = overnightSpo2ByDate.get(d) ?? [];
    const recoverySpo2Avg = medianRecoverySpo2(overnightSpo2);
    const dayTravelStatus = calculateTravelStatus(allDailyTzOffsets, d);
    const recovery = calculateRecovery({
      hrvMs,
      restingHrBpm,
      sleepScore: sleep.score,
      spo2Avg: recoverySpo2Avg,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: dayTravelStatus.active,
    });

    // Compute per-date rolling calibrated VO2 max (w.date in [d-60, d]) so historical
    // activeCalories match buildDailyOverview(d) without future-workout lookahead.
    let dayCalibratedVo2: number | null = null;
    if (allWorkouts.length > 0 && (dayRhrBaseline != null || restingHrBpm != null)) {
      const dayWorkouts = allWorkouts.filter((w) => w.date >= baselineStart && w.date <= d);
      if (dayWorkouts.length > 0) {
        const dayFitness = calculateCardioFitness({
          age: profile.age,
          sex: profile.sex,
          customMaxHr: profile.customMaxHr,
          weightKg: profile.weightKg,
          restingHrBaseline: dayRhrBaseline ?? restingHrBpm,
          workouts: dayWorkouts,
        });
        if (
          dayFitness.method === 'running_calibrated' ||
          dayFitness.method === 'walking_calibrated'
        ) {
          dayCalibratedVo2 = dayFitness.vo2Max;
        }
      }
    }

    const daySleepIntervals = extractSleepIntervalsForDate(d, sleepByDate);
    const dayStress = calculateDailyStress(stressByDate.get(d) ?? [], daySleepIntervals);
    const daySpo2Vals = spo2Map.get(d) ?? [];
    const spo2Avg =
      daySpo2Vals.length > 0
        ? Math.round((daySpo2Vals.reduce((a, b) => a + b, 0) / daySpo2Vals.length) * 10) / 10
        : null;
    prevStrain = strain;
    prevBaseSleep = calculateSleepAnalysis(sess, profile.baseSleepNeedMin);

    return {
      date: d,
      recoveryScore: recovery.score,
      recoveryZone: recovery.zone,
      strainPct: strain.strainPct,
      strainIndex: strain.strainIndex,
      rawTrimp: strain.rawTrimp,
      aerobicMin:
        strain.zones.zone2 + strain.zones.zone3 + strain.zones.zone4 + strain.zones.zone5,
      sleepScore: sleep.score,
      sleepDurationMin: sleep.durationMin,
      hrvMs,
      restingHrBpm,
      spo2Avg,
      stressAvg: dayStress.avg,
      highStressMin: dayStress.highStressMin,
      steps: stepsMap.get(d) ?? 0,
      activeCalories: resolveActiveCalories(
        hr,
        profile,
        effectiveRhr,
        Math.max(caloriesMap.get(d) ?? 0, workoutCalsByDate.get(d) ?? 0),
        dayCalibratedVo2,
        daySleepIntervals,
        stepsMap.get(d) ?? 0,
        workoutsByDate.get(d) ?? [],
      ).kcal,
    };
  });

  const points = allEvalPoints.slice(-clampedDays);
  const periodComparison = computePeriodComparison({
    targetDate: endDate,
    isTargetToday: endDate === todayInTz,
    dailyPoints: allEvalPoints,
  });

  // Compute 56-day EWMA Training Load Balance ending at endDate (exact parity with DailyOverview)
  const pointMap = new Map(allEvalPoints.map((p) => [p.date, p]));
  const loadEntries: DailyLoadEntry[] = buildDateList(endDate, TRAINING_LOAD_EWMA_DAYS).map((d) => {
    const hr = hrByDate.get(d) ?? [];
    const existing = pointMap.get(d);
    if (existing) {
      return {
        date: d,
        rawTrimp: existing.rawTrimp,
        strainPct: existing.strainPct,
        aerobicMin: existing.aerobicMin,
        hasHrData: hr.length > 0,
        isPartialDay: isPartialDayForHr(d, todayInTz, hr, nowHourInTz),
      };
    }
    if (hr.length === 0) {
      return { date: d, rawTrimp: 0, strainPct: 0, aerobicMin: 0, hasHrData: false };
    }
    const rhr =
      dailyRhr.get(d) ??
      resolveRestingHr(d, rhrMap, sleepByDate.get(d) ?? [], hr) ??
      computeRollingRhrBaseline(d);
    const s = calculateDailyStrain(hr, {
      age: profile.age,
      sex: profile.sex,
      customMaxHr: profile.customMaxHr,
      restingHr: rhr,
    });
    return {
      date: d,
      rawTrimp: s.rawTrimp,
      strainPct: s.strainPct,
      aerobicMin: s.zones.zone2 + s.zones.zone3 + s.zones.zone4 + s.zones.zone5,
      hasHrData: true,
      isPartialDay: isPartialDayForHr(d, todayInTz, hr, nowHourInTz),
    };
  });
  const trainingLoad = calculateTrainingLoad(loadEntries);

  const hrvList = points.map((p) => p.hrvMs).filter((v): v is number => v != null);
  const rhrList = points.map((p) => p.restingHrBpm).filter((v): v is number => v != null);
  const meanOf = (arr: number[]) =>
    arr.length > 0 ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;
  const geoMeanOf = (arr: number[]) => {
    const valid = arr.filter((v) => Number.isFinite(v) && v >= 5 && v <= 300);
    if (valid.length === 0) return null;
    const lnMean = valid.reduce((sum, v) => sum + Math.log(v), 0) / valid.length;
    return Math.round(Math.exp(lnMean) * 10) / 10;
  };
  const stdOf = (arr: number[], m: number | null) => {
    if (arr.length < 2 || m == null) return null;
    const v = arr.reduce((a, x) => a + (x - m) ** 2, 0) / (arr.length - 1);
    return Math.round(Math.sqrt(v) * 10) / 10;
  };

  // Anchor HRV/RHR baseline summary to the 60-day baseline ending on endDate (matching
  // DailyOverview.recovery) using geometric mean for HRV so baselines stay consistent across
  // Today and Trends and don't jump when toggling 7D / 30D / 60D.
  const hrvBaseline60d: number[] = [];
  const hrvBaselinePrior60d: number[] = [];
  const hrvRecent7d: number[] = [];
  const rhrBaseline60d: number[] = [];
  const recent7dStart = shiftIsoDate(endDate, -6);
  for (const [bd, val] of dailyHrv.entries()) {
    if (bd >= fitnessWindowStart && bd <= endDate) hrvBaseline60d.push(val);
    if (bd >= fitnessWindowStart && bd < endDate) hrvBaselinePrior60d.push(val);
    if (bd >= recent7dStart && bd <= endDate) hrvRecent7d.push(val);
  }
  for (const [bd, val] of dailyRhr.entries()) {
    if (bd >= fitnessWindowStart && bd <= endDate) rhrBaseline60d.push(val);
  }
  const effectiveHrvBase = hrvBaseline60d.length > 0 ? hrvBaseline60d : hrvList;
  const effectiveRhrBase = rhrBaseline60d.length > 0 ? rhrBaseline60d : rhrList;
  const hrvBaselineMean = geoMeanOf(effectiveHrvBase);
  const rhrBaselineMean = meanOf(effectiveRhrBase);
  const hrvStatus =
    hrvBaseline60d.length > 0 || hrvRecent7d.length > 0
      ? calculateHrvStatus(hrvRecent7d, hrvBaselinePrior60d)
      : null;

  const calVals = points.map((p) => p.activeCalories).filter((v) => v > 0);
  const avgActiveCalories =
    calVals.length > 0 ? Math.round(calVals.reduce((a, b) => a + b, 0) / calVals.length) : null;
  const bmrCalories = calculateBmrKcal(profile);

  const stressVals = points.map((p) => p.stressAvg).filter((v): v is number => v != null);
  const avgStress =
    stressVals.length > 0
      ? Math.round(stressVals.reduce((a, b) => a + b, 0) / stressVals.length)
      : null;
  const stressHrvCorrelation = calculateStressHrvCorrelation(
    points.map((p) => ({ date: p.date, stressAvg: p.stressAvg, hrvMs: p.hrvMs })),
  );

  return {
    days: clampedDays,
    hrvBaselineMean,
    hrvBaselineStd: stdOf(effectiveHrvBase, hrvBaselineMean),
    hrvStatus,
    rhrBaselineMean,
    rhrBaselineStd: stdOf(effectiveRhrBase, rhrBaselineMean),
    trainingLoad,
    cardioFitness,
    avgActiveCalories,
    bmrCalories,
    avgStress,
    stressHrvCorrelation,
    periodComparison,
    workouts: enrichedRangeWorkouts,
    points,
  };
}

export function buildDailyOverview(
  db: PulseDataReader,
  targetDate: string,
  timeZone: string,
  userId = DEFAULT_USER_ID,
): DailyOverview {
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);
  const effectiveDate = targetDate || todayInTz;
  const profile = db.getUserProfile(userId);

  const baselineStart = shiftIsoDate(effectiveDate, -60);
  const sleepFetchStart = shiftIsoDate(baselineStart, -1);
  const sleepFetchEnd = shiftIsoDate(effectiveDate, 1);
  const loadStart = shiftIsoDate(effectiveDate, -(TRAINING_LOAD_EWMA_DAYS - 1));

  const sleepRows = db.getSleepSessionsByDateRange(sleepFetchStart, sleepFetchEnd, userId);
  const rhrMap = db.getRestingHrRange(baselineStart, effectiveDate, userId);
  const hrByDate = db.getHeartRateByDateRange(loadStart, effectiveDate, userId);
  const spo2Map = db.getSpO2ByDateRange(baselineStart, effectiveDate, userId);
  const stressMap =
    db.getStressByDateRange?.(effectiveDate, effectiveDate, userId) ??
    new Map<string, StressSample[]>();
  const stepsMap = db.getStepsByDateRange(effectiveDate, effectiveDate, userId);
  const hourlyStepsMap =
    db.getHourlyStepsByDateRange?.(effectiveDate, effectiveDate, userId) ??
    new Map<string, Array<{ ts: number; steps: number }>>();
  const caloriesMap = db.getCaloriesByDateRange(effectiveDate, effectiveDate, userId);
  const allRecentWorkouts = dedupeStoredWorkouts(
    db.getWorkoutsByDateRange(baselineStart, effectiveDate, userId),
  );

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(shiftIsoDate(effectiveDate, -1), 60),
    loadStart,
    rhrMap,
    sleepByDate,
  );
  for (const [spanStart, spanEnd] of missingRhrSpans) {
    const extraHr = db.getHeartRateByDateRange(spanStart, spanEnd, userId);
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const primaryOvernightEp = getPrimaryOvernightEpisode(sleepByDate.get(effectiveDate) ?? []);
  const overnightWindow = primaryOvernightEp ? getEpisodeWindow(primaryOvernightEp) : null;
  const rawTodayWorkouts = allRecentWorkouts.filter((w) => w.date === effectiveDate);

  let overnightSpo2Vals: number[];
  let todayWorkouts: WorkoutSummary[];
  if (db.getSpO2SamplesWithTimestampsByDateRange && (overnightWindow || rawTodayWorkouts.length > 0)) {
    const batchedSpo2 = db.getSpO2SamplesWithTimestampsByDateRange(
      shiftIsoDate(effectiveDate, -1),
      shiftIsoDate(effectiveDate, 1),
      userId,
    );
    overnightSpo2Vals = overnightWindow
      ? sliceSpO2ByTimestampRange(batchedSpo2, overnightWindow.startTime, overnightWindow.endTime)
      : [];
    todayWorkouts = rawTodayWorkouts.map((w) =>
      summarizeWorkoutSpO2(w, sliceSpO2ByTimestampRange(batchedSpo2, w.startTime - 1800, w.endTime + 1800)),
    );
  } else {
    overnightSpo2Vals = overnightWindow
      ? db.getSpO2SamplesByTimestampRange(overnightWindow.startTime, overnightWindow.endTime, userId)
      : [];
    todayWorkouts = rawTodayWorkouts.map((w) => {
      const windowVals = db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals);
    });
  }

  // Scope sleepRows for hasRecentHrv strictly to [baselineStart, effectiveDate]
  const baselineSleepRows = sleepRows.filter((s) => s.date >= baselineStart && s.date <= effectiveDate);

  return computeDailyOverview({
    effectiveDate,
    timeZone,
    todayInTz,
    nowHourInTz,
    profile,
    sleepRows: baselineSleepRows,
    sleepByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    todayStressSamples: stressMap.get(effectiveDate) ?? [],
    stepsMap,
    todayHourlySteps: hourlyStepsMap.get(effectiveDate) ?? [],
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  });
}

export async function buildDailyOverviewAsync(
  db: AsyncPulseDataReader,
  targetDate: string,
  timeZone: string,
  userId = DEFAULT_USER_ID,
): Promise<DailyOverview> {
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);
  const effectiveDate = targetDate || todayInTz;
  const baselineStart = shiftIsoDate(effectiveDate, -60);
  const sleepFetchStart = shiftIsoDate(baselineStart, -1);
  const sleepFetchEnd = shiftIsoDate(effectiveDate, 1);
  const loadStart = shiftIsoDate(effectiveDate, -(TRAINING_LOAD_EWMA_DAYS - 1));

  const [
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
    stressMap,
    stepsMap,
    hourlyStepsMap,
    caloriesMap,
    rawAllRecentWorkouts,
  ] = await Promise.all([
    db.getUserProfile(userId),
    db.getSleepSessionsByDateRange(sleepFetchStart, sleepFetchEnd, userId),
    db.getRestingHrRange(baselineStart, effectiveDate, userId),
    db.getHeartRateByDateRange(loadStart, effectiveDate, userId),
    db.getSpO2ByDateRange(baselineStart, effectiveDate, userId),
    db.getStressByDateRange
      ? db.getStressByDateRange(effectiveDate, effectiveDate, userId)
      : Promise.resolve(new Map<string, StressSample[]>()),
    db.getStepsByDateRange(effectiveDate, effectiveDate, userId),
    db.getHourlyStepsByDateRange
      ? db.getHourlyStepsByDateRange(effectiveDate, effectiveDate, userId)
      : Promise.resolve(new Map<string, Array<{ ts: number; steps: number }>>()),
    db.getCaloriesByDateRange(effectiveDate, effectiveDate, userId),
    db.getWorkoutsByDateRange(baselineStart, effectiveDate, userId),
  ]);
  const allRecentWorkouts = dedupeStoredWorkouts(rawAllRecentWorkouts);

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(shiftIsoDate(effectiveDate, -1), 60),
    loadStart,
    rhrMap,
    sleepByDate,
  );
  const extraHrMaps = await Promise.all(
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );
  for (const extraHr of extraHrMaps) {
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const primaryOvernightEp = getPrimaryOvernightEpisode(sleepByDate.get(effectiveDate) ?? []);
  const overnightWindow = primaryOvernightEp ? getEpisodeWindow(primaryOvernightEp) : null;
  const rawTodayWorkouts = allRecentWorkouts.filter((w) => w.date === effectiveDate);

  let overnightSpo2Vals: number[];
  let todayWorkouts: WorkoutSummary[];
  if (db.getSpO2SamplesWithTimestampsByDateRange && (overnightWindow || rawTodayWorkouts.length > 0)) {
    const batchedSpo2 = await db.getSpO2SamplesWithTimestampsByDateRange(
      shiftIsoDate(effectiveDate, -1),
      shiftIsoDate(effectiveDate, 1),
      userId,
    );
    overnightSpo2Vals = overnightWindow
      ? sliceSpO2ByTimestampRange(batchedSpo2, overnightWindow.startTime, overnightWindow.endTime)
      : [];
    todayWorkouts = rawTodayWorkouts.map((w) =>
      summarizeWorkoutSpO2(w, sliceSpO2ByTimestampRange(batchedSpo2, w.startTime - 1800, w.endTime + 1800)),
    );
  } else {
    [overnightSpo2Vals, todayWorkouts] = await Promise.all([
      overnightWindow
        ? db.getSpO2SamplesByTimestampRange(overnightWindow.startTime, overnightWindow.endTime, userId)
        : Promise.resolve([]),
      Promise.all(
        rawTodayWorkouts.map(async (w) => {
          const windowVals = await db.getSpO2SamplesByTimestampRange(
            w.startTime - 1800,
            w.endTime + 1800,
            userId,
          );
          return summarizeWorkoutSpO2(w, windowVals);
        }),
      ),
    ]);
  }

  const baselineSleepRows = sleepRows.filter((s) => s.date >= baselineStart && s.date <= effectiveDate);

  return computeDailyOverview({
    effectiveDate,
    timeZone,
    todayInTz,
    nowHourInTz,
    profile,
    sleepRows: baselineSleepRows,
    sleepByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    todayStressSamples: stressMap.get(effectiveDate) ?? [],
    stepsMap,
    todayHourlySteps: hourlyStepsMap.get(effectiveDate) ?? [],
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  });
}

export function buildTrends(
  db: PulseDataReader,
  days: number,
  endDate: string,
  userId = DEFAULT_USER_ID,
  timeZone = 'Asia/Taipei',
): TrendsResponse {
  const safeDays = Number.isFinite(days) ? Math.round(days) : 30;
  const clampedDays = Math.min(90, Math.max(7, safeDays));
  const profile = db.getUserProfile(userId);
  const dates = buildDateList(endDate, clampedDays);
  const evalDates = buildDateList(endDate, Math.max(clampedDays, 31));
  const fetchStart = shiftIsoDate(evalDates[0], -60);
  const sleepFetchStart = shiftIsoDate(fetchStart, -1);
  const sleepFetchEnd = shiftIsoDate(endDate, 1);
  const loadStart = shiftIsoDate(endDate, -(TRAINING_LOAD_EWMA_DAYS - 1));
  const prevStart = shiftIsoDate(evalDates[0], -1);
  const hrFetchStart = loadStart < prevStart ? loadStart : prevStart;
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);

  const sleepRows = db.getSleepSessionsByDateRange(sleepFetchStart, sleepFetchEnd, userId);
  const rhrMap = db.getRestingHrRange(fetchStart, endDate, userId);
  const hrByDate = db.getHeartRateByDateRange(hrFetchStart, endDate, userId);
  const spo2Map = db.getSpO2ByDateRange(evalDates[0], endDate, userId);
  const stressByDate =
    db.getStressByDateRange?.(evalDates[0], endDate, userId) ?? new Map<string, StressSample[]>();
  const stepsMap = db.getStepsByDateRange(evalDates[0], endDate, userId);
  const caloriesMap = db.getCaloriesByDateRange(evalDates[0], endDate, userId);
  const allWorkouts = dedupeStoredWorkouts(
    db.getWorkoutsByDateRange(fetchStart, endDate, userId),
  );

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(endDate, evalDates.length + 60),
    hrFetchStart,
    rhrMap,
    sleepByDate,
  );
  for (const [spanStart, spanEnd] of missingRhrSpans) {
    const extraHr = db.getHeartRateByDateRange(spanStart, spanEnd, userId);
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const rawRangeWorkouts = allWorkouts.filter((w) => w.date >= dates[0] && w.date <= endDate);
  const overnightSpo2ByDate = new Map<string, number[]>();
  let rangeWorkouts: WorkoutSummary[];

  if (db.getSpO2SamplesWithTimestampsByDateRange) {
    const batchedSpo2 = db.getSpO2SamplesWithTimestampsByDateRange(
      shiftIsoDate(evalDates[0], -1),
      shiftIsoDate(endDate, 1),
      userId,
    );
    for (const d of evalDates) {
      const primaryEp = getPrimaryOvernightEpisode(sleepByDate.get(d) ?? []);
      if (primaryEp) {
        const win = getEpisodeWindow(primaryEp);
        overnightSpo2ByDate.set(d, sliceSpO2ByTimestampRange(batchedSpo2, win.startTime, win.endTime));
      }
    }
    rangeWorkouts = rawRangeWorkouts.map((w) =>
      summarizeWorkoutSpO2(w, sliceSpO2ByTimestampRange(batchedSpo2, w.startTime - 1800, w.endTime + 1800)),
    );
  } else {
    for (const d of evalDates) {
      const primaryEp = getPrimaryOvernightEpisode(sleepByDate.get(d) ?? []);
      if (primaryEp) {
        const win = getEpisodeWindow(primaryEp);
        overnightSpo2ByDate.set(
          d,
          db.getSpO2SamplesByTimestampRange(win.startTime, win.endTime, userId),
        );
      }
    }
    rangeWorkouts = rawRangeWorkouts.map((w) => {
      const windowVals = db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals);
    });
  }

  return computeTrends({
    clampedDays,
    endDate,
    todayInTz,
    nowHourInTz,
    evalDates,
    profile,
    sleepByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2ByDate,
    stressByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    rangeWorkouts,
  });
}

export async function buildTrendsAsync(
  db: AsyncPulseDataReader,
  days: number,
  endDate: string,
  userId = DEFAULT_USER_ID,
  timeZone = 'Asia/Taipei',
): Promise<TrendsResponse> {
  const safeDays = Number.isFinite(days) ? Math.round(days) : 30;
  const clampedDays = Math.min(90, Math.max(7, safeDays));
  const dates = buildDateList(endDate, clampedDays);
  const evalDates = buildDateList(endDate, Math.max(clampedDays, 31));
  const fetchStart = shiftIsoDate(evalDates[0], -60);
  const sleepFetchStart = shiftIsoDate(fetchStart, -1);
  const sleepFetchEnd = shiftIsoDate(endDate, 1);
  const loadStart = shiftIsoDate(endDate, -(TRAINING_LOAD_EWMA_DAYS - 1));
  const prevStart = shiftIsoDate(evalDates[0], -1);
  const hrFetchStart = loadStart < prevStart ? loadStart : prevStart;
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);

  const [
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
    stressByDate,
    stepsMap,
    caloriesMap,
    rawAllWorkouts,
    batchedSpo2,
  ] = await Promise.all([
    db.getUserProfile(userId),
    db.getSleepSessionsByDateRange(sleepFetchStart, sleepFetchEnd, userId),
    db.getRestingHrRange(fetchStart, endDate, userId),
    db.getHeartRateByDateRange(hrFetchStart, endDate, userId),
    db.getSpO2ByDateRange(evalDates[0], endDate, userId),
    db.getStressByDateRange
      ? db.getStressByDateRange(evalDates[0], endDate, userId)
      : Promise.resolve(new Map<string, StressSample[]>()),
    db.getStepsByDateRange(evalDates[0], endDate, userId),
    db.getCaloriesByDateRange(evalDates[0], endDate, userId),
    db.getWorkoutsByDateRange(fetchStart, endDate, userId),
    db.getSpO2SamplesWithTimestampsByDateRange
      ? db.getSpO2SamplesWithTimestampsByDateRange(
          shiftIsoDate(evalDates[0], -1),
          shiftIsoDate(endDate, 1),
          userId,
        )
      : Promise.resolve(null),
  ]);
  const allWorkouts = dedupeStoredWorkouts(rawAllWorkouts);

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(endDate, evalDates.length + 60),
    hrFetchStart,
    rhrMap,
    sleepByDate,
  );
  const extraHrMaps = await Promise.all(
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );
  for (const extraHr of extraHrMaps) {
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const rawRangeWorkouts = allWorkouts.filter((w) => w.date >= dates[0] && w.date <= endDate);
  const overnightSpo2ByDate = new Map<string, number[]>();
  let rangeWorkouts: WorkoutSummary[];

  if (batchedSpo2 != null) {
    for (const d of evalDates) {
      const primaryEp = getPrimaryOvernightEpisode(sleepByDate.get(d) ?? []);
      if (primaryEp) {
        const win = getEpisodeWindow(primaryEp);
        overnightSpo2ByDate.set(d, sliceSpO2ByTimestampRange(batchedSpo2, win.startTime, win.endTime));
      }
    }
    rangeWorkouts = rawRangeWorkouts.map((w) =>
      summarizeWorkoutSpO2(w, sliceSpO2ByTimestampRange(batchedSpo2, w.startTime - 1800, w.endTime + 1800)),
    );
  } else {
    const overnightSpo2Entries = await Promise.all(
      evalDates.map(async (d): Promise<[string, number[]] | null> => {
        const primaryEp = getPrimaryOvernightEpisode(sleepByDate.get(d) ?? []);
        if (!primaryEp) return null;
        const win = getEpisodeWindow(primaryEp);
        const vals = await db.getSpO2SamplesByTimestampRange(win.startTime, win.endTime, userId);
        return [d, vals];
      }),
    );
    for (const entry of overnightSpo2Entries) {
      if (entry) overnightSpo2ByDate.set(entry[0], entry[1]);
    }
    rangeWorkouts = await Promise.all(
      rawRangeWorkouts.map(async (w) => {
        const windowVals = await db.getSpO2SamplesByTimestampRange(
          w.startTime - 1800,
          w.endTime + 1800,
          userId,
        );
        return summarizeWorkoutSpO2(w, windowVals);
      }),
    );
  }

  return computeTrends({
    clampedDays,
    endDate,
    todayInTz,
    nowHourInTz,
    evalDates,
    profile,
    sleepByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2ByDate,
    stressByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    rangeWorkouts,
  });
}
