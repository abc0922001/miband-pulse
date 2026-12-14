import { describe, expect, it } from 'vitest';
import {
  buildDailyOverview,
  buildTrends,
  calculateOvernightHrDip,
  DEFAULT_USER_PROFILE,
  HeartRateSample,
  PulseDataReader,
  SpO2Sample,
  StoredSleepRow,
  StoredWorkoutRow,
} from '../index.js';

function shiftIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function makeSleepRow(date: string, hrv: number, startSec: number, endSec: number): StoredSleepRow {
  const durMin = Math.round((endSec - startSec) / 60);
  return {
    date,
    startTime: startSec,
    endTime: endSec,
    durationMin: durMin,
    deepMin: Math.round(durMin * 0.22),
    lightMin: Math.round(durMin * 0.56),
    remMin: Math.round(durMin * 0.22),
    awakeMin: 8,
    efficiency: 92,
    stages: [],
    avgHrvMs: hrv,
    minHrvMs: hrv - 10,
    maxHrvMs: hrv + 12,
    hrvAnalysisTimeSec: startSec + 3600,
    avgHr: 54,
    inBedStartTs: startSec - 600,
    inBedEndTs: endSec + 300,
    breathRate: 14.5,
    breathQuality: 90,
    tzOffsetMin: 480,
  };
}

