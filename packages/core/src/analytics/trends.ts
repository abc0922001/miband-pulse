import type { StressSample } from '../domain/types.js';
import {
  type AsyncPulseDataReader,
  DEFAULT_USER_ID,
  type PulseDataReader,
  type StoredWorkoutRow,
} from '../storage/types.js';
import { buildDateList, shiftIsoDate } from '../time/index.js';
import { computePeriodComparison } from './comparison.js';
import {
  attachWorkoutVo2Estimates,
  averageSpo2,
  buildPrimaryOvernightMap,
  collectDailyTzOffsets,
  dedupeWorkoutRows,
  extractHrvFromPrimaryEpisode,
  extractSleepIntervalsForDate,
  findMissingRhrDateSpans,
  getEpisodeWindow,
  groupSleepRowsByDate,
  isPartialDayForHr,
  meanValidRhr,
  medianRecoverySpo2,
  resolveActiveCalories,
  resolveRestingHr,
  summarizeWorkoutSpO2,
  type TrendPoint,
  type TrendsResponse,
  type TrendsSnapshot,
  type WorkoutSummary,
} from './dashboardHelpers.js';
import { calculateBmrKcal } from './energy.js';
import { calculateCardioFitness } from './fitness.js';
import {
  assembleTrendsSpo2FromBatch,
  mergeMissingHrMaps,
  planTrendsQueryWindow,
} from './queryPlanner.js';
import { calculateHrvStatus, calculateRecovery, computeStats } from './recovery.js';
import { calculateSleepAnalysis } from './sleep.js';
import { calculateDailyStrain } from './strain.js';
import { calculateDailyStress, calculateStressHrvCorrelation } from './stress.js';
import {
  calculateTrainingLoad,
  type DailyLoadEntry,
  TRAINING_LOAD_EWMA_DAYS,
} from './trainingLoad.js';
import { calculateTravelStatus } from './travel.js';

