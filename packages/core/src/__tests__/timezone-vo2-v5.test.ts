import { describe, expect, it } from 'vitest';
import {
  buildDailyOverview,
  buildDailyOverviewAsync,
  buildTrends,
  buildTrendsAsync,
  calculateCardioFitness,
  calculateHealthMonitor,
  calculateRecovery,
  calculateSleepRegularity,
  calculateTravelStatus,
  circularTzShiftMin,
  dedupeStoredWorkouts,
  DEFAULT_USER_PROFILE,
  evaluateWorkoutVo2Detailed,
  floorToLocalHourWithOffset,
  formatDateWithTzOffset,
  formatUtcOffset,
  isHillyForVo2,
  normalizeTzOffsetMin,
  runningOxygenCostCoef,
  parseHeartRateSamples,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSportRecords,
  parseStepsRecords,
  PulseDataReader,
  shiftIsoDate,
  StoredSleepRow,
  StoredWorkoutRow,
  WorkoutRecord,
  WorkoutVo2Context,
} from '../index.js';

function makeRunWorkout(overrides: Partial<WorkoutRecord> = {}): WorkoutRecord {
  const startTime = overrides.startTime ?? Math.floor(Date.parse('2026-12-10T00:00:00Z') / 1000);
  const durationSec = overrides.durationSec ?? 1800; // 30 min
  return {
    startTime,
    endTime: startTime + durationSec,
    sportKey: 'outdoor_running',
    category: 'outdoor_running',
    sportType: 1,
    durationSec,
    distanceM: 5000, // 5 km -> 166.7 m/min (6:00/km)
    calories: 360,
    avgHr: 155,
    maxHr: 172,
    minHr: 112,
    avgPaceSecPerKm: 360,
    maxSpeedKmh: 12.2,
    steps: 4950,
    avgCadence: 165,
    zonesSec: { warmup: 120, fatBurn: 360, aerobic: 900, anaerobic: 360, extreme: 60 },
    ...overrides,
  };
}

function makeWalkWorkout(overrides: Partial<WorkoutRecord> = {}): WorkoutRecord {
  const startTime = overrides.startTime ?? Math.floor(Date.parse('2026-12-10T00:00:00Z') / 1000);
  const durationSec = overrides.durationSec ?? 1200; // 20 min
  return {
    startTime,
    endTime: startTime + durationSec,
    sportKey: 'outdoor_walking',
    category: 'outdoor_walking',
    sportType: 2,
    durationSec,
    distanceM: 2000, // 100 m/min (6.0 km/h brisk walk)
    calories: 140,
    avgHr: 118,
    maxHr: 130,
    minHr: 88,
    avgPaceSecPerKm: 600,
    maxSpeedKmh: 6.8,
    steps: 2600,
    avgCadence: 124,
    zonesSec: { warmup: 600, fatBurn: 400, aerobic: 0, anaerobic: 0, extreme: 0 },
    ...overrides,
  };
}

const DEFAULT_VO2_CTX: WorkoutVo2Context = {
  actualAge: 32,
  sex: 'male',
  maxHrUsed: 186,
  restingHrUsed: 52,
  weightKg: 70,
};

