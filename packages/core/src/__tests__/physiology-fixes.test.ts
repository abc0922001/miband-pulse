import { describe, expect, it } from 'vitest';
import {
  buildDailyOverview,
  buildTrends,
  calculateBmrKcal,
  calculateCardioFitness,
  calculateDailyStrain,
  calculateHrEnergy,
  calculateRecovery,
  calculateSleepAnalysis,
  calculateTargetStrain,
  calculateTrainingLoad,
  dedupeStoredSleepRows,
  dedupeStoredWorkouts,
  DEFAULT_USER_PROFILE,
  estimateMaxHr,
  groupSleepEpisodes,
  keytelKcalPerMin,
  normalizeMiRegion,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSportRecords,
  parseStepsRecords,
  PulseDataReader,
  StoredSleepRow,
  StoredWorkoutRow,
} from '../index.js';

function makeSleepRow(overrides: Partial<StoredSleepRow> & { startTime: number; endTime: number; date: string }): StoredSleepRow {
  const durationMin = overrides.durationMin ?? Math.round((overrides.endTime - overrides.startTime) / 60);
  return {
    deepMin: Math.round(durationMin * 0.2),
    lightMin: Math.round(durationMin * 0.55),
    remMin: Math.round(durationMin * 0.25),
    awakeMin: 5,
    efficiency: 96,
    stages: [],
    avgHrvMs: null,
    minHrvMs: null,
    maxHrvMs: null,
    hrvAnalysisTimeSec: null,
    avgHr: 54,
    durationMin,
    ...overrides,
  };
}