export function computeTrends(snapshot: TrendsSnapshot): TrendsResponse {
  const {
    clampedDays,
    endDate,
    todayInTz,
    nowHourInTz,
    evalDates,
    profile,
    sleepByDate,
    primaryEpisodeByDate,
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
  const allDailyTzOffsets = collectDailyTzOffsets(
    allDatesInFetch,
    sleepByDate,
    primaryEpisodeByDate,
    allWorkouts,
  );
  const dailyHrv = new Map<string, number>();
  const dailyRhr = new Map<string, number>();
  for (const d of allDatesInFetch) {
    const sess = sleepByDate.get(d) ?? [];
    const hrv = extractHrvFromPrimaryEpisode(primaryEpisodeByDate.get(d)).avg;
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
    const stats = computeStats(vals, 2.5);
    return stats
      ? Math.round(stats.mean * 10) / 10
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
          restingHrBaseline: recovery.rhrBaseline?.mean ?? restingHrBpm,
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
    // Prefer overnight sleep-window SpO2 (matching TodayView), falling back to calendar day readings.
    const spo2Avg =
      overnightSpo2.length > 0 ? averageSpo2(overnightSpo2) : averageSpo2(daySpo2Vals);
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

  // Anchor HRV/RHR baseline summary strictly to the prior 60 days [endDate-60 .. endDate-1]
  // using the exact same MAD-Winsorized computeStats math as recovery.ts & hrvStatus, so
  // baselines match Today 100% and never jump when toggling 7D / 30D / 60D.
  const hrvBaselinePrior60d: number[] = [];
  const hrvRecent7d: number[] = [];
  const rhrBaselinePrior60d: number[] = [];
  const recent7dStart = shiftIsoDate(endDate, -6);
  for (const [bd, val] of dailyHrv.entries()) {
    if (bd >= fitnessWindowStart && bd < endDate) hrvBaselinePrior60d.push(val);
    if (bd >= recent7dStart && bd <= endDate) hrvRecent7d.push(val);
  }
  for (const [bd, val] of dailyRhr.entries()) {
    if (bd >= fitnessWindowStart && bd < endDate) rhrBaselinePrior60d.push(val);
  }
  const effectiveHrvBase = (hrvBaselinePrior60d.length > 0 ? hrvBaselinePrior60d : hrvList).filter(
    (v) => Number.isFinite(v) && v >= 5 && v <= 300,
  );
  const effectiveRhrBase = (rhrBaselinePrior60d.length > 0 ? rhrBaselinePrior60d : rhrList).filter(
    (v) => Number.isFinite(v) && v >= 30 && v <= 130,
  );
  const lnHrvStats = computeStats(
    effectiveHrvBase.map((v) => Math.log(v)),
    0.12,
  );
  const rawHrvStats = computeStats(effectiveHrvBase, 5);
  const rhrStats = computeStats(effectiveRhrBase, 2.5);
  const hrvBaselineMean = lnHrvStats ? Math.round(Math.exp(lnHrvStats.mean) * 10) / 10 : null;
  const hrvBaselineStd =
    rawHrvStats && effectiveHrvBase.length >= 2 ? Math.round(rawHrvStats.std * 10) / 10 : null;
  const rhrBaselineMean = rhrStats ? Math.round(rhrStats.mean * 10) / 10 : null;
  const rhrBaselineStd =
    rhrStats && effectiveRhrBase.length >= 2 ? Math.round(rhrStats.std * 10) / 10 : null;
  const hrvStatus =
    hrvBaselinePrior60d.length > 0 || hrvRecent7d.length > 0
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
    hrvBaselineStd,
    hrvStatus,
    rhrBaselineMean,
    rhrBaselineStd,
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

export function buildTrends(
  db: PulseDataReader,
  days: number,
  endDate: string,
  userId = DEFAULT_USER_ID,
  timeZone = 'Asia/Taipei',
): TrendsResponse {
  const win = planTrendsQueryWindow(days, endDate, timeZone);
  const profile = db.getUserProfile(userId);

  const sleepRows = db.getSleepSessionsByDateRange(win.sleepFetchStart, win.sleepFetchEnd, userId);
  const rhrMap = db.getRestingHrRange(win.fetchStart, endDate, userId);
  const hrByDate = db.getHeartRateByDateRange(win.hrFetchStart, endDate, userId);
  const spo2Map = db.getSpO2ByDateRange(win.evalDates[0], endDate, userId);
  const stressByDate =
    db.getStressByDateRange?.(win.evalDates[0], endDate, userId) ??
    new Map<string, StressSample[]>();
  const stepsMap = db.getStepsByDateRange(win.evalDates[0], endDate, userId);
  const caloriesMap = db.getCaloriesByDateRange(win.evalDates[0], endDate, userId);
  const allWorkouts = dedupeWorkoutRows(db.getWorkoutsByDateRange(win.fetchStart, endDate, userId));

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const primaryEpisodeByDate = buildPrimaryOvernightMap(sleepByDate);
  const missingRhrSpans = findMissingRhrDateSpans(
    win.allBaselineDates,
    win.hrFetchStart,
    rhrMap,
    sleepByDate,
  );
  mergeMissingHrMaps(
    hrByDate,
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );

  const rawRangeWorkouts = allWorkouts.filter((w) => w.date >= win.dates[0] && w.date <= endDate);
  let overnightSpo2ByDate: Map<string, number[]>;
  let rangeWorkouts: WorkoutSummary[];

  if (db.getSpO2SamplesWithTimestampsByDateRange) {
    const batchedSpo2 = db.getSpO2SamplesWithTimestampsByDateRange(
      win.spo2BatchStart,
      win.spo2BatchEnd,
      userId,
    );
    ({ overnightSpo2ByDate, rangeWorkouts } = assembleTrendsSpo2FromBatch(
      batchedSpo2,
      win.evalDates,
      primaryEpisodeByDate,
      rawRangeWorkouts,
    ));
  } else {
    overnightSpo2ByDate = new Map<string, number[]>();
    for (const d of win.evalDates) {
      const primaryEp = primaryEpisodeByDate.get(d);
      if (primaryEp) {
        const epWin = getEpisodeWindow(primaryEp);
        overnightSpo2ByDate.set(
          d,
          db.getSpO2SamplesByTimestampRange(epWin.startTime, epWin.endTime, userId),
        );
      }
    }
    rangeWorkouts = rawRangeWorkouts.map((w) =>
      summarizeWorkoutSpO2(
        w,
        db.getSpO2SamplesByTimestampRange(w.startTime - 1800, w.endTime + 1800, userId),
      ),
    );
  }

  return computeTrends({
    clampedDays: win.clampedDays,
    endDate,
    todayInTz: win.todayInTz,
    nowHourInTz: win.nowHourInTz,
    evalDates: win.evalDates,
    profile,
    sleepByDate,
    primaryEpisodeByDate,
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
  const win = planTrendsQueryWindow(days, endDate, timeZone);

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
    db.getSleepSessionsByDateRange(win.sleepFetchStart, win.sleepFetchEnd, userId),
    db.getRestingHrRange(win.fetchStart, endDate, userId),
    db.getHeartRateByDateRange(win.hrFetchStart, endDate, userId),
    db.getSpO2ByDateRange(win.evalDates[0], endDate, userId),
    db.getStressByDateRange
      ? db.getStressByDateRange(win.evalDates[0], endDate, userId)
      : Promise.resolve(new Map<string, StressSample[]>()),
    db.getStepsByDateRange(win.evalDates[0], endDate, userId),
    db.getCaloriesByDateRange(win.evalDates[0], endDate, userId),
    db.getWorkoutsByDateRange(win.fetchStart, endDate, userId),
    db.getSpO2SamplesWithTimestampsByDateRange
      ? db.getSpO2SamplesWithTimestampsByDateRange(win.spo2BatchStart, win.spo2BatchEnd, userId)
      : Promise.resolve(null),
  ]);
  const allWorkouts = dedupeWorkoutRows(rawAllWorkouts);

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const primaryEpisodeByDate = buildPrimaryOvernightMap(sleepByDate);
  const missingRhrSpans = findMissingRhrDateSpans(
    win.allBaselineDates,
    win.hrFetchStart,
    rhrMap,
    sleepByDate,
  );
  const extraHrMaps = await Promise.all(
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );
  mergeMissingHrMaps(hrByDate, extraHrMaps);

  const rawRangeWorkouts = allWorkouts.filter((w) => w.date >= win.dates[0] && w.date <= endDate);
  let overnightSpo2ByDate: Map<string, number[]>;
  let rangeWorkouts: WorkoutSummary[];

  if (batchedSpo2 != null) {
    ({ overnightSpo2ByDate, rangeWorkouts } = assembleTrendsSpo2FromBatch(
      batchedSpo2,
      win.evalDates,
      primaryEpisodeByDate,
      rawRangeWorkouts,
    ));
  } else {
    overnightSpo2ByDate = new Map<string, number[]>();
    const overnightSpo2Entries = await Promise.all(
      win.evalDates.map(async (d): Promise<[string, number[]] | null> => {
        const primaryEp = primaryEpisodeByDate.get(d);
        if (!primaryEp) return null;
        const epWin = getEpisodeWindow(primaryEp);
        const vals = await db.getSpO2SamplesByTimestampRange(epWin.startTime, epWin.endTime, userId);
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
    clampedDays: win.clampedDays,
    endDate,
    todayInTz: win.todayInTz,
    nowHourInTz: win.nowHourInTz,
    evalDates: win.evalDates,
    profile,
    sleepByDate,
    primaryEpisodeByDate,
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