describe('Elevation-Filtered VO2 max (Zero Misjudgment & Zero Regression)', () => {
  it('preserves 100% identical VO2 max for legacy null-elevation workouts', () => {
    const legacyRun = makeRunWorkout({ elevationGainM: null, elevationLossM: null });
    const undefinedElevRun = makeRunWorkout();
    const resLegacy = evaluateWorkoutVo2Detailed(legacyRun, DEFAULT_VO2_CTX);
    const resUndefined = evaluateWorkoutVo2Detailed(undefinedElevRun, DEFAULT_VO2_CTX);

    expect(resLegacy.excludedByElevation).toBe(false);
    expect(resLegacy.estimate).not.toBeNull();
    expect(resLegacy.estimate).toEqual(resUndefined.estimate);
    expect(resLegacy.estimate!.vo2Max).toBeGreaterThan(40);
    expect(resLegacy.estimate!.vo2Max).toBeLessThan(60);
  });

  it('allows flat city runs with realistic GPS noise, highway bridges, and short-run jitter', () => {
    const baseline = evaluateWorkoutVo2Detailed(makeRunWorkout(), DEFAULT_VO2_CTX).estimate!;

    // 5 km riverside run with 45m GPS jitter (9 m/km)
    const riverside = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ elevationGainM: 45, elevationLossM: 42 }),
      DEFAULT_VO2_CTX,
    );
    expect(riverside.excludedByElevation).toBe(false);
    expect(riverside.estimate).toEqual(baseline);

    // 5 km city loop with 2 bridges (100m gain, 95m loss -> 20 m/km, 0.1% net)
    const cityBridges = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ elevationGainM: 100, elevationLossM: 95 }),
      DEFAULT_VO2_CTX,
    );
    expect(cityBridges.excludedByElevation).toBe(false);
    expect(cityBridges.estimate).toEqual(baseline);

    // Short 1.55 km flat run with 48m GPS jitter (31 m/km, but < 50m absolute floor -> allowed!)
    const shortJitter = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ durationSec: 930, distanceM: 1550, elevationGainM: 48, elevationLossM: 46 }),
      DEFAULT_VO2_CTX,
    );
    expect(shortJitter.excludedByElevation).toBe(false);
    expect(shortJitter.estimate).not.toBeNull();
  });

  it('excludes genuinely hilly loops, one-way uphills, AND steep one-way downhills (preventing false VO2 inflation)', () => {
    // 1. Hilly loop: 5 km with 180m climb & 180m descent (36 m/km > 30, >= 50m; net grade 0%)
    const hillyLoop = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ elevationGainM: 180, elevationLossM: 180 }),
      DEFAULT_VO2_CTX,
    );
    expect(hillyLoop.estimate).toBeNull();
    expect(hillyLoop.excludedByElevation).toBe(true);

    // 2. One-way uphill: 5 km with 130m climb & 10m descent (26 m/km <= 30, BUT net grade 2.4% > 2.0%)
    const oneWayUphill = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ elevationGainM: 130, elevationLossM: 10 }),
      DEFAULT_VO2_CTX,
    );
    expect(oneWayUphill.estimate).toBeNull();
    expect(oneWayUphill.excludedByElevation).toBe(true);

    // 3. Steep one-way downhill: 5 km fast downhill (10m gain, 140m loss -> net 2.6% > 2.0%)
    const oneWayDownhill = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ avgHr: 138, elevationGainM: 10, elevationLossM: 140 }),
      DEFAULT_VO2_CTX,
    );
    expect(oneWayDownhill.estimate).toBeNull();
    expect(oneWayDownhill.excludedByElevation).toBe(true);
  });

  it('ignores physically impossible GPS altitude glitches (> distanceM) instead of falsely excluding flat runs', () => {
    // GPS initialized at 0m and jumped to 4500m on a 3 km flat run
    const glitchRun = makeRunWorkout({
      distanceM: 3000,
      durationSec: 1080,
      elevationGainM: 4500,
      elevationLossM: 25,
    });
    expect(isHillyForVo2(glitchRun, 'running')).toBe(false);
    const evalRes = evaluateWorkoutVo2Detailed(glitchRun, DEFAULT_VO2_CTX);
    expect(evalRes.excludedByElevation).toBe(false);
    expect(evalRes.estimate).not.toBeNull();
  });

  it('filters hilly brisk walks (> 25 m/km & >= 40m) while keeping flat Rockport walks and never mislabeling ineligible workouts', () => {
    const flatWalk = evaluateWorkoutVo2Detailed(
      makeWalkWorkout({ elevationGainM: 30, elevationLossM: 28 }),
      DEFAULT_VO2_CTX,
    );
    expect(flatWalk.excludedByElevation).toBe(false);
    expect(flatWalk.estimate?.method).toBe('walking_calibrated');

    const hillyWalk = evaluateWorkoutVo2Detailed(
      makeWalkWorkout({ elevationGainM: 70, elevationLossM: 68 }), // 35 m/km > 25, >= 40m
      DEFAULT_VO2_CTX,
    );
    expect(hillyWalk.estimate).toBeNull();
    expect(hillyWalk.excludedByElevation).toBe(true);

    // Short 8-min hilly run fails duration guard -> excludedByElevation MUST stay false
    const shortHilly = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ durationSec: 480, distanceM: 1200, elevationGainM: 120, elevationLossM: 120 }),
      DEFAULT_VO2_CTX,
    );
    expect(shortHilly.estimate).toBeNull();
    expect(shortHilly.excludedByElevation).toBe(false);

    // Trail running is already excluded by sport type -> excludedByElevation MUST stay false
    const trail = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ sportKey: 'trail_running', category: 'trail_running', elevationGainM: 300 }),
      DEFAULT_VO2_CTX,
    );
    expect(trail.estimate).toBeNull();
    expect(trail.excludedByElevation).toBe(false);
  });

  it('skips hilly runs in 60-day calculateCardioFitness median and accurately counts excludedHillyWorkoutsCount', () => {
    const baseTs = Math.floor(Date.parse('2026-12-01T00:00:00Z') / 1000);
    const flatRun = makeRunWorkout({
      startTime: baseTs + 86400,
      avgHr: 150,
      elevationGainM: 25,
      elevationLossM: 24,
    });
    const hillyUphillSlow = makeRunWorkout({
      startTime: baseTs + 2 * 86400,
      avgHr: 175,
      distanceM: 4200, // much slower uphill -> would drag VO2 way down if included!
      elevationGainM: 260,
      elevationLossM: 40,
    });
    const hillyDownhillFast = makeRunWorkout({
      startTime: baseTs + 3 * 86400,
      avgHr: 140,
      distanceM: 6000, // artificially fast downhill -> would falsely inflate VO2 if included!
      elevationGainM: 15,
      elevationLossM: 250,
    });

    const mixedFitness = calculateCardioFitness({
      age: 32,
      sex: 'male',
      weightKg: 70,
      restingHrBaseline: 52,
      workouts: [flatRun, hillyUphillSlow, hillyDownhillFast],
    });
    const flatOnlyFitness = calculateCardioFitness({
      age: 32,
      sex: 'male',
      weightKg: 70,
      restingHrBaseline: 52,
      workouts: [flatRun],
    });

    expect(mixedFitness.method).toBe('running_calibrated');
    expect(mixedFitness.calibratedRunsCount).toBe(1);
    expect(mixedFitness.excludedHillyWorkoutsCount).toBe(2);
    expect(mixedFitness.vo2Max).toBe(flatOnlyFitness.vo2Max);

    // When ONLY hilly runs exist, returns insufficient with count = 2
    const onlyHilly = calculateCardioFitness({
      age: 32,
      sex: 'male',
      weightKg: 70,
      restingHrBaseline: 52,
      workouts: [hillyUphillSlow, hillyDownhillFast],
    });
    expect(onlyHilly.vo2Max).toBeNull();
    expect(onlyHilly.method).toBe('insufficient');
    expect(onlyHilly.excludedHillyWorkoutsCount).toBe(2);
  });

  it('applies continuous slow-jogging economy ramp below 134 m/min while keeping >= 134 m/min pure ACSM', () => {
    // At and above ACSM lower validity bound (134 m/min ≈ 8.0 km/h, 7'30"/km): exact 0.200
    expect(runningOxygenCostCoef(134)).toBeCloseTo(0.2, 6);
    expect(runningOxygenCostCoef(166.7)).toBeCloseTo(0.2, 6);
    expect(runningOxygenCostCoef(220)).toBeCloseTo(0.2, 6);

    // At 90 m/min (~5.4 km/h): +10% economy cost -> 0.220
    expect(runningOxygenCostCoef(90)).toBeCloseTo(0.22, 6);
    // Midpoint (112 m/min ≈ 6.7 km/h): 0.210
    expect(runningOxygenCostCoef(112)).toBeCloseTo(0.21, 6);

    // Net oxygen cost c(v)*v and estimated VO2 max remain strictly monotonically increasing
    let prevNet = 0;
    let prevVo2 = 0;
    const ctx = { actualAge: 35, sex: 'male' as const, maxHrUsed: 184, restingHrUsed: 51.2, weightKg: 70 };
    for (const v of [90, 100, 110, 116, 125, 134, 145, 165, 200]) {
      const net = runningOxygenCostCoef(v) * v;
      expect(net).toBeGreaterThan(prevNet);
      prevNet = net;

      const est = evaluateWorkoutVo2Detailed(
        makeRunWorkout({ durationSec: 1800, distanceM: Math.round(v * 30), avgHr: 155 }),
        ctx,
      ).estimate!;
      expect(est.vo2Max).toBeGreaterThan(prevVo2);
      prevVo2 = est.vo2Max;
    }

    // Real-world slow jog: 3.01 km in 26.0 min (116 m/min, 8'37"/km) @ 157 bpm -> 33.8 (vs 32.6 raw ACSM)
    const slowJog = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ durationSec: 1558, distanceM: 3013, avgHr: 157, maxHr: 169, avgCadence: 153 }),
      ctx,
    ).estimate!;
    expect(slowJog.vo2Max).toBeCloseTo(33.8, 1);

    // Standard run >= 134 m/min (5.0 km in 30 min = 166.7 m/min, 6'00"/km) @ 155 bpm -> exact ACSM 46.1
    const stdRun = evaluateWorkoutVo2Detailed(
      makeRunWorkout({ durationSec: 1800, distanceM: 5000, avgHr: 155 }),
      ctx,
    ).estimate!;
    const expectedPureAcsm = Math.round((3.5 + (0.2 * (5000 / 30)) / ((155 - 51.2) / (184 - 51.2))) * 10) / 10;
    expect(stdRun.vo2Max).toBe(expectedPureAcsm);
  });
});

