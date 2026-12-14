import { describe, expect, it } from 'vitest';
import {
  aggregateVo2MaxEwma,
  AsyncPulseDataReader,
  buildDailyOverview,
  buildDailyOverviewAsync,
  buildTrends,
  buildTrendsAsync,
  calculateCardioFitness,
  calculateDailyStrain,
  calculateHrEnergy,
  calculateHrvStatus,
  calculateOvernightHrDip,
  calculateSleepAnalysis,
  calculateTrainingLoad,
  DailyLoadEntry,
  DEFAULT_USER_PROFILE,
  estimateFriendMedianVo2,
  keytelKcalPerMin,
  PulseDataReader,
  shiftIsoDate,
  StoredSleepRow,
  StoredWorkoutRow,
  TRAINING_LOAD_EWMA_DAYS,
} from '../index.js';

function makeSleepRow(
  overrides: Partial<StoredSleepRow> & { startTime: number; endTime: number; date: string },
): StoredSleepRow {
  const durationMin =
    overrides.durationMin ?? Math.round((overrides.endTime - overrides.startTime) / 60);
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

describe('Physiology algorithm upgrades (EWMA ACWR, Karvonen %HRR, Flex-HR/NEAT, NSF Sleep, HRV Status, VO2 EWMA, HR Dip)', () => {
  it('P0-1: eliminates 7-day rolling-average eclipse bug and Day-1 anchor bias with bias-corrected Williams EWMA', () => {
    const seq = [48.6, 9.1, 10.4, 11.3, 73.6, 8.9, 5.9, 5.3, 39.4, 59.8, 6.8, 103.8, 16.4, 79.0];
    const entries: DailyLoadEntry[] = seq.map((trimp, idx) => ({
      date: shiftIsoDate('2026-11-30', idx),
      rawTrimp: trimp,
      strainPct: Math.min(100, Math.round(trimp)),
      aerobicMin: trimp > 30 ? 25 : 0,
      hasHrData: true,
    }));

    const atDay = (idx: number) => calculateTrainingLoad(entries.slice(0, idx + 1));
    const dec08 = atDay(8); // 39.4 bike ride
    const dec09 = atDay(9); // 59.8 run
    const dec10 = atDay(10); // 6.8 rest
    const dec11 = atDay(11); // 103.8 hardest run
    const dec12 = atDay(12); // 16.4 rest
    const dec13 = atDay(13); // 79.0 run

    // Zero Day-1 anchor distortion: Dec 8 bike ride sits near balanced (~0.98), not false undertraining (<0.70)
    expect(dec08.acwr).toBeGreaterThan(0.9);
    // Monotonic response to rest vs peak days (no rolling-average eclipse inversion!)
    expect(dec10.acwr!).toBeLessThan(dec09.acwr!);
    expect(dec11.acwr!).toBeGreaterThan(dec10.acwr!);
    expect(dec12.acwr!).toBeLessThan(dec11.acwr!);
    expect(dec13.acwr!).toBeGreaterThan(dec12.acwr!);
    expect(dec13.calibrating).toBe(false);
    expect(dec13.status).toBe('productive');

    // Prolonged non-wear (>7 consecutive days) decays chronic load instead of freezing fitness forever
    const detraining: DailyLoadEntry[] = [
      ...Array.from({ length: 28 }, (_, i) => ({
        date: shiftIsoDate('2026-10-01', i),
        rawTrimp: 50,
        strainPct: 55,
        aerobicMin: 30,
        hasHrData: true,
      })),
      ...Array.from({ length: 21 }, (_, i) => ({
        date: shiftIsoDate('2026-10-29', i),
        rawTrimp: 0,
        strainPct: 0,
        aerobicMin: 0,
        hasHrData: false,
      })),
      { date: '2026-11-19', rawTrimp: 50, strainPct: 55, aerobicMin: 30, hasHrData: true },
    ];
    const detrainRes = calculateTrainingLoad(detraining);
    expect(detrainRes.chronicTrimp28d).toBeLessThan(30);
    // Calibration & wornDays stay strictly scoped to the trailing 28 days (<= 28)
    expect(detrainRes.wornDays).toBe(7);
    expect(detrainRes.calibrating).toBe(true);
  });

  it('P0-1: maintains exact 56-day EWMA ACWR parity across sync/async DailyOverview and Trends', async () => {
    const endDate = '2026-12-13';
    const hrByDate = new Map<string, Array<{ timestamp: number; bpm: number }>>();
    const rhrMap = new Map<string, number>();

    // 56 days: first 28 days moderate (132 bpm for 35m), last 28 days vigorous (156 bpm for 40m)
    for (let i = 0; i < TRAINING_LOAD_EWMA_DAYS; i++) {
      const d = shiftIsoDate(endDate, -(TRAINING_LOAD_EWMA_DAYS - 1 - i));
      const baseTs = Math.floor(Date.parse(`${d}T10:00:00Z`) / 1000);
      const bpm = i < 28 ? 132 : 156;
      const mins = i < 28 ? 35 : 40;
      hrByDate.set(
        d,
        Array.from({ length: mins }, (_, m) => ({ timestamp: baseTs + m * 60, bpm })),
      );
      rhrMap.set(d, 52);
    }

    const reader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, age: 35, sex: 'male', weightKg: 70 }),
      getSleepSessionsByDateRange: () => [],
      getRestingHrRange: () => rhrMap,
      getHeartRateByDateRange: (start, end) => {
        const sub = new Map<string, Array<{ timestamp: number; bpm: number }>>();
        for (const [k, v] of hrByDate.entries()) {
          if (k >= start && k <= end) sub.set(k, v);
        }
        return sub;
      },
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: () => [],
    };
    const asyncReader: AsyncPulseDataReader = {
      getUserProfile: async (u) => reader.getUserProfile(u),
      getSleepSessionsByDateRange: async (a, b, u) => reader.getSleepSessionsByDateRange(a, b, u),
      getRestingHrRange: async (a, b, u) => reader.getRestingHrRange(a, b, u),
      getHeartRateByDateRange: async (a, b, u) => reader.getHeartRateByDateRange(a, b, u),
      getSpO2ByDateRange: async (a, b, u) => reader.getSpO2ByDateRange(a, b, u),
      getSpO2SamplesByTimestampRange: async (a, b, u) =>
        reader.getSpO2SamplesByTimestampRange(a, b, u),
      getStepsByDateRange: async (a, b, u) => reader.getStepsByDateRange(a, b, u),
      getCaloriesByDateRange: async (a, b, u) => reader.getCaloriesByDateRange(a, b, u),
      getWorkoutsByDateRange: async (a, b, u) => reader.getWorkoutsByDateRange(a, b, u),
    };

    const ovSync = buildDailyOverview(reader, endDate, 'Asia/Taipei');
    const ovAsync = await buildDailyOverviewAsync(asyncReader, endDate, 'Asia/Taipei');
    const tr7 = buildTrends(reader, 7, endDate, 'default', 'Asia/Taipei');
    const tr60 = await buildTrendsAsync(asyncReader, 60, endDate, 'default', 'Asia/Taipei');

    expect(ovSync.trainingLoad.wornDays).toBe(28);
    expect(ovSync.trainingLoad.acwr).toBe(ovAsync.trainingLoad.acwr);
    expect(ovSync.trainingLoad.acwr).toBe(tr7.trainingLoad.acwr);
    expect(ovSync.trainingLoad.acwr).toBe(tr60.trainingLoad.acwr);
    expect(ovSync.trainingLoad.chronicTrimp28d).toBe(tr7.trainingLoad.chronicTrimp28d);
    expect(ovSync.trainingLoad.chronicTrimp28d).toBe(tr60.trainingLoad.chronicTrimp28d);
  });

  it('P0-2: computes Karvonen %HRR five zones so low-RHR daily walking never inflates Z2+', () => {
    const base = 1765200000;
    // Age 35 -> HRmax = 184, RHR = 50 -> HRR = 134 -> Z1=117, Z2=130.4, Z3=143.8, Z4=157.2, Z5=170.6
    const walkingSamples = Array.from({ length: 30 }, (_, i) => ({
      timestamp: base + i * 60,
      bpm: 115, // 62.5% HRmax (used to be fake Z2!) but only 48.5% HRR (< Z1)
    }));
    const walkStrain = calculateDailyStrain(walkingSamples, {
      age: 35,
      sex: 'male',
      restingHr: 50,
    });
    expect(walkStrain.zones.zone1).toBe(0);
    expect(walkStrain.zones.zone2).toBe(0);

    // 10m in each Karvonen %HRR zone (122, 136, 150, 164, 175 bpm)
    const ladder = [122, 136, 150, 164, 175].flatMap((bpm, zIdx) =>
      Array.from({ length: 10 }, (_, m) => ({
        timestamp: base + (zIdx * 10 + m) * 60,
        bpm,
      })),
    );
    const ladderStrain = calculateDailyStrain(ladder, { age: 35, sex: 'male', restingHr: 50 });
    expect(ladderStrain.zones.zone1).toBe(10);
    expect(ladderStrain.zones.zone2).toBe(10);
    expect(ladderStrain.zones.zone3).toBe(10);
    expect(ladderStrain.zones.zone4).toBe(10);
    expect(ladderStrain.zones.zone5).toBe(10);
  });

  it('P0-3: uses Spurr Flex-HR, continuous Keytel Eq2, cycling-safe NEAT, and calibrated resolveActiveCalories priority', () => {
    // 1. Keytel Eq2 continuity (uncalibrated FRIEND norm vs calibrated VO2) & extreme demographic safety
    const uncal = keytelKcalPerMin(145, 70, 35, 'male', null);
    const cal = keytelKcalPerMin(145, 70, 35, 'male', estimateFriendMedianVo2(35, 'male'));
    expect(uncal).toBeCloseTo(cal, 4);
    for (const [age, sex, wt] of [
      [12, 'female', 35],
      [35, 'female', 55],
      [35, 'female', 95],
      [85, 'female', 45],
      [75, 'male', 110],
    ] as const) {
      expect(keytelKcalPerMin(120, wt, age, sex, null)).toBeGreaterThan(2);
    }
    expect(keytelKcalPerMin(140, 95, 35, 'female', null)).toBeGreaterThan(
      keytelKcalPerMin(140, 55, 35, 'female', null),
    );

    // 2. Cycling non-step workout intervals must NOT wipe out walking step NEAT from earlier in the day
    const start = 1765200000;
    const bikeStart = start + 10 * 3600;
    const bikeEnd = bikeStart + 40 * 60;
    const dayHr = Array.from({ length: 300 }, (_, i) => {
      const ts = start + 8 * 3600 + i * 60;
      const inBike = ts >= bikeStart && ts <= bikeEnd;
      return { timestamp: ts, bpm: inBike ? 132 : 70 };
    });
    const profile = { age: 35, sex: 'male' as const, heightCm: 175, weightKg: 70 };
    const withoutNonStep = calculateHrEnergy(dayHr, profile, 51, 35, [], 5000);
    const withNonStep = calculateHrEnergy(dayHr, profile, 51, 35, [], 5000, [
      { startTime: bikeStart, endTime: bikeEnd },
    ]);
    expect(withNonStep!.neatKcal!).toBeGreaterThan(withoutNonStep!.neatKcal! + 100);
    expect(withNonStep!.activeKcal).toBeGreaterThan(withoutNonStep!.activeKcal + 100);

    // 3. resolveActiveCalories trusts HR+NEAT when coverage >= 120m (not overridden by inflated 610 kcal device rest day)
    const restDayHr = Array.from({ length: 240 }, (_, i) => ({
      timestamp: start + i * 60,
      bpm: 68,
    }));
    const unmonitoredWorkout: StoredWorkoutRow = {
      date: '2026-12-10',
      startTime: start + 6 * 3600, // outside HR samples
      endTime: start + 6 * 3600 + 1800,
      sportKey: 'outdoor_running',
      category: 'running',
      sportType: 1,
      durationSec: 1800,
      distanceM: 4000,
      calories: 280,
      avgHr: null,
      maxHr: null,
      minHr: null,
      avgPaceSecPerKm: 450,
      maxSpeedKmh: null,
      steps: null,
      avgCadence: null,
      zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
    };
    const reader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, age: 35, sex: 'male', heightCm: 175, weightKg: 70 }),
      getSleepSessionsByDateRange: () => [],
      getRestingHrRange: () => new Map([['2026-12-10', 51]]),
      getHeartRateByDateRange: () => new Map([['2026-12-10', restDayHr]]),
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map([['2026-12-10', 6000]]),
      getCaloriesByDateRange: () => new Map([['2026-12-10', 610]]), // inflated device sedentary burn
      getWorkoutsByDateRange: () => [],
    };
    const restOv = buildDailyOverview(reader, '2026-12-10', 'Asia/Taipei');
    const restTrends = buildTrends(reader, 7, '2026-12-10', 'default', 'Asia/Taipei');
    expect(restOv.caloriesSource).toBe('heart_rate');
    expect(restOv.activeCalories).toBeGreaterThan(160);
    expect(restOv.activeCalories).toBeLessThan(260);
    expect(restTrends.points.find((p) => p.date === '2026-12-10')!.activeCalories).toBe(
      restOv.activeCalories,
    );

    // Unmonitored workout (zero HR samples during its window) is still credited on top of HR+NEAT
    const readerWithUnmonitored: PulseDataReader = {
      ...reader,
      getWorkoutsByDateRange: () => [unmonitoredWorkout],
    };
    const withUnmonitoredOv = buildDailyOverview(readerWithUnmonitored, '2026-12-10', 'Asia/Taipei');
    expect(withUnmonitoredOv.activeCalories).toBe(restOv.activeCalories + 280);
  });

  it('P1-1: removes sleep-debt double penalty and incorporates NSF efficiency, SOL, and awakenings', () => {
    // 7h27m against 8h30m need (high prior sleep debt): should score >= 80 instead of unfair 72
    const recoveryNight = calculateSleepAnalysis(
      [
        makeSleepRow({
          date: '2026-12-12',
          startTime: 1000,
          endTime: 1000 + 450 * 60,
          inBedStartTs: 1000 - 8 * 60, // 8m SOL
          durationMin: 447,
          deepMin: 57,
          lightMin: 278,
          remMin: 112,
          awakeMin: 3,
          efficiency: 98,
        }),
      ],
      450,
      120, // +60m prior deficit -> 510m sleepNeed
      0,
    );
    expect(recoveryNight.score).toBeGreaterThanOrEqual(80);
    expect(recoveryNight.score).toBeLessThanOrEqual(86);

    // NSF 85% efficiency is "appropriate" (50/100 continuity, not 0/100)
    const eff85 = calculateSleepAnalysis(
      [
        makeSleepRow({
          date: '2026-12-12',
          startTime: 1000,
          endTime: 1000 + 450 * 60,
          durationMin: 450,
          deepMin: 95,
          lightMin: 250,
          remMin: 105,
          awakeMin: 15,
          efficiency: 85,
        }),
      ],
      450,
    );
    expect(eff85.score).toBe(95);

    // Delayed sleep onset (SOL = 60m) + frequent awakenings lower score vs smooth night of same duration
    const smooth = calculateSleepAnalysis(
      [
        makeSleepRow({
          date: '2026-12-12',
          startTime: 1000,
          endTime: 1000 + 450 * 60,
          inBedStartTs: 1000 - 10 * 60,
          durationMin: 450,
          deepMin: 95,
          lightMin: 250,
          remMin: 105,
          awakeMin: 5,
          efficiency: 95,
        }),
      ],
      450,
    );
    const fragmented = calculateSleepAnalysis(
      [
        makeSleepRow({
          date: '2026-12-12',
          startTime: 1000,
          endTime: 1000 + 450 * 60,
          inBedStartTs: 1000 - 60 * 60, // 60m SOL
          durationMin: 450,
          deepMin: 95,
          lightMin: 250,
          remMin: 105,
          awakeMin: 35,
          efficiency: 88,
          stages: [
            { startTime: 1000, endTime: 1000 + 60 * 60, stage: 2 },
            { startTime: 1000 + 60 * 60, endTime: 1000 + 70 * 60, stage: 5 },
            { startTime: 1000 + 70 * 60, endTime: 1000 + 180 * 60, stage: 2 },
            { startTime: 1000 + 180 * 60, endTime: 1000 + 190 * 60, stage: 5 },
            { startTime: 1000 + 190 * 60, endTime: 1000 + 300 * 60, stage: 2 },
            { startTime: 1000 + 300 * 60, endTime: 1000 + 310 * 60, stage: 5 },
            { startTime: 1000 + 310 * 60, endTime: 1000 + 450 * 60, stage: 2 },
          ],
        }),
      ],
      450,
    );
    expect(fragmented.score!).toBeLessThan(smooth.score! - 4);
  });

  it('P1-2: computes 7-day HRV SWC status with MAD outlier resistance and calibration guards', () => {
    const base20 = Array.from({ length: 20 }, (_, i) => 58 + (i % 5)); // ~60 ms
    expect(calculateHrvStatus([60, 61], base20).status).toBe('calibrating');
    expect(calculateHrvStatus([60, 61, 62], base20.slice(0, 10)).status).toBe('calibrating');

    const balanced = calculateHrvStatus([59, 61, 60, 62, 60], base20);
    expect(balanced.status).toBe('balanced');
    expect(balanced.balancedLowMs!).toBeLessThan(balanced.baselineGeoMean!);
    expect(balanced.balancedHighMs!).toBeGreaterThan(balanced.baselineGeoMean!);

    // Positive +8% fitness adaptation stays balanced (not falsely flagged as unbalanced)
    expect(calculateHrvStatus([64, 65, 65, 66, 65], base20).status).toBe('balanced');
    // Mild drop (-9%) -> unbalanced_low; severe drop (-18%) -> low
    expect(calculateHrvStatus([54, 55, 54, 55, 54], base20).status).toBe('unbalanced_low');
    expect(calculateHrvStatus([48, 49, 48, 50, 48], base20).status).toBe('low');
    // Markedly elevated (+20%) -> unbalanced_high
    expect(calculateHrvStatus([72, 74, 73, 72, 73], base20).status).toBe('unbalanced_high');

    // Single loose-strap artifact (250 ms) in 60d baseline must not hide a real drop via MAD Winsorization
    const withArtifact = [...base20, 250];
    expect(calculateHrvStatus([48, 49, 48, 50, 48], withArtifact).status).toBe('low');
  });

  it('P2-1: applies chronological clamped EWMA to VO2 max (oldest -> newest, resistant to single outliers)', () => {
    // Progressive improvement [40, 40, 40, 44, 45]: unweighted 5-run median stays stuck at 40.0,
    // while chronological EWMA immediately responds to the recent stronger runs (> 41.0)
    const improving = aggregateVo2MaxEwma([40, 40, 40, 44, 45]);
    expect(improving).toBeGreaterThan(41.0);
    expect(improving).toBeLessThan(44.0);

    // Single bad/hot-day outlier (-15 mL/kg/min) is clamped to max -2.5 * 0.30 = -0.75 drop
    const withOutlier = aggregateVo2MaxEwma([45, 45, 45, 30]);
    expect(withOutlier).toBeCloseTo(44.25, 2);

    // calculateCardioFitness reverses newest-first workouts into chronological order
    const mkRun = (dayOffset: number, distM: number, avgHr: number): StoredWorkoutRow => {
      const startTime = 1796000000 + dayOffset * 86400;
      return {
        date: shiftIsoDate('2026-12-01', dayOffset),
        startTime,
        endTime: startTime + 1800,
        sportKey: 'outdoor_running',
        category: 'running',
        sportType: 1,
        durationSec: 1800,
        distanceM: distM,
        calories: 380,
        avgHr,
        maxHr: avgHr + 15,
        minHr: 115,
        avgPaceSecPerKm: Math.round(1800 / (distM / 1000)),
        maxSpeedKmh: 12,
        steps: 4500,
        avgCadence: 155,
        zonesSec: { warmup: 60, fatBurn: 300, aerobic: 840, anaerobic: 600, extreme: 0 },
      };
    };
    const runs = [
      mkRun(0, 4200, 158), // older slower run
      mkRun(3, 4200, 158),
      mkRun(6, 5000, 152), // newer faster run
      mkRun(9, 5200, 150), // newest fastest run
    ];
    const fitForward = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: 52,
      workouts: runs,
    });
    const fitReversed = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: 52,
      workouts: [...runs].reverse(),
    });
    expect(fitForward.vo2Max).toBe(fitReversed.vo2Max);
    expect(fitForward.calibratedRunsCount).toBe(4);
  });

  it('P2-2: detects early/mid/late overnight HR dip timing with 15-min smoothing and cross-midnight wiring', () => {
    const sleepStart = 1765292400; // 23:00
    const sleepEnd = sleepStart + 7 * 3600; // 06:00 (7h = 420m)

    const buildNight = (nadirMin: number) =>
      Array.from({ length: 84 }, (_, i) => {
        const min = i * 5;
        const dist = Math.abs(min - nadirMin);
        const bpm = Math.round(48 + Math.min(12, dist / 20));
        return { timestamp: sleepStart + min * 60, bpm };
      });

    const early = calculateOvernightHrDip(buildNight(120), sleepStart, sleepEnd); // 2h into 7h (~29%)
    expect(early?.status).toBe('early');
    expect(early?.nadirPct).toBeLessThanOrEqual(50);

    const mid = calculateOvernightHrDip(buildNight(260), sleepStart, sleepEnd); // ~62%
    expect(mid?.status).toBe('mid');

    const late = calculateOvernightHrDip(buildNight(380), sleepStart, sleepEnd); // ~90%
    expect(late?.status).toBe('late');
    expect(late?.nadirPct).toBeGreaterThan(75);

    // Single noisy 30 bpm optical spike at minute 390 cannot override genuine early nadir
    const earlyWithSpike = buildNight(120);
    earlyWithSpike[78] = { timestamp: sleepStart + 390 * 60, bpm: 30 };
    expect(calculateOvernightHrDip(earlyWithSpike, sleepStart, sleepEnd)?.status).toBe('early');

    // Sparse samples (< 12) return null
    expect(calculateOvernightHrDip(earlyWithSpike.slice(0, 6), sleepStart, sleepEnd)).toBeNull();
  });
});
