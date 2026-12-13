import { describe, expect, it } from 'vitest';
import {
  calculateCardioFitness,
  calculateDailyStrain,
  calculateRecovery,
  calculateSleepAnalysis,
  calculateTargetStrain,
  calculateTrainingLoad,
  DailyLoadEntry,
} from '@miband-pulse/core';

describe('Physiology Analytics Engine', () => {
  it('computes Banister TRIMP strain accurately and ignores >15m off-wrist gaps', () => {
    const base = 1765200000;
    // 45 minutes of vigorous tempo run at 158 bpm (age 30 -> HRmax 187, RHR 55 -> 78% HRR = Karvonen Z3)
    const workout = Array.from({ length: 45 }, (_, i) => ({
      timestamp: base + i * 60,
      bpm: 158,
    }));
    const strain = calculateDailyStrain(workout, { age: 30, sex: 'male', restingHr: 55 });
    expect(strain.rawTrimp).toBeGreaterThan(75);
    expect(strain.strainPct).toBeGreaterThan(50);
    expect(strain.strainPct).toBeLessThanOrEqual(100);
    expect(strain.strainIndex).toBeGreaterThan(10);
    expect(strain.zones.zone3).toBeGreaterThanOrEqual(40);

    // Threshold run at 163 bpm ((163 - 55) / (187 - 55) = 81.8% HRR) lands cleanly in Karvonen Zone 4
    const threshold = Array.from({ length: 45 }, (_, i) => ({
      timestamp: base + i * 60,
      bpm: 163,
    }));
    expect(
      calculateDailyStrain(threshold, { age: 30, sex: 'male', restingHr: 55 }).zones.zone4,
    ).toBeGreaterThanOrEqual(40);

    // Off-wrist 3-hour gap should NOT inflate strain
    const withGap = [
      { timestamp: base, bpm: 155 },
      { timestamp: base + 3 * 3600, bpm: 155 },
    ];
    const gapStrain = calculateDailyStrain(withGap, { age: 30, sex: 'male', restingHr: 55 });
    expect(gapStrain.rawTrimp).toBeLessThan(10);
  });

  it('computes Recovery score from ln(HRV) & RHR Z-scores and handles missing HRV', () => {
    const baselineHrv = [55, 58, 60, 57, 62, 59, 61, 56, 60, 58];
    const baselineRhr = [54, 55, 53, 54, 55, 54, 53, 55, 54, 54];

    const strongDay = calculateRecovery({
      hrvMs: 74,
      restingHrBpm: 50,
      sleepScore: 90,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(strongDay.zone).toBe('green');
    expect(strongDay.score).toBeGreaterThanOrEqual(80);
    expect(strongDay.calibrating).toBe(false);

    const fatiguedDay = calculateRecovery({
      hrvMs: 40,
      restingHrBpm: 62,
      sleepScore: 50,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(fatiguedDay.zone).toBe('red');
    expect(fatiguedDay.score).toBeLessThanOrEqual(35);

    const noHrvDay = calculateRecovery({
      hrvMs: null,
      restingHrBpm: 54,
      sleepScore: 82,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(noHrvDay.score).not.toBeNull();
    expect(noHrvDay.notes).toContain('no_hrv');
  });

  it('computes dynamic sleep need and sleep score', () => {
    const analysis = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 8 * 3600,
          date: '2026-12-09',
          durationMin: 465,
          deepMin: 105,
          lightMin: 255,
          remMin: 105,
          awakeMin: 15,
          efficiency: 95,
          stages: [],
          avgHrvMs: 65,
          minHrvMs: 45,
          maxHrvMs: 88,
          hrvAnalysisTimeSec: null,
          avgHr: 53,
        },
      ],
      450,
      30,
      70,
    );
    expect(analysis.sleepNeedMin).toBeGreaterThan(450);
    expect(analysis.score).toBeGreaterThanOrEqual(85);
    expect(analysis.restorativePct).toBeGreaterThanOrEqual(40);
  });

  it('computes 7d vs 28d training load (ACWR) and protects short histories', () => {
    const mk = (days: number, trimp: number, aerobicMin = 30, hasHrData = true): DailyLoadEntry[] =>
      Array.from({ length: days }, (_, i) => ({
        date: `2026-11-${String(i + 1).padStart(2, '0')}`,
        rawTrimp: trimp,
        strainPct: Math.min(100, Math.round(trimp)),
        aerobicMin,
        hasHrData,
      }));

    // 5 days of leading unsynced history + 7 days stays calibrating until 14 active days
    const shortHistory = [...mk(5, 0, 0, false), ...mk(7, 45, 35, true)];
    const shortRes = calculateTrainingLoad(shortHistory);
    expect(shortRes.activeSpanDays).toBe(7);
    expect(shortRes.acuteTrimp7d).toBe(45);
    expect(shortRes.chronicTrimp28d).toBe(45);
    expect(shortRes.acwr).toBeNull();
    expect(shortRes.status).toBe('calibrating');
    expect(shortRes.calibrating).toBe(true);
    expect(shortRes.weeklyAerobicMin).toBe(245);

    // 14 days of steady fat-burn jogs unlocks productive status with acwr = 1.0
    const steady14 = mk(14, 45, 35, true);
    const steady14Res = calculateTrainingLoad(steady14);
    expect(steady14Res.calibrating).toBe(false);
    expect(steady14Res.acwr).toBe(1);
    expect(steady14Res.status).toBe('productive');

    // 21 days at 50 TRIMP -> 7 days dropped to 15 TRIMP (undertraining)
    const under = [...mk(21, 50, 30), ...mk(7, 15, 10)];
    const underRes = calculateTrainingLoad(under);
    expect(underRes.status).toBe('undertraining');
    expect(underRes.acwr).toBeLessThan(0.8);

    // 21 days at 25 TRIMP -> 7 days spiked to 75 TRIMP (overreaching)
    const over = [...mk(21, 25, 15), ...mk(7, 75, 45)];
    const overRes = calculateTrainingLoad(over);
    expect(overRes.status).toBe('overreaching');
    expect(overRes.acwr).toBeGreaterThan(1.35);
  });

  it('computes Recovery-guided Target Strain and reacts to overreaching / progress', () => {
    const prodLoad = calculateTrainingLoad(
      Array.from({ length: 14 }, (_, i) => ({
        date: `2026-11-${String(i + 1).padStart(2, '0')}`,
        rawTrimp: 45,
        strainPct: 42,
        aerobicMin: 30,
        hasHrData: true,
      })),
    );
    const underLoad = { ...prodLoad, status: 'undertraining' as const };
    const overLoad = { ...prodLoad, status: 'overreaching' as const };

    const greenUnder = calculateTargetStrain({
      recoveryScore: 80,
      recoveryZone: 'green',
      currentStrainPct: 15,
      trainingLoad: underLoad,
    });
    expect(greenUnder.minPct).toBe(50);
    expect(greenUnder.maxPct).toBe(70);
    expect(greenUnder.loadAdjustment).toBe('boost');
    expect(greenUnder.adviceCode).toBe('green_boost');
    expect(greenUnder.progressStatus).toBe('below');

    const redDay = calculateTargetStrain({
      recoveryScore: 22,
      recoveryZone: 'red',
      currentStrainPct: 12,
      trainingLoad: prodLoad,
    });
    expect(redDay.maxPct).toBe(25);
    expect(redDay.adviceCode).toBe('red_recover');

    const capped = calculateTargetStrain({
      recoveryScore: 76,
      recoveryZone: 'green',
      currentStrainPct: 20,
      trainingLoad: overLoad,
    });
    expect(capped.loadAdjustment).toBe('capped');
    expect(capped.maxPct).toBe(60);
    expect(capped.adviceCode).toBe('capped_overreach');

    const done = calculateTargetStrain({
      recoveryScore: 78,
      recoveryZone: 'green',
      currentStrainPct: 62,
      trainingLoad: prodLoad,
    });
    expect(done.progressStatus).toBe('in_zone');
    expect(done.adviceCode).toBe('in_zone_done');
  });

  it('distinguishes awaiting-sleep (pending) from baseline calibrating', () => {
    const baselineHrv = [55, 58, 60, 57, 62, 59, 61, 56, 60, 58];
    const baselineRhr = [54, 55, 53, 54, 55, 54, 53, 55, 54, 54];

    const pendingDay = calculateRecovery({
      hrvMs: null,
      restingHrBpm: null,
      sleepScore: null,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(pendingDay.score).toBeNull();
    expect(pendingDay.zone).toBe('pending');
    expect(pendingDay.calibrating).toBe(false);
    expect(pendingDay.notes).toContain('awaiting_sleep');

    const load = calculateTrainingLoad([]);
    const guidance = calculateTargetStrain({
      recoveryScore: pendingDay.score,
      recoveryZone: pendingDay.zone,
      currentStrainPct: 7,
      trainingLoad: load,
    });
    expect(guidance.adviceCode).toBe('awaiting_sleep');
  });

  it('prevents sedentary desk HR noise from inflating daily strain and calibrates short vs full sleep', () => {
    const base = 1765200000;
    // 300 minutes of light office/desk HR ~88 bpm (age 30 -> HRmax 187, RHR 50 -> %HRR ~0.28)
    const deskSamples = Array.from({ length: 300 }, (_, i) => ({
      timestamp: base + i * 60,
      bpm: 88,
    }));
    const deskStrain = calculateDailyStrain(deskSamples, {
      age: 30,
      sex: 'male',
      restingHr: 50,
    });
    expect(deskStrain.strainPct).toBeLessThan(25);

    // 6h 10m short sleep (370m vs 450m need) should score realistically (~75-82%), NOT ~88%+
    const shortSleep = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 370 * 60,
          date: '2026-12-10',
          durationMin: 370,
          deepMin: 62,
          lightMin: 223,
          remMin: 85,
          awakeMin: 0,
          efficiency: 95,
          stages: [],
          avgHrvMs: 36,
          minHrvMs: 28,
          maxHrvMs: 48,
          hrvAnalysisTimeSec: null,
          avgHr: 58,
        },
      ],
      450,
    );
    expect(shortSleep.score).toBeGreaterThanOrEqual(70);
    expect(shortSleep.score).toBeLessThanOrEqual(82);

    // 5h 26m very short night vs 7h30m goal should stay realistically low (< 63), even with 98% Mi efficiency
    const veryShort = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 326 * 60,
          date: '2026-12-02',
          durationMin: 326,
          deepMin: 31,
          lightMin: 228,
          remMin: 67,
          awakeMin: 1,
          efficiency: 98,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 56,
        },
      ],
      450,
    );
    expect(veryShort.score).toBeLessThan(63);

    // A short 21m nap alongside a 6h57m night should not artificially boost the overnight score to ~98
    const nightWithNap = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 417 * 60,
          date: '2026-12-09',
          durationMin: 417,
          deepMin: 82,
          lightMin: 220,
          remMin: 115,
          awakeMin: 0,
          efficiency: 98,
          stages: [],
          avgHrvMs: 42,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 56,
        },
        {
          startTime: 50000,
          endTime: 50000 + 21 * 60,
          date: '2026-12-09',
          durationMin: 21,
          deepMin: 0,
          lightMin: 0,
          remMin: 0,
          awakeMin: 0,
          efficiency: 100,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: null,
        },
      ],
      450,
    );
    expect(nightWithNap.score).toBeLessThanOrEqual(94);
    expect(nightWithNap.baseSleepNeedMin).toBe(450);

    // Partial today does not drag down 7-day acute load before the user works out
    const withPartialToday: DailyLoadEntry[] = [
      ...Array.from({ length: 8 }, (_, i) => ({
        date: `2026-12-0${i + 1}`,
        rawTrimp: 50,
        strainPct: 50,
        aerobicMin: 30,
        hasHrData: true,
      })),
      {
        date: '2026-12-09',
        rawTrimp: 3,
        strainPct: 7,
        aerobicMin: 5,
        hasHrData: true,
        isPartialDay: true,
      },
    ];
    const loadRes = calculateTrainingLoad(withPartialToday);
    expect(loadRes.acuteTrimp7d).toBe(50);
  });

  it('estimates VO2 max and Fitness Age strictly from qualifying outdoor runs and brisk walks', () => {
    const insufficientNoRhr = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: null,
      workouts: [],
    });
    expect(insufficientNoRhr.method).toBe('insufficient');
    expect(insufficientNoRhr.vo2Max).toBeNull();
    expect(insufficientNoRhr.fitnessAge).toBeNull();
    expect(insufficientNoRhr.normRange.fairMin).toBeLessThan(insufficientNoRhr.normRange.goodMin);
    expect(insufficientNoRhr.normRange.goodMin).toBeLessThan(insufficientNoRhr.normRange.normMid);
    expect(insufficientNoRhr.normRange.normMid).toBeLessThan(insufficientNoRhr.normRange.excellentMin);
    expect(insufficientNoRhr.normRange.excellentMin).toBeLessThan(
      insufficientNoRhr.normRange.superiorMin,
    );

    // Valid RHR alone with NO workouts must stay uncalibrated (no inflated RHR-ratio guessing)
    const noWorkouts = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: 52,
      workouts: [],
    });
    expect(noWorkouts.method).toBe('insufficient');
    expect(noWorkouts.vo2Max).toBeNull();
    expect(noWorkouts.fitnessAge).toBeNull();
    expect(noWorkouts.restingHrUsed).toBe(52);
    expect(noWorkouts.calibratedRunsCount).toBe(0);

    // Pure 100% ACSM running-calibrated mode using pace + %HRR
    const runCalibrated = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: 52,
      workouts: [
        {
          startTime: 1796030688,
          endTime: 1796032488,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 5000, // 166.7 m/min = 6'00"/km
          calories: 420,
          avgHr: 152, // (152 - 52) / (184 - 52) = 75.76% HRR -> 3.5 + 33.33 / 0.7576 = 47.5
          maxHr: 168,
          minHr: 118,
          avgPaceSecPerKm: 360,
          maxSpeedKmh: 12.1,
          steps: 4500,
          avgCadence: 150,
          zonesSec: { warmup: 60, fatBurn: 300, aerobic: 840, anaerobic: 600, extreme: 0 },
        },
      ],
    });
    expect(runCalibrated.method).toBe('running_calibrated');
    expect(runCalibrated.calibratedRunsCount).toBe(1);
    expect(runCalibrated.vo2Max).toBeCloseTo(47.5, 1);
    expect(runCalibrated.rating).toBe('excellent');

    // Slow / Zone 2 outdoor jogs (e.g. 9'00"/km = 111.1 m/min, >= 90 m/min) with >= 55% HRR qualify
    // and are NOT inflated upward by any 25% RHR-ratio blend.
    const slowJogCalibrated = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: 52,
      workouts: [
        {
          startTime: 1796030688,
          endTime: 1796032488,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 3333, // 111.1 m/min ≈ 9'00"/km (slow-jog economy coef ≈ 0.2104)
          calories: 290,
          avgHr: 144, // (144 - 52) / (184 - 52) = 69.70% HRR -> 3.5 + 23.38 / 0.6970 = 37.0
          maxHr: 158,
          minHr: 112,
          avgPaceSecPerKm: 540,
          maxSpeedKmh: 7.4,
          steps: 4200,
          avgCadence: 140,
          zonesSec: { warmup: 60, fatBurn: 600, aerobic: 1080, anaerobic: 60, extreme: 0 },
        },
      ],
    });
    expect(slowJogCalibrated.method).toBe('running_calibrated');
    expect(slowJogCalibrated.calibratedRunsCount).toBe(1);
    expect(slowJogCalibrated.vo2Max).toBeCloseTo(37.0, 1);

    // Brisk flat outdoor walk falls back to Rockport 1-Mile Walk calibration when no runs exist
    const briskWalk = {
      startTime: 1796030688,
      endTime: 1796031888,
      sportKey: 'outdoor_walking',
      category: 'outdoor_walking',
      sportType: 3,
      durationSec: 1200, // 20 min
      distanceM: 2000, // 100 m/min = 6.0 km/h
      calories: 150,
      avgHr: 115, // (115 - 52) / (184 - 52) = 47.7% HRR
      maxHr: 126,
      minHr: 92,
      avgPaceSecPerKm: 600,
      maxSpeedKmh: 6.5,
      steps: 2400,
      avgCadence: 118,
      zonesSec: { warmup: 240, fatBurn: 780, aerobic: 120, anaerobic: 0, extreme: 0 },
    };
    const walkCalibrated = calculateCardioFitness({
      age: 35,
      sex: 'male',
      weightKg: 72,
      restingHrBaseline: 52,
      workouts: [briskWalk],
    });
    expect(walkCalibrated.method).toBe('walking_calibrated');
    expect(walkCalibrated.calibratedRunsCount).toBe(1);
    expect(walkCalibrated.vo2Max).toBeGreaterThan(38);
    expect(walkCalibrated.vo2Max).toBeLessThan(48);

    // When both qualifying outdoor runs and brisk walks exist, running takes priority
    const runOverWalk = calculateCardioFitness({
      age: 35,
      sex: 'male',
      weightKg: 72,
      restingHrBaseline: 52,
      workouts: [
        briskWalk,
        {
          startTime: 1796117088,
          endTime: 1796118888,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 5000,
          calories: 420,
          avgHr: 152,
          maxHr: 168,
          minHr: 118,
          avgPaceSecPerKm: 360,
          maxSpeedKmh: 12.1,
          steps: 4500,
          avgCadence: 150,
          zonesSec: { warmup: 60, fatBurn: 300, aerobic: 840, anaerobic: 600, extreme: 0 },
        },
      ],
    });
    expect(runOverWalk.method).toBe('running_calibrated');
    expect(runOverWalk.vo2Max).toBeCloseTo(47.5, 1);

    // Trail runs, forgotten-timer sessions (zonesSec / durationSec < 0.65), low-cadence walks
    // logged as runs, slow runs (< 90 m/min), and casual strolls (< 83 m/min or < 30% HRR) are excluded
    const excludedRuns = calculateCardioFitness({
      age: 35,
      sex: 'male',
      weightKg: 72,
      restingHrBaseline: 55,
      workouts: [
        {
          startTime: 1796030688,
          endTime: 1796032488,
          sportKey: 'trail_running',
          category: 'trail_running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 4500,
          calories: 380,
          avgHr: 155,
          maxHr: 172,
          minHr: 120,
          avgPaceSecPerKm: 400,
          maxSpeedKmh: 10,
          steps: 4200,
          avgCadence: 150,
          zonesSec: { warmup: 60, fatBurn: 300, aerobic: 840, anaerobic: 600, extreme: 0 },
        },
        {
          // Forgotten stop-watch: only 50% of recorded duration spent in active HR zones
          startTime: 1796050688,
          endTime: 1796053088,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 2400,
          distanceM: 4000, // 100 m/min
          calories: 320,
          avgHr: 136,
          maxHr: 162,
          minHr: 84,
          avgPaceSecPerKm: 600,
          maxSpeedKmh: 9.5,
          steps: 4100,
          avgCadence: 135,
          zonesSec: { warmup: 100, fatBurn: 300, aerobic: 600, anaerobic: 200, extreme: 0 }, // 1200/2400 = 50%
        },
        {
          // Mislabeled walk logged as outdoor_running (cadence < 115 spm)
          startTime: 1796070688,
          endTime: 1796072488,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 2900, // 96.7 m/min
          calories: 210,
          avgHr: 135,
          maxHr: 145,
          minHr: 105,
          avgPaceSecPerKm: 620,
          maxSpeedKmh: 6.4,
          steps: 3100,
          avgCadence: 105,
          zonesSec: { warmup: 100, fatBurn: 900, aerobic: 750, anaerobic: 0, extreme: 0 },
        },
        {
          // Slow speed (< 90 m/min)
          startTime: 1796117088,
          endTime: 1796118888,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 2500, // 83 m/min
          calories: 180,
          avgHr: 140,
          maxHr: 150,
          minHr: 110,
          avgPaceSecPerKm: 720,
          maxSpeedKmh: 6,
          steps: 3000,
          avgCadence: 120,
          zonesSec: { warmup: 60, fatBurn: 900, aerobic: 840, anaerobic: 0, extreme: 0 },
        },
        {
          // Casual outdoor stroll (slow speed + low HR + low zone ratio)
          startTime: 1796137088,
          endTime: 1796138888,
          sportKey: 'outdoor_walking',
          category: 'outdoor_walking',
          sportType: 3,
          durationSec: 1800,
          distanceM: 2100, // 70 m/min
          calories: 95,
          avgHr: 87,
          maxHr: 98,
          minHr: 75,
          avgPaceSecPerKm: 857,
          maxSpeedKmh: 4.8,
          steps: 2600,
          avgCadence: 92,
          zonesSec: { warmup: 350, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
        },
      ],
    });
    expect(excludedRuns.method).toBe('insufficient');
    expect(excludedRuns.vo2Max).toBeNull();
    expect(excludedRuns.calibratedRunsCount).toBe(0);
  });

  it('uses sex-specific Banister TRIMP (0.86 female), smooth HRR ramp, and time-weighted avgBpm', () => {
    const base = 1765200000;
    const workout = Array.from({ length: 40 }, (_, i) => ({
      timestamp: base + i * 60,
      bpm: 150,
    }));
    const female = calculateDailyStrain(workout, { age: 30, sex: 'female', restingHr: 55 });
    const male = calculateDailyStrain(workout, { age: 30, sex: 'male', restingHr: 55 });
    // Female coefficient 0.86*exp(1.67*hrr) stays physiologically comparable to male (not 25% depressed)
    expect(female.rawTrimp / male.rawTrimp).toBeGreaterThan(0.95);

    // No 6.9x discontinuity across hrr = 0.42 (age 30 -> HRmax 187, RHR 55 -> 110 vs 111 bpm)
    const walk110 = Array.from({ length: 60 }, (_, i) => ({ timestamp: base + i * 60, bpm: 110 }));
    const walk111 = Array.from({ length: 60 }, (_, i) => ({ timestamp: base + i * 60, bpm: 111 }));
    const s110 = calculateDailyStrain(walk110, { age: 30, sex: 'male', restingHr: 55 });
    const s111 = calculateDailyStrain(walk111, { age: 30, sex: 'male', restingHr: 55 });
    expect(s111.rawTrimp / Math.max(0.1, s110.rawTrimp)).toBeLessThan(1.15);

    // 1-second burst during a 10-min workout must not overwhelm 10 hours of 1-min rest in avgBpm
    const rest10h = Array.from({ length: 600 }, (_, i) => ({ timestamp: base + i * 60, bpm: 60 }));
    const burst10m = Array.from({ length: 600 }, (_, i) => ({
      timestamp: base + 600 * 60 + i,
      bpm: 160,
    }));
    const combined = calculateDailyStrain([...rest10h, ...burst10m], {
      age: 30,
      sex: 'male',
      restingHr: 55,
    });
    expect(combined.avgBpm!).toBeLessThan(70);
  });

  it('handles zero-restorative staged sleep, nap-only days, split nights, and severe illness Red Recovery', () => {
    // Staged night with 0 deep & 0 REM must score low on stages, not receive durationScore=100
    const lightOnly = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 450 * 60,
          date: '2026-12-10',
          durationMin: 450,
          deepMin: 0,
          lightMin: 450,
          remMin: 0,
          awakeMin: 0,
          efficiency: 96,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 55,
        },
      ],
      450,
    );
    expect(lightOnly.score!).toBeLessThanOrEqual(80);

    // Nap-only day must return score: null and hasOvernight: false
    const napOnly = calculateSleepAnalysis(
      [
        {
          startTime: 50000,
          endTime: 50000 + 90 * 60,
          date: '2026-12-10',
          durationMin: 90,
          deepMin: 15,
          lightMin: 60,
          remMin: 15,
          awakeMin: 0,
          efficiency: 95,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: null,
        },
      ],
      450,
    );
    expect(napOnly.hasOvernight).toBe(false);
    expect(napOnly.score).toBeNull();

    // Split night (160m + 30m awake + 270m = 430m) merges as one overnight sleep without 65% nap penalty
    const splitNight = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 160 * 60,
          date: '2026-12-10',
          durationMin: 160,
          deepMin: 45,
          lightMin: 80,
          remMin: 35,
          awakeMin: 5,
          efficiency: 95,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 54,
        },
        {
          startTime: 1000 + 190 * 60,
          endTime: 1000 + 460 * 60,
          date: '2026-12-10',
          durationMin: 270,
          deepMin: 45,
          lightMin: 155,
          remMin: 70,
          awakeMin: 5,
          efficiency: 95,
          stages: [],
          avgHrvMs: 60,
          minHrvMs: 45,
          maxHrvMs: 78,
          hrvAnalysisTimeSec: null,
          avgHr: 52,
        },
      ],
      450,
    );
    expect(splitNight.hasOvernight).toBe(true);
    expect(splitNight.score!).toBeGreaterThanOrEqual(85);

    // Severe illness (z <= -2.5 on both HRV & RHR) reaches Red zone even with 85 sleep score
    const sick = calculateRecovery({
      hrvMs: 20,
      restingHrBpm: 72,
      sleepScore: 85,
      baselineHrvValues: [60, 62, 58, 61, 59, 63, 60, 58, 61, 60],
      baselineRhrValues: [52, 53, 51, 52, 53, 52, 51, 53, 52, 52],
    });
    expect(sick.zone).toBe('red');
    expect(sick.score!).toBeLessThan(34);
  });
});