describe('Advanced Workout Parser & Deduplication Field Donation', () => {
  it('parses Mi Fitness elevation, training effect, recovery time, normalized stride, GCT, and timezone', () => {
    const startSec = Math.floor(Date.parse('2026-12-10T01:00:00Z') / 1000);
    const records = parseSportRecords([
      {
        key: 'outdoor_running',
        category: 'outdoor_running',
        time: startSec,
        value: JSON.stringify({
          start_time: startSec,
          end_time: startSec + 1800,
          duration: 1800,
          distance: 5200,
          calories: 380,
          avg_hrm: 152,
          max_hrm: 170,
          avg_cadence: 168,
          rise_height: 170.54,
          fall_height: 168.22,
          train_effect: 3.64,
          anaerobic_effect: 1.25,
          recover_time: 24,
          avg_stride: 1.08, // meters -> normalized to 108 cm
          avg_ground_contact_time: 246,
          timezone: 36, // 36 * 15 = +540 min (UTC+9 Tokyo)
        }),
      },
      {
        key: 'outdoor_walking',
        category: 'outdoor_walking',
        time: startSec + 7200,
        value: JSON.stringify({
          start_time: startSec + 7200,
          end_time: startSec + 9000,
          duration: 1800,
          distance: 2000,
          avg_stride: 74, // already cm -> kept as 74 cm
          aerobic_effect: 1.8,
          recovery_time: 8,
          zone_offset: -28800, // UTC-8
        }),
      },
    ]);

    expect(records).toHaveLength(2);
    const run = records.find((r) => r.sportKey === 'outdoor_running')!;
    expect(run.elevationGainM).toBe(170.5);
    expect(run.elevationLossM).toBe(168.2);
    expect(run.aerobicEffect).toBe(3.6);
    expect(run.anaerobicEffect).toBe(1.3);
    expect(run.recoveryTimeHours).toBe(24);
    expect(run.avgStrideCm).toBe(108);
    expect(run.avgGroundContactMs).toBe(246);
    expect(run.tzOffsetMin).toBe(540);

    const walk = records.find((r) => r.sportKey === 'outdoor_walking')!;
    expect(walk.avgStrideCm).toBe(74);
    expect(walk.aerobicEffect).toBe(1.8);
    expect(walk.recoveryTimeHours).toBe(8);
    expect(walk.tzOffsetMin).toBe(-480);
  });

  it('donates rich elevation, training effect, and timezone fields across deduplicated workout duplicates', () => {
    const startSec = 1765328400;
    const primary: WorkoutRecord = makeRunWorkout({
      startTime: startSec,
      elevationGainM: null,
      aerobicEffect: null,
      recoveryTimeHours: null,
      tzOffsetMin: null,
    });
    const donor: WorkoutRecord = makeRunWorkout({
      startTime: startSec + 10,
      avgHr: null, // lower richness score on HR, so primary wins, but donor carries elevation & effects
      zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
      elevationGainM: 92,
      elevationLossM: 90,
      aerobicEffect: 3.5,
      recoveryTimeHours: 18,
      avgStrideCm: 109,
      tzOffsetMin: 480,
    });

    const deduped = dedupeStoredWorkouts([primary, donor]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].avgHr).toBe(155);
    expect(deduped[0].elevationGainM).toBe(92);
    expect(deduped[0].elevationLossM).toBe(90);
    expect(deduped[0].aerobicEffect).toBe(3.5);
    expect(deduped[0].recoveryTimeHours).toBe(18);
    expect(deduped[0].avgStrideCm).toBe(109);
    expect(deduped[0].tzOffsetMin).toBe(480);
  });
});

