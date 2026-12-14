import type { StressSample } from '../domain/types.js';
import {
  type AsyncPulseDataReader,
  DEFAULT_USER_ID,
  type PulseDataReader,
} from '../storage/types.js';
import { buildDateList, shiftIsoDate } from '../time/index.js';
import {
  attachWorkoutVo2Estimates,
  averageSpo2,
  buildPrimaryOvernightMap,
  collectDailyTzOffsets,
  type DailyOverview,
  type DailySnapshot,
  dedupeWorkoutRows,
  downsampleHr,
  extractEpisodeTzOffsetMin,
  extractHrvFromPrimaryEpisode,
  extractOvernightBreathRate,
  extractSleepIntervalsForDate,
  findMissingRhrDateSpans,
  getEpisodeWindow,
  groupSleepRowsByDate,
  isPartialDayForHr,
  meanValidRhr,
  medianRecoverySpo2,
  mergeEpisodeStages,
  resolveActiveCalories,
  resolveRestingHr,
  summarizeWorkoutSpO2,
  type WorkoutSummary,
} from './dashboardHelpers.js';
import { calculateBmrKcal } from './energy.js';
import { calculateCardioFitness } from './fitness.js';
import { calculateHealthMonitor } from './healthMonitor.js';
import {
  assembleDailySpo2FromBatch,
  mergeMissingHrMaps,
  planDailyQueryWindow,
} from './queryPlanner.js';
import { calculateRecovery } from './recovery.js';
import {
  calculateOvernightHrDip,
  calculateSleepAnalysis,
  calculateSleepRegularity,
  evaluateBreathStatus,
  type SleepAnalysisResult,
} from './sleep.js';
import { calculateDailyStrain } from './strain.js';
import { calculateDailyStress, downsampleStress } from './stress.js';
import {
  calculateTargetStrain,
  calculateTrainingLoad,
  type DailyLoadEntry,
  TRAINING_LOAD_EWMA_DAYS,
} from './trainingLoad.js';
import { calculateTravelStatus } from './travel.js';