describe('Core physiology & data-correctness fixes (#17)', () => {
  it('merges cross-midnight split nights onto the morning wake date and deducts split-night awake gap', () => {
    const dec9End = 1765295100; // 23:45
    const seg1 = makeSleepRow({
      date: '2026-12-09',
      startTime: dec9End - 105 * 60,
      endTime: dec9End,
      durationMin: 105,
      awakeMin: 5,
      efficiency: 97,
      avgHrvMs: 58,
      minHrvMs: 42,
      maxHrvMs: 74,
    });
    const seg2 = makeSleepRow({
      date: '2026-12-10',
      startTime: dec9End + 30 * 60, // 00:15 (30m awake gap)
      endTime: dec9End + 30 * 60 + 360 * 60, // 06:15
      durationMin: 360,
      awakeMin: 5,
      efficiency: 97,
      avgHrvMs: 68,
      minHrvMs: 48,
      maxHrvMs: 84,
    });

    const reader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, heightCm: 175, weightKg: 72 }),
      getSleepSessionsByDateRange: () => [seg1, seg2],
      getRestingHrRange: () => new Map([['2026-12-10', 54]]),
      getHeartRateByDateRange: () => new Map(),
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: () => [],
    };

    const dec9 = buildDailyOverview(reader, '2026-12-09', 'Asia/Taipei');
    const dec10 = buildDailyOverview(reader, '2026-12-10', 'Asia/Taipei');
    expect(dec9.sleep.durationMin).toBe(0);
    expect(dec10.sleep.hasOvernight).toBe(true);
    expect(dec10.sleep.durationMin).toBe(465);
    // Split-night 30m awake gap is accounted for in awakeMin (5 + 5 + 30 = 40) and lowers efficiency
    expect(dec10.sleep.awakeMin).toBe(40);
    expect(dec10.sleep.efficiency).toBeLessThan(95);
    // HRV is duration-weighted across both split-night segments: (58*105 + 68*360) / 465 = 65.7
    expect(dec10.hrvMs).toBeCloseTo(65.7, 1);
    expect(dec10.hrvRange).toEqual({ min: 42, max: 84 });

    // 2-hour wide-awake gap severely penalizes continuity & efficiency
    const bigGapAnalysis = calculateSleepAnalysis([
      makeSleepRow({ date: '2026-12-10', startTime: 1000, endTime: 1000 + 160 * 60, durationMin: 160, awakeMin: 5, efficiency: 97 }),
      makeSleepRow({ date: '2026-12-10', startTime: 1000 + 280 * 60, endTime: 1000 + 440 * 60, durationMin: 160, awakeMin: 5, efficiency: 97 }),
    ], 450);
    expect(bigGapAnalysis.awakeMin).toBe(130);
    expect(bigGapAnalysis.efficiency).toBeLessThanOrEqual(73);
  });

  it('excludes non-wear days from Training Load calibration and chronic TRIMP denominator', () => {
    // 1 worn day 14 days ago followed by 13 non-wear days must remain calibrating
    const sparse = [
      { date: '2026-11-01', rawTrimp: 50, strainPct: 50, aerobicMin: 35, hasHrData: true },
      ...Array.from({ length: 13 }, (_, i) => ({
        date: `2026-11-${String(i + 2).padStart(2, '0')}`,
        rawTrimp: 0,
        strainPct: 0,
        aerobicMin: 0,
        hasHrData: false,
      })),
    ];
    const sparseRes = calculateTrainingLoad(sparse);
    expect(sparseRes.calibrating).toBe(true);
    expect(sparseRes.acwr).toBeNull();
    expect(sparseRes.status).toBe('calibrating');

    // 28-day window with a 5-day non-wear gap in the middle should NOT inflate ACWR to false overreaching
    const withNonWearGap = [
      ...Array.from({ length: 16 }, (_, i) => ({
        date: `2026-11-${String(i + 1).padStart(2, '0')}`,
        rawTrimp: 50,
        strainPct: 50,
        aerobicMin: 30,
        hasHrData: true,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        date: `2026-11-${String(i + 17).padStart(2, '0')}`,
        rawTrimp: 0,
        strainPct: 0,
        aerobicMin: 0,
        hasHrData: false,
      })),
      ...Array.from({ length: 7 }, (_, i) => ({
        date: `2026-11-${String(i + 22).padStart(2, '0')}`,
        rawTrimp: 50,
        strainPct: 50,
        aerobicMin: 30,
        hasHrData: true,
      })),
    ];
    const gapRes = calculateTrainingLoad(withNonWearGap);
    expect(gapRes.calibrating).toBe(false);
    expect(gapRes.chronicTrimp28d).toBe(50);
    expect(gapRes.acwr).toBe(1);
    expect(gapRes.status).toBe('productive');

    // 7 worn days is tautological (acute === chronic) -> acwr remains null
    const sevenDays = Array.from({ length: 7 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      rawTrimp: 35,
      strainPct: 40,
      aerobicMin: 20,
      hasHrData: true,
    }));
    const sevenRes = calculateTrainingLoad(sevenDays);
    expect(sevenRes.wornDays).toBe(7);
    expect(sevenRes.calibrating).toBe(true);
    expect(sevenRes.acwr).toBeNull();

    // 12 worn days shows a non-tautological early ACWR ratio while still calibrating toward 14d
    const twelveDays = [
      ...Array.from({ length: 5 }, (_, i) => ({
        date: `2026-12-${String(i + 1).padStart(2, '0')}`,
        rawTrimp: 25,
        strainPct: 30,
        aerobicMin: 15,
        hasHrData: true,
      })),
      ...Array.from({ length: 7 }, (_, i) => ({
        date: `2026-12-${String(i + 6).padStart(2, '0')}`,
        rawTrimp: 35,
        strainPct: 40,
        aerobicMin: 20,
        hasHrData: true,
      })),
    ];
    const twelveRes = calculateTrainingLoad(twelveDays);
    expect(twelveRes.wornDays).toBe(12);
    expect(twelveRes.calibrating).toBe(true);
    expect(twelveRes.status).toBe('calibrating');
    expect(twelveRes.acwr).toBeGreaterThan(1.05);

    // Day 14 with a partial morning day must NOT regress back to 13 worn days
    const fourteenWithPartialMorning = [
      ...Array.from({ length: 13 }, (_, i) => ({
        date: `2026-12-${String(i + 1).padStart(2, '0')}`,
        rawTrimp: 40,
        strainPct: 45,
        aerobicMin: 25,
        hasHrData: true,
      })),
      {
        date: '2026-12-14',
        rawTrimp: 5,
        strainPct: 8,
        aerobicMin: 0,
        hasHrData: true,
        isPartialDay: true,
      },
    ];
    const fourteenRes = calculateTrainingLoad(fourteenWithPartialMorning);
    expect(fourteenRes.wornDays).toBe(14);
    expect(fourteenRes.calibrating).toBe(false);
    expect(fourteenRes.acwr).toBe(1);
  });

  it('excludes confirmed sleep intervals from active HR calories and uses 60-day RHR baseline fallback', () => {
    const start = 1765200000;
    // 3 hours of elevated nocturnal HR (105 bpm, clearly above 95 bpm Flex-HR) during confirmed sleep
    const sleepHr = Array.from({ length: 180 }, (_, i) => ({ timestamp: start + i * 60, bpm: 105 }));
    const profile = { age: 35, sex: 'male' as const, heightCm: 175, weightKg: 75 };
    const withoutExclusion = calculateHrEnergy(sleepHr, profile, 52);
    const withExclusion = calculateHrEnergy(sleepHr, profile, 52, null, [
      { startTime: start, endTime: start + 180 * 60 },
    ]);
    expect(withoutExclusion!.activeKcal).toBeGreaterThan(300);
    expect(withExclusion!.activeKcal).toBe(0);
    expect(withExclusion!.coverageMinutes).toBe(180);

    // Strain & Energy use 60-day RHR baseline when single-day RHR is null (instead of hardcoded 60)
    const walkHr = Array.from({ length: 60 }, (_, i) => ({
      timestamp: start + 10 * 3600 + i * 60,
      bpm: 105,
    }));
    const highRhrBaseline = new Map<string, number>();
    for (let i = 1; i <= 10; i++) {
      highRhrBaseline.set(`2026-12-${String(i).padStart(2, '0')}`, 78);
    }
    const reader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, age: 35, sex: 'male', heightCm: 175, weightKg: 75 }),
      getSleepSessionsByDateRange: () => [],
      getRestingHrRange: () => highRhrBaseline,
      getHeartRateByDateRange: () => new Map([['2026-12-11', walkHr]]),
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: () => [],
    };
    const overview = buildDailyOverview(reader, '2026-12-11', 'Asia/Taipei');
    expect(overview.strain.restingHrUsed).toBe(78);
    const naiveAt60 = calculateDailyStrain(walkHr, { age: 35, sex: 'male', restingHr: 60 });
    expect(overview.strain.rawTrimp).toBeLessThan(naiveAt60.rawTrimp);
  });

  it('requires >= 3 overnight SpO2 samples (median) for Recovery penalty and ignores daytime artifacts', () => {
    const start = 1765209600;
    const sleep = makeSleepRow({
      date: '2026-12-10',
      startTime: start,
      endTime: start + 7 * 3600,
      durationMin: 420,
      avgHrvMs: 60,
    });
    const readerDaytimeOnly: PulseDataReader = {
      getUserProfile: () => DEFAULT_USER_PROFILE,
      getSleepSessionsByDateRange: () => [sleep],
      getRestingHrRange: () => new Map([['2026-12-10', 54]]),
      getHeartRateByDateRange: () => new Map(),
      getSpO2ByDateRange: () => new Map([['2026-12-10', [91]]]), // noisy single daytime artifact
      getSpO2SamplesByTimestampRange: () => [], // no overnight SpO2
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: () => [],
    };
    const ov1 = buildDailyOverview(readerDaytimeOnly, '2026-12-10', 'Asia/Taipei');
    expect(ov1.spo2Avg).toBe(91); // still displayed
    expect(ov1.recovery.spo2Penalty).toBe(0); // never penalizes Recovery from daytime SpO2

    // Single overnight outlier among normal readings (median = 97) triggers 0 penalty
    const readerWithOutlier: PulseDataReader = {
      ...readerDaytimeOnly,
      getSpO2SamplesWithTimestampsByDateRange: () => [
        { timestamp: start + 3600, value: 97 },
        { timestamp: start + 7200, value: 91 }, // single loose-strap artifact
        { timestamp: start + 10800, value: 98 },
        { timestamp: start + 14400, value: 97 },
      ],
    };
    const ov2 = buildDailyOverview(readerWithOutlier, '2026-12-10', 'Asia/Taipei');
    expect(ov2.recovery.spo2Penalty).toBe(0);
  });

  it('prevents Day-2 Recovery Z-score cliff and aligns HRV delta sign with ln(HRV) Z-score', () => {
    // 1-day baseline [80] with Day-2 HRV 55 must NOT plummet to Red (component = 5)
    const day2 = calculateRecovery({
      hrvMs: 55,
      restingHrBpm: 54,
      sleepScore: 85,
      baselineHrvValues: [80],
      baselineRhrValues: [52],
    });
    expect(day2.hrvComponent).toBe(70);
    expect(day2.rhrComponent).toBe(70);
    expect(day2.calibrating).toBe(true);

    // Variable baseline: arithmetic mean = 70, geometric mean = ~64.5
    // Reading 67 is ABOVE geometric mean -> hrvComponent > 70 AND hrvDeltaPct > 0
    const bimodal = [40, 40, 40, 100, 100, 100, 70];
    const rec = calculateRecovery({
      hrvMs: 67,
      restingHrBpm: 54,
      sleepScore: 80,
      baselineHrvValues: bimodal,
      baselineRhrValues: [54, 54, 54, 54, 54, 54, 54],
    });
    expect(rec.hrvComponent!).toBeGreaterThan(70);
    expect(rec.hrvDeltaPct!).toBeGreaterThan(0);
  });

  it('preserves phone sleep on non-wear days, syncs donor durationMin, and dedupes overlapping workouts', () => {
    const t1 = 1765100000;
    const t2 = 1765200000;
    // Day 1 has phone sleep only; Day 2 has wearable sleep — Day 1 phone sleep must NOT be wiped
    const parsedSleep = parseSleepSessions([
      {
        sid: 'mihlth.xiaomi.fitness.phone',
        key: 'sleep',
        time: t1,
        value: JSON.stringify({ bedtime: t1, wake_up_time: t1 + 400 * 60, duration: 400 }),
      },
      {
        sid: 'miwear.watch.q66gln',
        key: 'watch_night_sleep',
        time: t2,
        value: JSON.stringify({
          bedtime: t2,
          wake_up_time: t2 + 420 * 60,
          duration: 420,
          sleep_deep_duration: 90,
          sleep_light_duration: 230,
          sleep_rem_duration: 100,
        }),
      },
    ]);
    expect(parsedSleep).toHaveLength(2);

    // Short HRV row overlapping a full staged row inherits donor durationMin when copying stages
    const merged = dedupeStoredSleepRows([
      makeSleepRow({
        date: '2026-12-10',
        startTime: t2,
        endTime: t2 + 120 * 60,
        durationMin: 120,
        deepMin: 0,
        lightMin: 0,
        remMin: 0,
        avgHrvMs: 66,
      }),
      makeSleepRow({
        date: '2026-12-10',
        startTime: t2,
        endTime: t2 + 420 * 60,
        durationMin: 420,
        deepMin: 95,
        lightMin: 225,
        remMin: 100,
        avgHrvMs: null,
      }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].avgHrvMs).toBe(66);
    expect(merged[0].durationMin).toBe(420);

    // Overlapping wearable + app workout mirrors with shifted startTime & sportKey deduplicate to wearable
    const workouts = parseSportRecords([
      {
        sid: 'miwear.watch.q66gln',
        key: 'outdoor_running',
        category: 'outdoor_running',
        time: t2,
        value: JSON.stringify({ start_time: t2, duration: 1800, distance: 5000, avg_hrm: 150, calories: 380 }),
      },
      {
        sid: 'mihlth.xiaomi.fitness.app',
        key: 'running',
        category: 'running',
        time: t2 + 2,
        value: JSON.stringify({ start_time: t2 + 2, duration: 1800, distance: 4950, calories: 370 }),
      },
    ]);
    expect(workouts).toHaveLength(1);
    expect(workouts[0].sportKey).toBe('outdoor_running');
    expect(workouts[0].avgHr).toBe(150);
  });

  it('requires explicit weightKg for Rockport brisk walks and allows brisk walks with 45% zone coverage', () => {
    const briskWalk = {
      startTime: 1796030688,
      endTime: 1796031888,
      sportKey: 'outdoor_walking',
      category: 'outdoor_walking',
      sportType: 3,
      durationSec: 1200,
      distanceM: 1900, // 95 m/min
      calories: 140,
      avgHr: 108, // ~42% HRR (often hovers near 50% HRmax warmup threshold)
      maxHr: 118,
      minHr: 88,
      avgPaceSecPerKm: 632,
      maxSpeedKmh: 6.2,
      steps: 2300,
      avgCadence: 115,
      zonesSec: { warmup: 540, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 }, // 45% in zones
    };

    // Missing weightKg must NOT fabricate default weight for Rockport
    const noWeight = calculateCardioFitness({
      age: 35,
      sex: 'male',
      weightKg: null,
      restingHrBaseline: 52,
      workouts: [briskWalk],
    });
    expect(noWeight.method).toBe('insufficient');

    // With explicit weightKg, valid brisk walk at 45% zone coverage calibrates cleanly
    const withWeight = calculateCardioFitness({
      age: 35,
      sex: 'male',
      weightKg: 72,
      restingHrBaseline: 52,
      workouts: [briskWalk],
    });
    expect(withWeight.method).toBe('walking_calibrated');
    expect(withWeight.vo2Max).not.toBeNull();
  });

  it('maintains Today vs Trends historical parity for activeCalories and uses batched SpO2 lookup', () => {
    let perWindowCalls = 0;
    let batchedCalls = 0;
    const wRun: StoredWorkoutRow = {
      date: '2026-12-10',
      startTime: 1765330000,
      endTime: 1765331800,
      sportKey: 'outdoor_running',
      category: 'running',
      sportType: 1,
      durationSec: 1800,
      distanceM: 5000,
      calories: 400,
      avgHr: 152,
      maxHr: 168,
      minHr: 115,
      avgPaceSecPerKm: 360,
      maxSpeedKmh: 12,
      steps: 4500,
      avgCadence: 155,
      zonesSec: { warmup: 60, fatBurn: 300, aerobic: 840, anaerobic: 600, extreme: 0 },
    };
    const hrDec5 = Array.from({ length: 60 }, (_, i) => ({
      timestamp: 1764900000 + i * 60,
      bpm: 135,
    }));

    const reader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, age: 35, sex: 'male', heightCm: 175, weightKg: 55 }),
      getSleepSessionsByDateRange: () => [],
      getRestingHrRange: () => new Map([['2026-12-04', 52], ['2026-12-05', 52], ['2026-12-10', 52]]),
      getHeartRateByDateRange: () => new Map([['2026-12-05', hrDec5]]),
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => {
        perWindowCalls += 1;
        return [];
      },
      getSpO2SamplesWithTimestampsByDateRange: () => {
        batchedCalls += 1;
        return [{ timestamp: 1765330600, value: 98 }];
      },
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: (start, end) =>
        [wRun].filter((w) => w.date >= start && w.date <= end),
    };

    const overviewDec5 = buildDailyOverview(reader, '2026-12-05', 'Asia/Taipei');
    const trends = buildTrends(reader, 10, '2026-12-10', 'default', 'Asia/Taipei');
    const trendDec5 = trends.points.find((p) => p.date === '2026-12-05')!;
    // Dec 5 activeCalories in Trends must match buildDailyOverview(Dec 5) (no Dec 10 lookahead!)
    expect(trendDec5.activeCalories).toBe(overviewDec5.activeCalories);
    // Batched SpO2 lookup used once for Trends instead of N+1 per-window queries
    expect(perWindowCalls).toBe(0);
    expect(batchedCalls).toBeGreaterThanOrEqual(1);
    expect(trends.workouts[0].spo2Avg).toBe(98);
  });

  it('preserves split-night sleep segments under spanning mirrors and prevents short HRV fragments from truncating full nights', () => {
    const base = 1765300000; // 23:00
    // Two disjoint wearable segments (120m + 270m) + spanning phone summary (420m)
    const parsedSplit = parseSleepSessions([
      {
        sid: 'miwear.band.10',
        key: 'watch_night_sleep',
        time: base,
        value: JSON.stringify({
          bedtime: base,
          wake_up_time: base + 120 * 60,
          duration: 120,
          sleep_deep_duration: 30,
          sleep_light_duration: 70,
          sleep_rem_duration: 20,
        }),
      },
      {
        sid: 'miwear.band.10',
        key: 'watch_night_sleep',
        time: base + 150 * 60,
        value: JSON.stringify({
          bedtime: base + 150 * 60,
          wake_up_time: base + 420 * 60,
          duration: 270,
          sleep_deep_duration: 60,
          sleep_light_duration: 150,
          sleep_rem_duration: 60,
        }),
      },
      {
        sid: 'mihlth.xiaomi.fitness.phone',
        key: 'sleep',
        time: base,
        value: JSON.stringify({
          bedtime: base,
          wake_up_time: base + 420 * 60,
          duration: 420,
          avg_hrv: 62,
        }),
      },
    ]);
    expect(parsedSplit).toHaveLength(2);
    expect(parsedSplit[0].durationMin + parsedSplit[1].durationMin).toBe(390);
    expect(parsedSplit[0].avgHrvMs).toBe(62);

    // Short HRV fragment (120m) overlapping a 420m staged night must donate HRV, NOT truncate to 120m
    const deduped = dedupeStoredSleepRows([
      makeSleepRow({
        date: '2026-12-10',
        startTime: base,
        endTime: base + 420 * 60,
        durationMin: 420,
        avgHrvMs: null,
      }),
      makeSleepRow({
        date: '2026-12-10',
        startTime: base + 60 * 60,
        endTime: base + 180 * 60,
        durationMin: 120,
        avgHrvMs: 68,
        hrvAnalysisTimeSec: base + 180 * 60,
      }),
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].durationMin).toBe(420);
    expect(deduped[0].avgHrvMs).toBe(68);
    expect(deduped[0].hrvAnalysisTimeSec).toBe(base + 180 * 60);
  });

  it('guards NaN/Infinity inputs, physiological HR/RHR bounds, calibrating/pending target strain, hourly steps dedupe, and EU regions', () => {
    expect(estimateMaxHr(Number.NaN)).toBe(187);
    expect(calculateBmrKcal({ age: Number.NaN, sex: 'male', heightCm: 175, weightKg: 70 })).toBe(1649);
    expect(calculateBmrKcal({ age: 30, sex: 'male', heightCm: Number.NaN, weightKg: 70 })).toBeNull();
    const energy = calculateHrEnergy(
      [{ timestamp: 1765330000, bpm: 145 }, { timestamp: 1765330600, bpm: 145 }],
      { age: Number.NaN, sex: 'male', heightCm: 175, weightKg: 70 },
      55,
    );
    expect(energy).not.toBeNull();
    expect(Number.isFinite(energy!.activeKcal)).toBe(true);

    // Day-1/2 Recovery with < 3 baseline days emits zone='calibrating' -> 'calibrating_moderate'
    const day1 = calculateRecovery({
      hrvMs: 60,
      restingHrBpm: 54,
      sleepScore: 85,
      baselineHrvValues: [],
      baselineRhrValues: [],
    });
    expect(day1.zone).toBe('calibrating');
    const load = calculateTrainingLoad([]);
    expect(
      calculateTargetStrain({
        recoveryScore: day1.score,
        recoveryZone: day1.zone,
        currentStrainPct: 10,
        trainingLoad: load,
      }).adviceCode,
    ).toBe('calibrating_moderate');

    // Pending recovery must stay 'awaiting_sleep' even if morning strain already hit 45% or 65%
    expect(
      calculateTargetStrain({
        recoveryScore: null,
        recoveryZone: 'pending',
        currentStrainPct: 45,
        trainingLoad: load,
      }).adviceCode,
    ).toBe('awaiting_sleep');
    expect(
      calculateTargetStrain({
        recoveryScore: null,
        recoveryZone: 'pending',
        currentStrainPct: 65,
        trainingLoad: load,
      }).adviceCode,
    ).toBe('awaiting_sleep');

    // Hourly steps: off-wrist 0 wearable row keeps phone steps; distinct wearable sids do not double-count
    const h = 1765332000;
    const steps = parseStepsRecords(
      [
        { sid: 'miwear.band.10', key: 'steps', time: h + 60, value: JSON.stringify({ steps: 0, time: h + 60 }) },
        { sid: 'mihlth.xiaomi.fitness.phone', key: 'steps', time: h + 120, value: JSON.stringify({ steps: 1200, time: h + 120 }) },
        { sid: 'miwear.band.a', key: 'steps', time: h + 3700, value: JSON.stringify({ steps: 800, time: h + 3700 }) },
        { sid: 'miwear.band.b', key: 'steps', time: h + 3760, value: JSON.stringify({ steps: 500, time: h + 3760 }) },
      ],
      'Asia/Taipei',
    );
    expect(steps[0].steps).toBe(1200);
    expect(steps[1].steps).toBe(800);

    // Sensor sentinel 255 bpm filtered on workouts; out-of-range RHR (26, 145) rejected
    const workouts = parseSportRecords([
      {
        sid: 'miwear.band.10',
        key: 'outdoor_running',
        time: h,
        value: JSON.stringify({ start_time: h, duration: 1200, avg_hrm: 255, max_hrm: 255, min_hrm: 20 }),
      },
    ]);
    expect(workouts[0].avgHr).toBeNull();
    expect(workouts[0].maxHr).toBeNull();
    expect(workouts[0].minHr).toBeNull();

    const rhr = parseRestingHeartRateSamples([
      { sid: 'miwear.band.10', key: 'resting_heart_rate', time: h, value: JSON.stringify({ bpm: 26, time: h }) },
      { sid: 'mihlth.xiaomi.fitness.phone', key: 'resting_heart_rate', time: h + 60, value: JSON.stringify({ bpm: 62, time: h + 60 }) },
      { sid: 'miwear.band.10', key: 'resting_heart_rate', time: h + 30, value: JSON.stringify({ bpm: 54, time: h + 30 }) },
    ]);
    expect(rhr).toHaveLength(1);
    expect(rhr[0].bpm).toBe(54);

    expect(normalizeMiRegion('se')).toBe('de');
    expect(normalizeMiRegion('ch')).toBe('de');
    expect(normalizeMiRegion('pt')).toBe('de');
  });

  it('prevents evening naps from chaining into overnight sleep and prevents overlapping fragments from deleting staged nights', () => {
    const t0 = 1765300000;
    // Evening nap (60m) + 2.5h awake + full 8h overnight sleep -> must remain 2 separate episodes
    const nap = makeSleepRow({
      date: '2026-12-10',
      startTime: t0,
      endTime: t0 + 60 * 60,
      durationMin: 60,
    });
    const night = makeSleepRow({
      date: '2026-12-11',
      startTime: t0 + 210 * 60,
      endTime: t0 + 690 * 60,
      durationMin: 480,
      efficiency: 97,
      awakeMin: 10,
    });
    const episodes = groupSleepEpisodes([nap, night]);
    expect(episodes).toHaveLength(2);
    const analysis = calculateSleepAnalysis([nap, night]);
    expect(analysis.efficiency).toBe(97);

    // Two overlapping < 50% fragments must not double-count overlap to delete a real full night
    const fullNight = makeSleepRow({
      date: '2026-12-11',
      startTime: t0,
      endTime: t0 + 480 * 60,
      durationMin: 480,
    });
    const frag1 = makeSleepRow({
      date: '2026-12-11',
      startTime: t0,
      endTime: t0 + 240 * 60,
      durationMin: 240,
      deepMin: 0,
      lightMin: 0,
      remMin: 0,
    });
    const frag2 = makeSleepRow({
      date: '2026-12-11',
      startTime: t0 + 90 * 60,
      endTime: t0 + 420 * 60,
      durationMin: 330,
      deepMin: 0,
      lightMin: 0,
      remMin: 0,
    });
    const deduped = dedupeStoredSleepRows([fullNight, frag1, frag2]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].durationMin).toBe(480);

    // Phone mirror stages are donated to an overlapping stageless wearable sleep row
    const parsed = parseSleepSessions([
      {
        sid: 'miwear.watch.q66gln',
        key: 'watch_night_sleep',
        time: t0,
        value: JSON.stringify({
          bedtime: t0,
          wake_up_time: t0 + 420 * 60,
          duration: 420,
          avg_hrv: 64,
        }),
      },
      {
        sid: 'mihlth.xiaomi.fitness.phone',
        key: 'sleep',
        time: t0,
        value: JSON.stringify({
          bedtime: t0,
          wake_up_time: t0 + 420 * 60,
          duration: 420,
          sleep_deep_duration: 90,
          sleep_light_duration: 230,
          sleep_rem_duration: 100,
          sleep_awake_duration: 15,
        }),
      },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].avgHrvMs).toBe(64);
    expect(parsed[0].deepMin).toBe(90);
    expect(parsed[0].remMin).toBe(100);
  });

  it('deduplicates cross-sync workouts, accepts elevated RHR 111–130, prevents Day-8 tautological ACWR, and hardens female Keytel & Recovery outliers', () => {
    const t0 = 1765332000;
    // Cross-sync workout mirrors (phone running at t+2 vs wearable outdoor_running at t)
    const dedupedW = dedupeStoredWorkouts([
      {
        date: '2026-12-10',
        startTime: t0 + 2,
        endTime: t0 + 1802,
        sportKey: 'running',
        category: 'running',
        sportType: 1,
        durationSec: 1800,
        distanceM: 5000,
        calories: 380,
        avgHr: null,
        maxHr: null,
        minHr: null,
        avgPaceSecPerKm: 360,
        maxSpeedKmh: null,
        steps: null,
        avgCadence: null,
        zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
      },
      {
        date: '2026-12-10',
        startTime: t0,
        endTime: t0 + 1800,
        sportKey: 'outdoor_running',
        category: 'running',
        sportType: 1,
        durationSec: 1800,
        distanceM: 5000,
        calories: 400,
        avgHr: 152,
        maxHr: 170,
        minHr: 120,
        avgPaceSecPerKm: 360,
        maxSpeedKmh: null,
        steps: 4800,
        avgCadence: 165,
        zonesSec: { warmup: 60, fatBurn: 300, aerobic: 1000, anaerobic: 440, extreme: 0 },
      },
    ]);
    expect(dedupedW).toHaveLength(1);
    expect(dedupedW[0].sportKey).toBe('outdoor_running');
    expect(dedupedW[0].avgHr).toBe(152);

    // Distinct phone sids in phone-only hour must not double-count steps
    const phoneSteps = parseStepsRecords(
      [
        { sid: 'xiaomiwear_app', key: 'steps', time: t0 + 60, value: JSON.stringify({ steps: 400, time: t0 + 60 }) },
        { sid: 'hlth.gen_phone', key: 'steps', time: t0 + 65, value: JSON.stringify({ steps: 400, time: t0 + 65 }) },
      ],
      'Asia/Taipei',
    );
    expect(phoneSteps[0].steps).toBe(400);

    // Elevated fever RHR (115 bpm) must NOT reset to 60 bpm and fabricate 100% strain or 5000 kcal
    const feverSamples = Array.from({ length: 60 }, (_, i) => ({
      timestamp: t0 + i * 600,
      bpm: 115,
    }));
    const feverStrain = calculateDailyStrain(feverSamples, {
      age: 30,
      sex: 'male',
      restingHr: 115,
    });
    expect(feverStrain.restingHrUsed).toBe(115);
    expect(feverStrain.strainPct).toBe(0);
    const feverEnergy = calculateHrEnergy(
      feverSamples,
      { age: 30, sex: 'male', heightCm: 175, weightKg: 75 },
      115,
    );
    expect(feverEnergy?.activeKcal).toBe(0);

    // Day-8 morning partial day excluded -> only 7 effective chronic days -> no tautological 1.00 ACWR
    const day8Load = calculateTrainingLoad([
      ...Array.from({ length: 7 }, (_, i) => ({
        date: `2026-12-0${i + 1}`,
        rawTrimp: 50,
        strainPct: 50,
        aerobicMin: 30,
        hasHrData: true,
      })),
      {
        date: '2026-12-08',
        rawTrimp: 2,
        strainPct: 3,
        aerobicMin: 0,
        hasHrData: true,
        isPartialDay: true,
      },
    ]);
    expect(day8Load.acwr).toBeNull();

    // Unsynced partial morning must not drop a full day from 7-day rolling totals
    const unsyncedMorning = calculateTrainingLoad([
      { date: '2026-12-01', rawTrimp: 40, strainPct: 45, aerobicMin: 25, hasHrData: true },
      ...Array.from({ length: 6 }, (_, i) => ({
        date: `2026-12-0${i + 2}`,
        rawTrimp: 50,
        strainPct: 50,
        aerobicMin: 30,
        hasHrData: true,
      })),
      { date: '2026-12-08', rawTrimp: 0, strainPct: 0, aerobicMin: 0, hasHrData: false, isPartialDay: true },
    ]);
    expect(unsyncedMorning.weeklyTrimpTotal).toBe(340);
    expect(unsyncedMorning.weeklyAerobicMin).toBe(205);

    // Heavier female without VO2 max must scale positively with weight (not drop below BMR)
    const f75 = keytelKcalPerMin(120, 75, 30, 'female');
    const f140 = keytelKcalPerMin(120, 140, 30, 'female');
    expect(f140).toBeGreaterThan(f75);

    // Single fever RHR outlier in 10d baseline must not mask a +12 bpm illness spike
    const outlierRec = calculateRecovery({
      hrvMs: null,
      restingHrBpm: 64,
      sleepScore: 60,
      baselineHrvValues: [],
      baselineRhrValues: [52, 52, 52, 52, 52, 52, 52, 52, 52, 95],
    });
    expect(outlierRec.rhrComponent!).toBeLessThan(35);

    // Established sick RHR + Day-1 unestablished HRV must not dilute sick night to YELLOW
    const upgradeRec = calculateRecovery({
      hrvMs: 55,
      restingHrBpm: 65,
      sleepScore: 30,
      baselineHrvValues: [],
      baselineRhrValues: [52, 53, 52, 51, 52, 53, 52, 52, 51, 52],
    });
    expect(upgradeRec.score!).toBeLessThan(34);
    expect(upgradeRec.calibrating).toBe(true);
  });
});