describe('Timezone Normalization, Local Attribution & Cross-Timezone Travel Protection', () => {
  it('normalizes zone_offset seconds and timezone 15-min ticks and handles firmware default-zero bug', () => {
    expect(normalizeTzOffsetMin({ zoneOffsetSec: 28800 })).toBe(480);
    expect(normalizeTzOffsetMin({ zoneOffsetSec: -28800 })).toBe(-480);
    expect(normalizeTzOffsetMin({ zoneOffsetSec: 19800 })).toBe(330); // UTC+5:30 India
    expect(normalizeTzOffsetMin({ tzIn15Min: 32 })).toBe(480);
    expect(normalizeTzOffsetMin({ tzIn15Min: 36 })).toBe(540);
    expect(normalizeTzOffsetMin({ tzIn15Min: -32 })).toBe(-480);
    expect(normalizeTzOffsetMin({ zoneOffsetSec: 0, tzIn15Min: 32 })).toBe(480);
    expect(normalizeTzOffsetMin({ zoneOffsetSec: 28800, tzIn15Min: 0 })).toBe(480);
    expect(normalizeTzOffsetMin({ zoneOffsetSec: 0, tzIn15Min: 0 })).toBe(0);
    expect(normalizeTzOffsetMin({ zoneOffsetSec: 999999, tzIn15Min: 200 })).toBeNull();

    expect(formatUtcOffset(480)).toBe('UTC+8');
    expect(formatUtcOffset(-480)).toBe('UTC-8');
    expect(formatUtcOffset(330)).toBe('UTC+5:30');
    expect(formatUtcOffset(0)).toBe('UTC+0');
  });

  it('attributes LA evening records to LA local calendar date even when fallback timeZone is Asia/Taipei', () => {
    // 2026-12-08 21:30 in Los Angeles (UTC-8) == 2026-12-09 05:30 UTC == 2026-12-09 13:30 in Taipei!
    const laEveningSec = Math.floor(Date.parse('2026-12-09T05:30:00Z') / 1000);
    expect(formatDateWithTzOffset(laEveningSec, -480, 'Asia/Taipei')).toBe('2026-12-08');
    expect(formatDateWithTzOffset(laEveningSec, null, 'Asia/Taipei')).toBe('2026-12-09');

    // Half-hour offset (UTC+5:30 Kolkata): 2026-12-09 05:45 UTC = 11:15 IST -> floor to 11:00 IST = 05:30 UTC
    const kolkataSampleSec = Math.floor(Date.parse('2026-12-09T05:45:00Z') / 1000);
    expect(floorToLocalHourWithOffset(kolkataSampleSec, 330, 'Asia/Taipei')).toBe(
      Math.floor(Date.parse('2026-12-09T05:30:00Z') / 1000),
    );

    // Parsers honor envelope zoneOffset for RHR local date, HR, steps, and sleep
    const rhr = parseRestingHeartRateSamples(
      [
        {
          key: 'resting_heart_rate',
          time: laEveningSec,
          zoneOffset: -28800,
          value: JSON.stringify({ bpm: 53, time: laEveningSec }),
        },
      ],
      'Asia/Taipei',
    );
    expect(rhr).toHaveLength(1);
    expect(rhr[0].date).toBe('2026-12-08');
    expect(rhr[0].tzOffsetMin).toBe(-480);

    const hr = parseHeartRateSamples([
      {
        key: 'heart_rate',
        time: laEveningSec,
        zoneOffset: -28800,
        value: JSON.stringify({ bpm: 72, time: laEveningSec }),
      },
    ]);
    expect(hr[0].tzOffsetMin).toBe(-480);

    const steps = parseStepsRecords(
      [
        {
          key: 'steps',
          time: laEveningSec,
          zoneOffset: -28800,
          value: JSON.stringify({ steps: 500, time: laEveningSec }),
        },
      ],
      'Asia/Taipei',
    );
    expect(steps[0].tzOffsetMin).toBe(-480);

    const sleep = parseSleepSessions([
      {
        key: 'sleep',
        time: laEveningSec,
        zoneOffset: -28800,
        value: JSON.stringify({
          bedtime: laEveningSec - 8 * 3600,
          wake_up_time: laEveningSec,
          duration: 460,
          sleep_deep_duration: 100,
          sleep_light_duration: 260,
          sleep_rem_duration: 100,
          sleep_awake_duration: 20,
          timezone: -32,
        }),
      },
    ]);
    expect(sleep[0].tzOffsetMin).toBe(-480);
  });

  it('computes circular circadian shift across International Date Line and guards against 1h DST, regional hops, and glitches', () => {
    // Pacific crossing: Taipei (+480) -> LA (-480) is +8h eastward (NOT 16h!)
    expect(circularTzShiftMin(480, -480)).toBe(480);
    // LA (-480) -> Taipei (+480) is -8h westward
    expect(circularTzShiftMin(-480, 480)).toBe(-480);
    // Taipei (+480) -> London (0) is -8h westward
    expect(circularTzShiftMin(480, 0)).toBe(-480);
    // Taipei (+480) -> Tokyo (+540) is +1h
    expect(circularTzShiftMin(480, 540)).toBe(60);

    // 1. Taipei -> LA: active for 7 days (eastward: ceil(8 / 1.2) = 7), expires on day 7
    const tpeToLa = [
      { date: '2026-12-01', tzOffsetMin: 480 },
      { date: '2026-12-02', tzOffsetMin: 480 },
      { date: '2026-12-03', tzOffsetMin: 480 },
      { date: '2026-12-04', tzOffsetMin: -480 }, // Arrival day 0
      { date: '2026-12-05', tzOffsetMin: -480 }, // Day 1
    ];
    const arrivalStatus = calculateTravelStatus(tpeToLa, '2026-12-05');
    expect(arrivalStatus.active).toBe(true);
    expect(arrivalStatus.direction).toBe('eastward');
    expect(arrivalStatus.circadianShiftHours).toBe(8);
    expect(arrivalStatus.originOffsetMin).toBe(480);
    expect(arrivalStatus.currentOffsetMin).toBe(-480);
    expect(arrivalStatus.daysSinceArrival).toBe(1);
    expect(arrivalStatus.estimatedAdaptationDays).toBe(7);
    expect(arrivalStatus.remainingAdaptationDays).toBe(6);

    // Day 7 after arrival (2026-12-11) -> fully adapted, inactive!
    const adaptedHistory = [
      ...tpeToLa,
      { date: '2026-12-10', tzOffsetMin: -480 },
      { date: '2026-12-11', tzOffsetMin: -480 },
    ];
    expect(calculateTravelStatus(adaptedHistory, '2026-12-11').active).toBe(false);

    // 2. LA -> Taipei: westward 8h -> ceil(8 / 1.5) = 6 days
    const laToTpe = [
      { date: '2026-12-01', tzOffsetMin: -480 },
      { date: '2026-12-02', tzOffsetMin: -480 },
      { date: '2026-12-03', tzOffsetMin: 480 },
    ];
    const homeStatus = calculateTravelStatus(laToTpe, '2026-12-03');
    expect(homeStatus.active).toBe(true);
    expect(homeStatus.direction).toBe('westward');
    expect(homeStatus.circadianShiftHours).toBe(-8);
    expect(homeStatus.estimatedAdaptationDays).toBe(6);

    // 3. 1-hour DST or Taipei -> Tokyo NEVER triggers
    const tokyoTrip = [
      { date: '2026-12-01', tzOffsetMin: 480 },
      { date: '2026-12-02', tzOffsetMin: 480 },
      { date: '2026-12-03', tzOffsetMin: 540 },
    ];
    expect(calculateTravelStatus(tokyoTrip, '2026-12-03').active).toBe(false);

    // 4. Single-day firmware glitch followed by return to normal offset NEVER false-triggers
    const glitchHistory = [
      { date: '2026-12-01', tzOffsetMin: 480 },
      { date: '2026-12-02', tzOffsetMin: 480 },
      { date: '2026-12-03', tzOffsetMin: -300 }, // single glitch day
      { date: '2026-12-04', tzOffsetMin: 480 },
    ];
    expect(calculateTravelStatus(glitchHistory, '2026-12-04').active).toBe(false);

    // 5. 1-day layover (Taipei -> Dubai -> London) still detects origin Taipei -> London (-8h westward)
    const layoverTrip = [
      { date: '2026-12-01', tzOffsetMin: 480 },
      { date: '2026-12-02', tzOffsetMin: 480 },
      { date: '2026-12-03', tzOffsetMin: 240 }, // 1-day Dubai layover
      { date: '2026-12-04', tzOffsetMin: 0 }, // London arrival
    ];
    const layoverStatus = calculateTravelStatus(layoverTrip, '2026-12-04');
    expect(layoverStatus.active).toBe(true);
    expect(layoverStatus.originOffsetMin).toBe(480);
    expect(layoverStatus.currentOffsetMin).toBe(0);
    expect(layoverStatus.direction).toBe('westward');
    expect(layoverStatus.circadianShiftHours).toBe(-8);
  });

  it('prevents Sleep Regularity SD explosion when flying between Taipei and Los Angeles', () => {
    // 5 nights in Taipei (23:00–07:00 local, UTC+8) + 5 nights in LA (23:00–07:00 local, UTC-8)
    const nights: Array<{ date: string; startTime: number; endTime: number; tzOffsetMin: number }> = [];
    for (let i = 0; i < 5; i++) {
      const wakeDate = shiftIsoDate('2026-12-01', i);
      const prevDate = shiftIsoDate(wakeDate, -1);
      nights.push({
        date: wakeDate,
        startTime: Math.floor(Date.parse(`${prevDate}T23:00:00+08:00`) / 1000),
        endTime: Math.floor(Date.parse(`${wakeDate}T07:00:00+08:00`) / 1000),
        tzOffsetMin: 480,
      });
    }
    for (let i = 5; i < 10; i++) {
      const wakeDate = shiftIsoDate('2026-12-01', i);
      const prevDate = shiftIsoDate(wakeDate, -1);
      nights.push({
        date: wakeDate,
        startTime: Math.floor(Date.parse(`${prevDate}T23:00:00-08:00`) / 1000),
        endTime: Math.floor(Date.parse(`${wakeDate}T07:00:00-08:00`) / 1000),
        tzOffsetMin: -480,
      });
    }

    const tzAware = calculateSleepRegularity(nights, 'Asia/Taipei')!;
    const naive = calculateSleepRegularity(
      nights.map(({ date, startTime, endTime }) => ({ date, startTime, endTime })),
      'Asia/Taipei',
    )!;

    expect(tzAware.avgStdMin).toBe(0);
    expect(tzAware.score).toBe(100);
    expect(tzAware.status).toBe('consistent');
    expect(naive.avgStdMin).toBeGreaterThan(200);
    expect(naive.score).toBeLessThan(20);
  });

  it('applies gentle jet-lag damping in Recovery & Health Monitor while still alerting on severe illness/fever', () => {
    const baseHrv = Array(20).fill(65);
    const baseRhr = Array(20).fill(52);

    // Mild jet lag dip (HRV drops from 65 -> 52, RHR bumps 52 -> 56, sleep 55)
    const mildNormal = calculateRecovery({
      hrvMs: 52,
      restingHrBpm: 56,
      sleepScore: 55,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
    });
    const mildProtected = calculateRecovery({
      hrvMs: 52,
      restingHrBpm: 56,
      sleepScore: 55,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: true,
    });
    expect(mildProtected.score!).toBeGreaterThan(mildNormal.score!);
    expect(mildProtected.zone).toBe('yellow');
    expect(mildProtected.notes).toContain('jet_lag_protected');

    // Positive HRV/RHR is NEVER altered by jet-lag damping
    const greatProtected = calculateRecovery({
      hrvMs: 80,
      restingHrBpm: 49,
      sleepScore: 90,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: true,
    });
    const greatNormal = calculateRecovery({
      hrvMs: 80,
      restingHrBpm: 49,
      sleepScore: 90,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
    });
    expect(greatProtected.score).toBe(greatNormal.score);
    expect(greatProtected.notes).not.toContain('jet_lag_protected');

    // Severe fever during travel STILL hits Red Recovery!
    const severeFever = calculateRecovery({
      hrvMs: 36,
      restingHrBpm: 63,
      sleepScore: 40,
      spo2Avg: 93,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: true,
    });
    expect(severeFever.zone).toBe('red');
    expect(severeFever.score!).toBeLessThanOrEqual(33);

    // Health Monitor: single elevated RHR watch is suppressed during jet lag...
    const marginalWatchNormal = calculateHealthMonitor({
      hrvMs: 60,
      restingHrBpm: 58, // +6 bpm (+2.4 SD -> single RHR alert = watch)
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
    });
    const marginalWatchProtected = calculateHealthMonitor({
      hrvMs: 60,
      restingHrBpm: 58,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: true,
    });
    expect(marginalWatchNormal.status).toBe('watch');
    expect(marginalWatchProtected.status).toBe('normal');

    // ...but severe multi-signal RHR+HRV illness OR low SpO2 STILL alerts immediately!
    const severeAlertProtected = calculateHealthMonitor({
      hrvMs: 44,
      restingHrBpm: 60,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: true,
    });
    expect(severeAlertProtected.status).toBe('alert');
    expect(severeAlertProtected.recommendRest).toBe(true);

    const lowSpo2Protected = calculateHealthMonitor({
      hrvMs: 62,
      restingHrBpm: 53,
      overnightSpo2Median: 92.5,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: true,
    });
    expect(lowSpo2Protected.status).toBe('alert');

    // Elevated respiratory rate watch is ALSO preserved during travel
    const breathWatchProtected = calculateHealthMonitor({
      hrvMs: 62,
      restingHrBpm: 53,
      breathRate: 21.5,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
      jetLagProtection: true,
    });
    expect(breathWatchProtected.status).toBe('watch');
  });

  it('keeps buildDailyOverview, buildDailyOverviewAsync, buildTrends, and buildTrendsAsync 100% consistent during cross-timezone travel', async () => {
    const endDate = '2026-12-10';
    const sleepRows: StoredSleepRow[] = [];
    const rhrMap = new Map<string, number>();

    // 10 baseline days in Taipei (+480), then 2 travel days in LA (-480) with mild jet-lag HRV/RHR dip
    for (let i = 11; i >= 0; i--) {
      const d = shiftIsoDate(endDate, -i);
      const prev = shiftIsoDate(d, -1);
      const isLa = i <= 1;
      const tzOffsetMin = isLa ? -480 : 480;
      const tzSuffix = isLa ? '-08:00' : '+08:00';
      const startTime = Math.floor(Date.parse(`${prev}T23:00:00${tzSuffix}`) / 1000);
      const endTime = Math.floor(Date.parse(`${d}T06:30:00${tzSuffix}`) / 1000);
      const hrv = isLa ? 52 : 66;
      const rhr = isLa ? 56 : 51;
      rhrMap.set(d, rhr);
      sleepRows.push({
        startTime,
        endTime,
        date: d,
        durationMin: 435,
        deepMin: 90,
        lightMin: 245,
        remMin: 100,
        awakeMin: 15,
        efficiency: 96,
        stages: [],
        avgHrvMs: hrv,
        minHrvMs: hrv - 10,
        maxHrvMs: hrv + 12,
        hrvAnalysisTimeSec: 20000,
        avgHr: rhr,
        tzOffsetMin,
      });
    }

    const hillyRun: StoredWorkoutRow = {
      ...makeRunWorkout({
        startTime: Math.floor(Date.parse('2026-12-10T08:00:00-08:00') / 1000),
        elevationGainM: 220,
        elevationLossM: 215,
        aerobicEffect: 4.0,
        recoveryTimeHours: 28,
        tzOffsetMin: -480,
      }),
      date: endDate,
    };

    const syncDb: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, age: 32, sex: 'male', weightKg: 70 }),
      getHeartRateByDateRange: () => new Map(),
      getRestingHrRange: (s, e) => {
        const out = new Map<string, number>();
        for (const [k, v] of rhrMap.entries()) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSleepSessionsByDateRange: (s, e) => sleepRows.filter((r) => r.date >= s && r.date <= e),
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: (s, e) =>
        [hillyRun].filter((w) => w.date >= s && w.date <= e),
    };

    const asyncDb = {
      getUserProfile: async () => syncDb.getUserProfile(),
      getHeartRateByDateRange: async (s: string, e: string) => syncDb.getHeartRateByDateRange(s, e),
      getRestingHrRange: async (s: string, e: string) => syncDb.getRestingHrRange(s, e),
      getSleepSessionsByDateRange: async (s: string, e: string) =>
        syncDb.getSleepSessionsByDateRange(s, e),
      getSpO2ByDateRange: async (s: string, e: string) => syncDb.getSpO2ByDateRange(s, e),
      getSpO2SamplesByTimestampRange: async (s: number, e: number) =>
        syncDb.getSpO2SamplesByTimestampRange(s, e),
      getStepsByDateRange: async (s: string, e: string) => syncDb.getStepsByDateRange(s, e),
      getCaloriesByDateRange: async (s: string, e: string) => syncDb.getCaloriesByDateRange(s, e),
      getWorkoutsByDateRange: async (s: string, e: string) => syncDb.getWorkoutsByDateRange(s, e),
    };

    const overviewSync = buildDailyOverview(syncDb, endDate, 'Asia/Taipei');
    const overviewAsync = await buildDailyOverviewAsync(asyncDb, endDate, 'Asia/Taipei');
    const trendsSync = buildTrends(syncDb, 14, endDate, 'default', 'Asia/Taipei');
    const trendsAsync = await buildTrendsAsync(asyncDb, 14, endDate, 'default', 'Asia/Taipei');

    expect(overviewSync).toEqual(overviewAsync);
    expect(trendsSync).toEqual(trendsAsync);

    expect(overviewSync.travelStatus.active).toBe(true);
    expect(overviewSync.travelStatus.direction).toBe('eastward');
    expect(overviewSync.travelStatus.circadianShiftHours).toBe(8);
    expect(overviewSync.recovery.notes).toContain('jet_lag_protected');
    expect(overviewSync.sleep.regularity?.score).toBe(100);
    expect(overviewSync.workouts[0].vo2MaxEstimate).toBeNull();
    expect(overviewSync.workouts[0].vo2ExcludedByElevation).toBe(true);
    expect(overviewSync.cardioFitness.excludedHillyWorkoutsCount).toBe(1);

    // Today & Trends Recovery score for the jet-lag day MUST match bit-for-bit
    const trendEndPoint = trendsSync.points.find((p) => p.date === endDate)!;
    expect(trendEndPoint.recoveryScore).toBe(overviewSync.recovery.score);
    expect(trendEndPoint.recoveryZone).toBe(overviewSync.recovery.zone);
  });

  it('keeps severe single-signal fever RHR watch active under jetLagProtection and clears stale reasonCodes on normal', () => {
    const baseRhr = [50, 51, 50, 52, 50, 51, 50, 51, 52, 50];
    // Mild RHR bump during jet lag -> suppressed to normal with empty reasonCodes
    const mild = calculateHealthMonitor({
      restingHrBpm: 55,
      hrvMs: null,
      overnightSpo2Median: 97,
      breathRate: 15,
      baselineRhrValues: baseRhr,
      baselineHrvValues: [],
      baselineSpo2Values: [],
      baselineBreathRateValues: [],
      jetLagProtection: true,
    });
    expect(mild.status).toBe('normal');
    expect(mild.reasonCodes).toEqual([]);

    // Severe fever-level RHR spike (+10 bpm, z >= 2.5) on a band without HRV -> STILL triggers watch!
    const fever = calculateHealthMonitor({
      restingHrBpm: 61,
      hrvMs: null,
      overnightSpo2Median: 97,
      breathRate: 15,
      baselineRhrValues: baseRhr,
      baselineHrvValues: [],
      baselineSpo2Values: [],
      baselineBreathRateValues: [],
      jetLagProtection: true,
    });
    expect(fever.status).toBe('watch');
    expect(fever.reasonCodes).toContain('rhr_spike');
  });

  it('prefers valid non-zero payload zone_offset when envelope zone_offset is firmware default zero', () => {
    const [workout] = parseSportRecords([
      {
        key: 'outdoor_running',
        category: 'outdoor_running',
        time: 1765240000,
        zoneOffset: 0, // firmware default-zero envelope
        value: JSON.stringify({
          start_time: 1765240000,
          end_time: 1765241800,
          duration: 1800,
          distance: 5000,
          calories: 360,
          avg_hrm: 150,
          zone_offset: 28800, // valid UTC+8 inside JSON payload
        }),
      },
    ]);
    expect(workout?.tzOffsetMin).toBe(480);
  });
});