export function computeDailyOverview(snapshot: DailySnapshot): DailyOverview {
  const {
    effectiveDate,
    timeZone,
    todayInTz,
    nowHourInTz,
    profile,
    sleepRows,
    sleepByDate,
    primaryEpisodeByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    baselineOvernightSpo2ByDate,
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
    primaryEpisodeByDate,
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
    const primaryEp = primaryEpisodeByDate.get(date);
    const hrv = extractHrvFromPrimaryEpisode(primaryEp).avg;
    if (hrv != null) baselineHrvValues.push(hrv);
    const breath = extractOvernightBreathRate(primaryEp);
    if (breath != null) baselineBreathRates.push(breath);
    const daySpo2Samples =
      baselineOvernightSpo2ByDate != null
        ? (baselineOvernightSpo2ByDate.get(date) ?? [])
        : (spo2Map.get(date) ?? []);
    const daySpo2Med = medianRecoverySpo2(daySpo2Samples);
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
  const primaryEpisode = primaryEpisodeByDate.get(effectiveDate) ?? null;
  const todayHrv = extractHrvFromPrimaryEpisode(primaryEpisode);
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
    const ep = primaryEpisodeByDate.get(d);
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
    steps: todaySteps,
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

export function buildDailyOverview(
  db: PulseDataReader,
  targetDate: string,
  timeZone: string,
  userId = DEFAULT_USER_ID,
): DailyOverview {
  const win = planDailyQueryWindow(targetDate, timeZone);
  const profile = db.getUserProfile(userId);

  const sleepRows = db.getSleepSessionsByDateRange(win.sleepFetchStart, win.sleepFetchEnd, userId);
  const rhrMap = db.getRestingHrRange(win.baselineStart, win.effectiveDate, userId);
  const hrByDate = db.getHeartRateByDateRange(win.loadStart, win.effectiveDate, userId);
  const spo2Map = db.getSpO2ByDateRange(win.baselineStart, win.effectiveDate, userId);
  const stressMap =
    db.getStressByDateRange?.(win.effectiveDate, win.effectiveDate, userId) ??
    new Map<string, StressSample[]>();
  const stepsMap = db.getStepsByDateRange(win.effectiveDate, win.effectiveDate, userId);
  const hourlyStepsMap =
    db.getHourlyStepsByDateRange?.(win.effectiveDate, win.effectiveDate, userId) ??
    new Map<string, Array<{ ts: number; steps: number }>>();
  const caloriesMap = db.getCaloriesByDateRange(win.effectiveDate, win.effectiveDate, userId);
  const allRecentWorkouts = dedupeWorkoutRows(
    db.getWorkoutsByDateRange(win.baselineStart, win.effectiveDate, userId),
  );

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const primaryEpisodeByDate = buildPrimaryOvernightMap(sleepByDate);
  const missingRhrSpans = findMissingRhrDateSpans(
    win.baselineDates,
    win.loadStart,
    rhrMap,
    sleepByDate,
  );
  mergeMissingHrMaps(
    hrByDate,
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );

  const primaryOvernightEp = primaryEpisodeByDate.get(win.effectiveDate);
  const overnightWindow = primaryOvernightEp ? getEpisodeWindow(primaryOvernightEp) : null;
  const rawTodayWorkouts = allRecentWorkouts.filter((w) => w.date === win.effectiveDate);

  let overnightSpo2Vals: number[];
  let baselineOvernightSpo2ByDate: Map<string, number[]> | undefined;
  let todayWorkouts: WorkoutSummary[];
  if (db.getSpO2SamplesWithTimestampsByDateRange) {
    const batchedSpo2 = db.getSpO2SamplesWithTimestampsByDateRange(
      win.spo2BatchStart,
      win.spo2BatchEnd,
      userId,
    );
    ({ overnightSpo2Vals, baselineOvernightSpo2ByDate, todayWorkouts } = assembleDailySpo2FromBatch(
      batchedSpo2,
      overnightWindow,
      win.baselineDates,
      primaryEpisodeByDate,
      rawTodayWorkouts,
    ));
  } else {
    overnightSpo2Vals = overnightWindow
      ? db.getSpO2SamplesByTimestampRange(overnightWindow.startTime, overnightWindow.endTime, userId)
      : [];
    todayWorkouts = rawTodayWorkouts.map((w) =>
      summarizeWorkoutSpO2(
        w,
        db.getSpO2SamplesByTimestampRange(w.startTime - 1800, w.endTime + 1800, userId),
      ),
    );
  }

  // Scope sleepRows for hasRecentHrv strictly to [baselineStart, effectiveDate]
  const baselineSleepRows = sleepRows.filter(
    (s) => s.date >= win.baselineStart && s.date <= win.effectiveDate,
  );

  return computeDailyOverview({
    effectiveDate: win.effectiveDate,
    timeZone,
    todayInTz: win.todayInTz,
    nowHourInTz: win.nowHourInTz,
    profile,
    sleepRows: baselineSleepRows,
    sleepByDate,
    primaryEpisodeByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    baselineOvernightSpo2ByDate,
    todayStressSamples: stressMap.get(win.effectiveDate) ?? [],
    stepsMap,
    todayHourlySteps: hourlyStepsMap.get(win.effectiveDate) ?? [],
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
  const win = planDailyQueryWindow(targetDate, timeZone);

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
    db.getSleepSessionsByDateRange(win.sleepFetchStart, win.sleepFetchEnd, userId),
    db.getRestingHrRange(win.baselineStart, win.effectiveDate, userId),
    db.getHeartRateByDateRange(win.loadStart, win.effectiveDate, userId),
    db.getSpO2ByDateRange(win.baselineStart, win.effectiveDate, userId),
    db.getStressByDateRange
      ? db.getStressByDateRange(win.effectiveDate, win.effectiveDate, userId)
      : Promise.resolve(new Map<string, StressSample[]>()),
    db.getStepsByDateRange(win.effectiveDate, win.effectiveDate, userId),
    db.getHourlyStepsByDateRange
      ? db.getHourlyStepsByDateRange(win.effectiveDate, win.effectiveDate, userId)
      : Promise.resolve(new Map<string, Array<{ ts: number; steps: number }>>()),
    db.getCaloriesByDateRange(win.effectiveDate, win.effectiveDate, userId),
    db.getWorkoutsByDateRange(win.baselineStart, win.effectiveDate, userId),
  ]);
  const allRecentWorkouts = dedupeWorkoutRows(rawAllRecentWorkouts);

  const sleepByDate = groupSleepRowsByDate(sleepRows);
  const primaryEpisodeByDate = buildPrimaryOvernightMap(sleepByDate);
  const missingRhrSpans = findMissingRhrDateSpans(
    win.baselineDates,
    win.loadStart,
    rhrMap,
    sleepByDate,
  );
  const extraHrMaps = await Promise.all(
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );
  mergeMissingHrMaps(hrByDate, extraHrMaps);

  const primaryOvernightEp = primaryEpisodeByDate.get(win.effectiveDate);
  const overnightWindow = primaryOvernightEp ? getEpisodeWindow(primaryOvernightEp) : null;
  const rawTodayWorkouts = allRecentWorkouts.filter((w) => w.date === win.effectiveDate);

  let overnightSpo2Vals: number[];
  let baselineOvernightSpo2ByDate: Map<string, number[]> | undefined;
  let todayWorkouts: WorkoutSummary[];
  if (db.getSpO2SamplesWithTimestampsByDateRange) {
    const batchedSpo2 = await db.getSpO2SamplesWithTimestampsByDateRange(
      win.spo2BatchStart,
      win.spo2BatchEnd,
      userId,
    );
    ({ overnightSpo2Vals, baselineOvernightSpo2ByDate, todayWorkouts } = assembleDailySpo2FromBatch(
      batchedSpo2,
      overnightWindow,
      win.baselineDates,
      primaryEpisodeByDate,
      rawTodayWorkouts,
    ));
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

  const baselineSleepRows = sleepRows.filter(
    (s) => s.date >= win.baselineStart && s.date <= win.effectiveDate,
  );

  return computeDailyOverview({
    effectiveDate: win.effectiveDate,
    timeZone,
    todayInTz: win.todayInTz,
    nowHourInTz: win.nowHourInTz,
    profile,
    sleepRows: baselineSleepRows,
    sleepByDate,
    primaryEpisodeByDate,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    baselineOvernightSpo2ByDate,
    todayStressSamples: stressMap.get(win.effectiveDate) ?? [],
    stepsMap,
    todayHourlySteps: hourlyStepsMap.get(win.effectiveDate) ?? [],
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  });
}
