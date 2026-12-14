import type { HeartRateSample, SpO2Sample } from '../domain/types.js';
import type { StoredSleepRow, StoredWorkoutRow } from '../storage/types.js';
import {
  buildDateList,
  formatDateInTz,
  getLocalHourInTz,
  shiftIsoDate,
} from '../time/index.js';
import {
  getEpisodeWindow,
  sliceSpO2ByTimestampRange,
  summarizeWorkoutSpO2,
  type WorkoutSummary,
} from './dashboardHelpers.js';
import { TRAINING_LOAD_EWMA_DAYS } from './trainingLoad.js';

export interface DailyQueryWindow {
  todayInTz: string;
  nowHourInTz: number;
  effectiveDate: string;
  baselineStart: string;
  baselineDates: string[];
  sleepFetchStart: string;
  sleepFetchEnd: string;
  loadStart: string;
  spo2BatchStart: string;
  spo2BatchEnd: string;
}

export interface TrendsQueryWindow {
  clampedDays: number;
  todayInTz: string;
  nowHourInTz: number;
  dates: string[];
  evalDates: string[];
  fetchStart: string;
  sleepFetchStart: string;
  sleepFetchEnd: string;
  loadStart: string;
  hrFetchStart: string;
  allBaselineDates: string[];
  spo2BatchStart: string;
  spo2BatchEnd: string;
}

export function planDailyQueryWindow(
  targetDate: string,
  timeZone: string,
  nowSec = Math.floor(Date.now() / 1000),
): DailyQueryWindow {
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);
  const effectiveDate = targetDate || todayInTz;
  const baselineStart = shiftIsoDate(effectiveDate, -60);
  const baselineDates = buildDateList(shiftIsoDate(effectiveDate, -1), 60);
  const sleepFetchStart = shiftIsoDate(baselineStart, -1);
  const sleepFetchEnd = shiftIsoDate(effectiveDate, 1);
  const loadStart = shiftIsoDate(effectiveDate, -(TRAINING_LOAD_EWMA_DAYS - 1));
  return {
    todayInTz,
    nowHourInTz,
    effectiveDate,
    baselineStart,
    baselineDates,
    sleepFetchStart,
    sleepFetchEnd,
    loadStart,
    spo2BatchStart: shiftIsoDate(baselineStart, -1),
    spo2BatchEnd: shiftIsoDate(effectiveDate, 1),
  };
}

export function planTrendsQueryWindow(
  days: number,
  endDate: string,
  timeZone: string,
  nowSec = Math.floor(Date.now() / 1000),
): TrendsQueryWindow {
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
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);
  return {
    clampedDays,
    todayInTz,
    nowHourInTz,
    dates,
    evalDates,
    fetchStart,
    sleepFetchStart,
    sleepFetchEnd,
    loadStart,
    hrFetchStart,
    allBaselineDates: buildDateList(endDate, evalDates.length + 60),
    spo2BatchStart: shiftIsoDate(evalDates[0], -1),
    spo2BatchEnd: shiftIsoDate(endDate, 1),
  };
}

export function mergeMissingHrMaps(
  hrByDate: Map<string, HeartRateSample[]>,
  extraMaps: Map<string, HeartRateSample[]>[],
): void {
  for (const extraHr of extraMaps) {
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }
}

export function assembleDailySpo2FromBatch(
  batchedSpo2: SpO2Sample[],
  overnightWindow: { startTime: number; endTime: number } | null,
  baselineDates: string[],
  primaryEpisodeByDate: Map<string, StoredSleepRow[]>,
  rawTodayWorkouts: StoredWorkoutRow[],
): {
  overnightSpo2Vals: number[];
  baselineOvernightSpo2ByDate: Map<string, number[]>;
  todayWorkouts: WorkoutSummary[];
} {
  const overnightSpo2Vals = overnightWindow
    ? sliceSpO2ByTimestampRange(batchedSpo2, overnightWindow.startTime, overnightWindow.endTime)
    : [];
  const baselineOvernightSpo2ByDate = new Map<string, number[]>();
  for (const d of baselineDates) {
    const ep = primaryEpisodeByDate.get(d);
    if (ep) {
      const win = getEpisodeWindow(ep);
      baselineOvernightSpo2ByDate.set(
        d,
        sliceSpO2ByTimestampRange(batchedSpo2, win.startTime, win.endTime),
      );
    }
  }
  const todayWorkouts = rawTodayWorkouts.map((w) =>
    summarizeWorkoutSpO2(
      w,
      sliceSpO2ByTimestampRange(batchedSpo2, w.startTime - 1800, w.endTime + 1800),
    ),
  );
  return { overnightSpo2Vals, baselineOvernightSpo2ByDate, todayWorkouts };
}

export function assembleTrendsSpo2FromBatch(
  batchedSpo2: SpO2Sample[],
  evalDates: string[],
  primaryEpisodeByDate: Map<string, StoredSleepRow[]>,
  rawRangeWorkouts: StoredWorkoutRow[],
): {
  overnightSpo2ByDate: Map<string, number[]>;
  rangeWorkouts: WorkoutSummary[];
} {
  const overnightSpo2ByDate = new Map<string, number[]>();
  for (const d of evalDates) {
    const primaryEp = primaryEpisodeByDate.get(d);
    if (primaryEp) {
      const win = getEpisodeWindow(primaryEp);
      overnightSpo2ByDate.set(
        d,
        sliceSpO2ByTimestampRange(batchedSpo2, win.startTime, win.endTime),
      );
    }
  }
  const rangeWorkouts = rawRangeWorkouts.map((w) =>
    summarizeWorkoutSpO2(
      w,
      sliceSpO2ByTimestampRange(batchedSpo2, w.startTime - 1800, w.endTime + 1800),
    ),
  );
  return { overnightSpo2ByDate, rangeWorkouts };
}