describe('Phase 1 correctness & parity regressions', () => {
  it('keeps Today and Trends spo2Avg, 60-day HRV/RHR baselines, and VO2 max 100% aligned even with outliers and daytime SpO2', () => {
    const targetDate = '2026-06-15';
    const tz = 'Asia/Taipei';
    const sleepRows: StoredSleepRow[] = [];
    const rhrMap = new Map<string, number>();
    const spo2Map = new Map<string, number[]>();
    const timestampedSpo2: SpO2Sample[] = [];
    const workouts: StoredWorkoutRow[] = [];

    // 14 prior baseline days + targetDate (15 days total)
    for (let offset = -14; offset <= 0; offset++) {
      const d = shiftIso(targetDate, offset);
      const wakeTs = Math.floor(Date.parse(`${d}T07:00:00+08:00`) / 1000);
      const sleepStart = wakeTs - 7.5 * 3600;
      // Inject a massive single-night fever outlier on offset = -5 so Winsorization matters
      const hrv = offset === 0 ? 74 : offset === -5 ? 18 : 60 + (offset % 3);
      const rhr = offset === 0 ? 52 : offset === -5 ? 92 : 55;
      sleepRows.push(makeSleepRow(d, hrv, sleepStart, wakeTs));
      rhrMap.set(d, rhr);

      // Overnight SpO2 is 95% on target night (vs 98% baseline nights), while daytime readings are 100%
      const nightVal = offset === 0 ? 95 : 98;
      const dayVal = 100;
      spo2Map.set(d, [nightVal, nightVal, nightVal, dayVal, dayVal, dayVal]);
      for (let k = 0; k < 4; k++) {
        timestampedSpo2.push({ timestamp: sleepStart + 1800 + k * 1800, value: nightVal });
      }
      for (let k = 0; k < 4; k++) {
        timestampedSpo2.push({ timestamp: wakeTs + 5 * 3600 + k * 1800, value: dayVal });
      }
    }

    // Add a qualifying outdoor run so Cardio Fitness (VO2 max) uses restingHrBaseline
    const runStart = Math.floor(Date.parse('2026-06-12T18:00:00+08:00') / 1000);
    workouts.push({
      date: '2026-06-12',
      startTime: runStart,
      endTime: runStart + 2400,
      sportKey: 'outdoor_running',
      category: 'running',
      sportType: 1,
      durationSec: 2400,
      distanceM: 6500,
      calories: 420,
      avgHr: 152,
      maxHr: 168,
      minHr: 118,
      avgPaceSecPerKm: 369,
      maxSpeedKmh: 12.5,
      steps: 6800,
      avgCadence: 170,
      zonesSec: { warmup: 120, fatBurn: 300, aerobic: 1500, anaerobic: 480, extreme: 0 },
      elevationGainM: 12,
      elevationLossM: 10,
      tzOffsetMin: 480,
    });

    timestampedSpo2.sort((a, b) => a.timestamp - b.timestamp);

    const reader: PulseDataReader = {
      getHeartRateByDateRange: () => new Map(),
      getRestingHrRange: (s, e) => {
        const out = new Map<string, number>();
        for (const [k, v] of rhrMap) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSleepSessionsByDateRange: (s, e) => sleepRows.filter((r) => r.date >= s && r.date <= e),
      getSpO2ByDateRange: (s, e) => {
        const out = new Map<string, number[]>();
        for (const [k, v] of spo2Map) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSpO2SamplesByTimestampRange: (s, e) =>
        timestampedSpo2.filter((p) => p.timestamp >= s && p.timestamp <= e).map((p) => p.value),
      getSpO2SamplesWithTimestampsByDateRange: () => timestampedSpo2,
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: (s, e) => workouts.filter((w) => w.date >= s && w.date <= e),
      getUserProfile: () => DEFAULT_USER_PROFILE,
    };

    const today = buildDailyOverview(reader, targetDate, tz, 'default');
    const trends = buildTrends(reader, 14, targetDate, 'default', tz);
    const trendToday = trends.points[trends.points.length - 1];

    // 1. Today vs Trends spo2Avg must BOTH prefer overnight (95%) instead of daytime-mixed (97.5%)
    expect(today.spo2Avg).toBe(95);
    expect(trendToday.spo2Avg).toBe(95);

    // 2. Today vs Trends 60-day HRV & RHR baselines must be 100% identical (prior 60d + MAD Winsorized)
    expect(trends.hrvBaselineMean).toBe(today.recovery.hrvBaseline?.mean);
    expect(trends.hrvBaselineStd).toBe(today.recovery.hrvBaseline?.std);
    expect(trends.rhrBaselineMean).toBe(today.recovery.rhrBaseline?.mean);
    expect(trends.rhrBaselineStd).toBe(today.recovery.rhrBaseline?.std);

    // 3. Today vs Trends Cardio Fitness (VO2 max) must be identical despite the RHR=92 fever outlier
    expect(trends.cardioFitness.vo2Max).toBe(today.cardioFitness.vo2Max);
    expect(trends.cardioFitness.restingHrUsed).toBe(today.cardioFitness.restingHrUsed);

    // 4. HealthMonitor SpO2 baseline uses overnight sleep-window medians (98%), NOT daytime-contaminated 99%
    const spo2Signal = today.healthMonitor.signals.find((s) => s.key === 'spo2');
    expect(spo2Signal?.baselineMean).toBe(98);
    expect(spo2Signal?.value).toBe(95);
    expect(spo2Signal?.severity).toBe('alert');
  });

  it('rejects sparse overnight HR samples with a huge mid-night gap in calculateOvernightHrDip', () => {
    const sleepStart = 1_770_000_000;
    const sleepEnd = sleepStart + 8 * 3600; // 8 hours = 32 bins of 15m
    const samples: HeartRateSample[] = [];
    // Only 3 bins at bedtime (0..45m) + 1 bin at wake (7h45m..8h) -> 4 bins total, 7h gap!
    for (let i = 0; i < 12; i++) {
      samples.push({ timestamp: sleepStart + i * 180, bpm: 60, source: 'heart_rate' });
    }
    for (let i = 0; i < 4; i++) {
      samples.push({ timestamp: sleepEnd - 600 + i * 120, bpm: 52, source: 'heart_rate' });
    }
    expect(calculateOvernightHrDip(samples, sleepStart, sleepEnd)).toBeNull();
  });

  it('includes unmonitored workout calories in the 30-119m HR coverage branch', () => {
    const targetDate = '2026-06-15';
    const tz = 'Asia/Taipei';
    const baseTs = Math.floor(Date.parse(`${targetDate}T09:00:00+08:00`) / 1000);
    // 60 minutes of light HR coverage (30..119m branch)
    const hrSamples: HeartRateSample[] = Array.from({ length: 60 }, (_, i) => ({
      timestamp: baseTs + i * 60,
      bpm: 112,
      source: 'heart_rate',
    }));
    // Separate unmonitored workout later in the day (no HR samples during workout) with 350 kcal
    const workoutStart = baseTs + 4 * 3600;
    const unmonitoredWorkout: StoredWorkoutRow = {
      date: targetDate,
      startTime: workoutStart,
      endTime: workoutStart + 2400,
      sportKey: 'indoor_cycling',
      category: 'cycling',
      sportType: 10,
      durationSec: 2400,
      distanceM: null,
      calories: 350,
      avgHr: null,
      maxHr: null,
      minHr: null,
      avgPaceSecPerKm: null,
      maxSpeedKmh: null,
      steps: null,
      avgCadence: null,
      zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
    };

    const makeReader = (workouts: StoredWorkoutRow[]): PulseDataReader => ({
      getHeartRateByDateRange: (s, e) =>
        s <= targetDate && e >= targetDate ? new Map([[targetDate, hrSamples]]) : new Map(),
      getRestingHrRange: () => new Map([[targetDate, 58]]),
      getSleepSessionsByDateRange: () => [],
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map([[targetDate, 0]]),
      getCaloriesByDateRange: () => new Map([[targetDate, 0]]),
      getWorkoutsByDateRange: () => workouts,
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, heightCm: 175, weightKg: 70 }),
    });

    const withoutWorkout = buildDailyOverview(makeReader([]), targetDate, tz, 'default');
    const withWorkout = buildDailyOverview(makeReader([unmonitoredWorkout]), targetDate, tz, 'default');
    expect(withWorkout.caloriesSource).toBe('heart_rate');
    expect(withWorkout.activeCalories).toBeGreaterThanOrEqual(withoutWorkout.activeCalories + 340);
  });
});
