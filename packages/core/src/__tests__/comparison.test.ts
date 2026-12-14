import { describe, expect, it } from 'vitest';
import {
  buildDailyOverview,
  buildDailyOverviewAsync,
  buildTrends,
  buildTrendsAsync,
  computePeriodComparison,
  DEFAULT_USER_PROFILE,
  shiftIsoDate,
  type AsyncPulseDataReader,
  type ComparisonDailyPoint,
  type PulseDataReader,
  type StoredSleepRow,
} from '../index.js';

function makePoint(date: string, overrides: Partial<ComparisonDailyPoint> = {}): ComparisonDailyPoint {
  return {
    date,
    recoveryScore: 76,
    hrvMs: 64,
    restingHrBpm: 52,
    sleepDurationMin: 430,
    spo2Avg: 97.2,
    steps: 7800,
    activeCalories: 540,
    strainPct: 50,
    rawTrimp: 55,
    stressAvg: 40,
    ...overrides,
  };
}

describe('Issue #36: Today vs. 7D Avg vs. 30D Avg Period Comparison', () => {
  it('excludes targetDate from 7D [D-7..D-1] and 30D [D-30..D-1] baselines and applies polarity & deadbands', () => {
    const targetDate = '2026-12-13';
    const dailyPoints: ComparisonDailyPoint[] = [];

    // 30 prior days: days D-30..D-8 have baseline A, days D-7..D-1 have baseline B
    for (let i = 30; i >= 1; i--) {
      const date = shiftIsoDate(targetDate, -i);
      const isRecent7 = i <= 7;
      dailyPoints.push(
        makePoint(date, {
          recoveryScore: isRecent7 ? 79 : 75,
          hrvMs: isRecent7 ? 64 : 62,
          restingHrBpm: isRecent7 ? 52 : 53,
          sleepDurationMin: isRecent7 ? 432 : 420,
          spo2Avg: 97.1,
          steps: isRecent7 ? 7900 : 7300,
          activeCalories: isRecent7 ? 580 : 520,
          strainPct: isRecent7 ? 54 : 48,
          stressAvg: isRecent7 ? 42 : 44,
        }),
      );
    }

    // Target date with extreme values that MUST NOT dilute 7D or 30D averages!
    dailyPoints.push(
      makePoint(targetDate, {
        recoveryScore: 88,
        hrvMs: 70,
        restingHrBpm: 49,
        sleepDurationMin: 460,
        spo2Avg: 96.8, // -0.3% is within 0.5% deadband -> neutral!
        steps: 4200, // in-progress today below baseline -> neutral!
        activeCalories: 310, // in-progress today below baseline -> neutral!
        strainPct: 22, // in-progress today below baseline -> neutral!
        stressAvg: 34, // lower stress is positive!
      }),
    );

    const res = computePeriodComparison({
      targetDate,
      isTargetToday: true,
      dailyPoints,
    });

    expect(res.days7d).toBe(7);
    expect(res.days30d).toBe(30);
    expect(res.excludedMetrics).toEqual([]);

    const byKey = new Map(res.rows.map((r) => [r.key, r]));

    // Recovery: today 88 vs 7D avg 79 (+9 positive), strictly unaffected by today's 88
    expect(byKey.get('recovery')?.w7).toEqual({ avg: 79, delta: 9, count: 7, sentiment: 'positive' });
    // RHR: lower is better -> 49 vs 52 (-3 positive)
    expect(byKey.get('rhr')?.w7).toEqual({ avg: 52, delta: -3, count: 7, sentiment: 'positive' });
    // SpO2: -0.3% within 0.5% deadband -> neutral
    expect(byKey.get('spo2')?.w7.sentiment).toBe('neutral');
    // Cumulative metrics on an in-progress today stay neutral when negative
    expect(byKey.get('steps')?.w7.sentiment).toBe('neutral');
    expect(byKey.get('activeCalories')?.w7.sentiment).toBe('neutral');
    expect(byKey.get('strain')?.w7.sentiment).toBe('neutral');
    // Stress: lower is better -> 34 vs 42 (-8 positive)
    expect(byKey.get('stress')?.w7.sentiment).toBe('positive');

    // On a completed past day (isTargetToday = false), low cumulative metrics DO show negative
    const pastRes = computePeriodComparison({
      targetDate,
      isTargetToday: false,
      dailyPoints,
    });
    const pastByKey = new Map(pastRes.rows.map((r) => [r.key, r]));
    expect(pastByKey.get('steps')?.w7.sentiment).toBe('negative');
    expect(pastByKey.get('activeCalories')?.w7.sentiment).toBe('negative');
    expect(pastByKey.get('strain')?.w7.sentiment).toBe('negative');
  });

  it('handles sparse/missing history and lists missing target-day metrics in excludedMetrics', () => {
    const targetDate = '2026-12-13';
    const res = computePeriodComparison({
      targetDate,
      isTargetToday: true,
      dailyPoints: [
        makePoint(targetDate, {
          recoveryScore: null,
          hrvMs: null,
          sleepDurationMin: 0,
          spo2Avg: null,
          stressAvg: null, // zero historical stress -> silently omitted, not in excludedMetrics
        }),
      ],
    });

    expect(res.days7d).toBe(0);
    expect(res.days30d).toBe(0);
    expect(res.excludedMetrics).toEqual(['recovery', 'hrv', 'sleep', 'spo2']);

    const rhrRow = res.rows.find((r) => r.key === 'rhr');
    expect(rhrRow).toBeDefined();
    expect(rhrRow?.w7).toEqual({ avg: null, delta: null, count: 0, sentiment: 'neutral' });
    expect(rhrRow?.w30).toEqual({ avg: null, delta: null, count: 0, sentiment: 'neutral' });
  });

  it('produces identical 30D periodComparison on 7D & 30D trends and wires hourlyStepsSeries across sync & async builders', async () => {
    const endDate = '2026-12-13';
    const sleepRows: StoredSleepRow[] = [];
    const rhrMap = new Map<string, number>();
    const spo2Map = new Map<string, number[]>();
    const stepsMap = new Map<string, number>();
    const hourlyStepsMap = new Map<string, Array<{ ts: number; steps: number }>>();

    const endDayStart = Math.floor(Date.UTC(2026, 11, 13, 0, 0, 0) / 1000) - 8 * 3600;
    for (let i = 35; i >= 0; i--) {
      const d = shiftIsoDate(endDate, -i);
      const wakeTs = endDayStart - i * 86400 + 7 * 3600;
      sleepRows.push({
        startTime: wakeTs - 440 * 60,
        endTime: wakeTs,
        date: d,
        durationMin: 440,
        deepMin: 95,
        lightMin: 240,
        remMin: 90,
        awakeMin: 15,
        efficiency: 96,
        stages: [],
        avgHrvMs: 60 + (i % 5),
        minHrvMs: 48,
        maxHrvMs: 76,
        hrvAnalysisTimeSec: wakeTs,
        avgHr: 52,
      });
      rhrMap.set(d, 51 + (i % 3));
      spo2Map.set(d, [97, 98, 97]);
      stepsMap.set(d, 8000 + (i === 0 ? 1200 : 0));
    }
    hourlyStepsMap.set(endDate, [
      { ts: endDayStart + 7 * 3600, steps: 4200 },
      { ts: endDayStart + 12 * 3600, steps: 2100 },
      { ts: endDayStart + 18 * 3600, steps: 2900 },
    ]);

    const syncDb: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE }),
      getSleepSessionsByDateRange: (s, e) => sleepRows.filter((r) => r.date >= s && r.date <= e),
      getRestingHrRange: (s, e) => {
        const out = new Map<string, number>();
        for (const [k, v] of rhrMap) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getHeartRateByDateRange: () => new Map(),
      getSpO2ByDateRange: (s, e) => {
        const out = new Map<string, number[]>();
        for (const [k, v] of spo2Map) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: (s, e) => {
        const out = new Map<string, number>();
        for (const [k, v] of stepsMap) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getHourlyStepsByDateRange: (s, e) => {
        const out = new Map<string, Array<{ ts: number; steps: number }>>();
        for (const [k, v] of hourlyStepsMap) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: () => [],
    };

    const asyncDb: AsyncPulseDataReader = {
      getUserProfile: async () => syncDb.getUserProfile(),
      getSleepSessionsByDateRange: async (s, e) => syncDb.getSleepSessionsByDateRange(s, e),
      getRestingHrRange: async (s, e) => syncDb.getRestingHrRange(s, e),
      getHeartRateByDateRange: async (s, e) => syncDb.getHeartRateByDateRange(s, e),
      getSpO2ByDateRange: async (s, e) => syncDb.getSpO2ByDateRange(s, e),
      getSpO2SamplesByTimestampRange: async (s, e) => syncDb.getSpO2SamplesByTimestampRange(s, e),
      getStepsByDateRange: async (s, e) => syncDb.getStepsByDateRange(s, e),
      getHourlyStepsByDateRange: async (s, e) => syncDb.getHourlyStepsByDateRange!(s, e),
      getCaloriesByDateRange: async (s, e) => syncDb.getCaloriesByDateRange(s, e),
      getWorkoutsByDateRange: async (s, e) => syncDb.getWorkoutsByDateRange(s, e),
    };

    const overviewSync = buildDailyOverview(syncDb, endDate, 'Asia/Taipei');
    const overviewAsync = await buildDailyOverviewAsync(asyncDb, endDate, 'Asia/Taipei');
    expect(overviewSync).toEqual(overviewAsync);
    expect(overviewSync.hourlyStepsSeries).toHaveLength(3);

    const trends7Sync = buildTrends(syncDb, 7, endDate, 'default', 'Asia/Taipei');
    const trends7Async = await buildTrendsAsync(asyncDb, 7, endDate, 'default', 'Asia/Taipei');
    const trends30Sync = buildTrends(syncDb, 30, endDate, 'default', 'Asia/Taipei');

    expect(trends7Sync).toEqual(trends7Async);
    expect(trends7Sync.points).toHaveLength(7);
    expect(trends30Sync.points).toHaveLength(30);
    // 30D baseline comparison MUST be identical even when viewing 7D Trends!
    expect(trends7Sync.periodComparison).toEqual(trends30Sync.periodComparison);
    expect(trends7Sync.periodComparison.days7d).toBe(7);
    expect(trends7Sync.periodComparison.days30d).toBe(30);
    expect(trends7Sync.periodComparison.rows.some((r) => r.key === 'spo2')).toBe(true);
  });
});
