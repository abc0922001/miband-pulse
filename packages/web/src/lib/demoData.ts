import type { PingResult } from './api';
import type {
  AccountInfoResponse,
  AuthUser,
  CardioFitnessResult,
  ComparisonMetricKey,
  ComparisonMetricRow,
  ComparisonSentiment,
  ComparisonWindowStat,
  DailyOverview,
  FamilyMemberSummary,
  HealthMonitorResult,
  MiStatusResponse,
  PeriodComparisonResult,
  RecoveryResult,
  SleepStage,
  StressAnalysisResult,
  StressHrvCorrelation,
  TrainingLoadSummary,
  TrendPoint,
  TrendsResponse,
  UserProfileSettings,
  UserRole,
  WorkoutSummary,
} from './types';

import { DEMO_HEALTH_ALERT_DAYS_AGO, DEMO_TRAVEL_DAYS_AGO, IS_DEMO_MODE } from './demoMode';
export { IS_DEMO_MODE };

interface DemoMemberState {
  user: AuthUser;
  profile: UserProfileSettings;
  miStatus: MiStatusResponse;
  personalToken: string;
  seedOffset: number;
  hrvMean: number;
  rhrMean: number;
  maxHr: number;
}

const TOTAL_DAYS = 60;

function formatLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getTodayIsoDate(): string {
  return formatLocalIsoDate(new Date());
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return formatLocalIsoDate(dt);
}

function dayEpochStartSec(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Math.floor(new Date(y, m - 1, d, 0, 0, 0).getTime() / 1000);
}

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

const INITIAL_NOW_SEC = Math.floor(Date.now() / 1000);

const demoMembers: DemoMemberState[] = [
  {
    user: {
      id: 'demo-alex',
      username: 'alex',
      displayName: 'Alex',
      role: 'admin',
      createdAt: INITIAL_NOW_SEC - 45 * 86400,
      hasPassword: false,
    },
    profile: {
      age: 32,
      sex: 'male',
      customMaxHr: null,
      heightCm: 175,
      weightKg: 72,
      baseSleepNeedMin: 450,
      stepGoal: 8000,
      syncIntervalMinutes: 60,
      language: 'zh-TW',
    },
    miStatus: {
      connected: true,
      userId: '2273900001 (Demo)',
      region: 'sg',
      healthHost: 'sg.hlth.io.mi.com',
      syncing: false,
      syncStatus: {
        lastSyncAt: INITIAL_NOW_SEC - 600,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastCounts: {
          heartRate: 288,
          restingHr: 1,
          sleep: 1,
          spo2: 24,
          steps: 1,
          hrvSessionsFound: 1,
        },
      },
    },
    personalToken: 'demo-shortcuts-alex-sample-token',
    seedOffset: 101,
    hrvMean: 64,
    rhrMean: 52,
    maxHr: 186,
  },
  {
    user: {
      id: 'demo-jamie',
      username: 'jamie',
      displayName: 'Jamie',
      role: 'member',
      createdAt: INITIAL_NOW_SEC - 38 * 86400,
      hasPassword: false,
    },
    profile: {
      age: 29,
      sex: 'female',
      customMaxHr: null,
      heightCm: 164,
      weightKg: 56,
      baseSleepNeedMin: 465,
      stepGoal: 10000,
      syncIntervalMinutes: 60,
      language: 'zh-TW',
    },
    miStatus: {
      connected: true,
      userId: '2273900002 (Demo)',
      region: 'sg',
      healthHost: 'sg.hlth.io.mi.com',
      syncing: false,
      syncStatus: {
        lastSyncAt: INITIAL_NOW_SEC - 900,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastCounts: {
          heartRate: 276,
          restingHr: 1,
          sleep: 1,
          spo2: 22,
          steps: 1,
          hrvSessionsFound: 1,
        },
      },
    },
    personalToken: 'demo-shortcuts-jamie-sample-token',
    seedOffset: 202,
    hrvMean: 56,
    rhrMean: 58,
    maxHr: 188,
  },
];

let activeUserId = demoMembers[0].user.id;

function getActiveMember(): DemoMemberState {
  return demoMembers.find((m) => m.user.id === activeUserId) ?? demoMembers[0];
}

function buildSleepStages(dateStartSec: number, durationMin: number, deepMin: number, remMin: number, awakeMin: number): {
  sleepStages: SleepStage[];
  sleepWindow: { startTime: number; endTime: number };
} {
  // Start sleep around 23:20 previous night
  const startTime = dateStartSec - 40 * 60;
  const endTime = startTime + durationMin * 60;
  const lightMin = Math.max(20, durationMin - deepMin - remMin - awakeMin);

  // Build 4 realistic sleep cycles (~90 min each)
  const segments: Array<{ min: number; stage: number }> = [
    { min: Math.round(lightMin * 0.22), stage: 2 },
    { min: Math.round(deepMin * 0.45), stage: 3 },
    { min: Math.round(lightMin * 0.14), stage: 2 },
    { min: Math.round(remMin * 0.18), stage: 4 },
    { min: Math.round(deepMin * 0.35), stage: 3 },
    { min: Math.round(lightMin * 0.22), stage: 2 },
    { min: Math.round(remMin * 0.28), stage: 4 },
    { min: Math.max(4, Math.round(awakeMin * 0.5)), stage: 5 },
    { min: Math.round(deepMin * 0.2), stage: 3 },
    { min: Math.round(lightMin * 0.22), stage: 2 },
    { min: Math.round(remMin * 0.32), stage: 4 },
    { min: Math.max(4, awakeMin - Math.round(awakeMin * 0.5)), stage: 5 },
    { min: Math.max(10, lightMin - Math.round(lightMin * 0.8)), stage: 2 },
    { min: Math.max(8, remMin - Math.round(remMin * 0.78)), stage: 4 },
  ].filter((s) => s.min > 0);

  const sleepStages: SleepStage[] = [];
  let cursor = startTime;
  for (let i = 0; i < segments.length; i++) {
    const segEnd = i === segments.length - 1 ? endTime : Math.min(endTime, cursor + segments[i].min * 60);
    if (segEnd > cursor) {
      sleepStages.push({
        startTime: cursor,
        endTime: segEnd,
        stage: segments[i].stage,
      });
      cursor = segEnd;
    }
  }

  return { sleepStages, sleepWindow: { startTime, endTime } };
}

function buildDemoCardioFitness(member: DemoMemberState): CardioFitnessResult {
  const normParams =
    member.profile.sex === 'male'
      ? { intercept: 54.4, slope: 0.38 }
      : member.profile.sex === 'female'
        ? { intercept: 45.8, slope: 0.34 }
        : { intercept: 50.1, slope: 0.36 };
  const normAtAge = normParams.intercept - normParams.slope * member.profile.age;
  const normRange = {
    normMid: round1(normAtAge),
    fairMin: round1(normAtAge * 0.82),
    goodMin: round1(normAtAge * 0.95),
    excellentMin: round1(normAtAge * 1.08),
    superiorMin: round1(normAtAge * 1.2),
  };

  const vo2Max = member.user.id === 'demo-alex' ? 47.4 : 41.2;
  const rating: CardioFitnessResult['rating'] =
    vo2Max >= normRange.superiorMin
      ? 'superior'
      : vo2Max >= normRange.excellentMin
        ? 'excellent'
        : vo2Max >= normRange.goodMin
          ? 'good'
          : vo2Max >= normRange.fairMin
            ? 'fair'
            : 'poor';
  const rawFitnessAge = Math.round((normParams.intercept - vo2Max) / normParams.slope);
  const fitnessAge = Math.max(18, Math.min(80, rawFitnessAge));
  return {
    vo2Max,
    rating,
    fitnessAge,
    actualAge: member.profile.age,
    ageDelta: fitnessAge - member.profile.age,
    method: 'running_calibrated',
    calibratedRunsCount: member.user.id === 'demo-alex' ? 3 : 2,
    excludedHillyWorkoutsCount: 1,
    maxHrUsed: 208 - Math.round(0.7 * member.profile.age),
    restingHrUsed: member.rhrMean,
    normRange,
  };
}

function buildWorkoutsForDay(
  member: DemoMemberState,
  isoDate: string,
  todayIso: string,
  dayOffsetFromStart: number,
  isTravelDay: boolean,
): WorkoutSummary[] {
  const isToday = isoDate === todayIso;
  const dayStart = dayEpochStartSec(isoDate);
  const pattern = (dayOffsetFromStart + member.seedOffset) % 7;
  const localTzAt = (epochSec: number) => -new Date(epochSec * 1000).getTimezoneOffset();

  // On the simulated cross-timezone travel day, always generate an easy arrival walk tagged in the
  // foreign timezone so visitors see both the Travel Banner and the workout's UTC offset pill.
  if (isTravelDay) {
    const startTime = dayStart + 10 * 3600 + 15 * 60;
    const viewerTz = localTzAt(startTime);
    const foreignTz = viewerTz >= 0 ? -480 : 480;
    const durationSec = 1920;
    const distanceM = 2840;
    return [
      {
        startTime,
        endTime: startTime + durationSec,
        date: isoDate,
        sportKey: 'outdoor_walking',
        category: 'walking',
        sportType: 2,
        durationSec,
        distanceM,
        calories: 148,
        avgHr: 102,
        maxHr: 118,
        minHr: 84,
        avgPaceSecPerKm: Math.round(durationSec / (distanceM / 1000)),
        maxSpeedKmh: 6.1,
        steps: 3680,
        avgCadence: 114,
        zonesSec: {
          warmup: Math.round(durationSec * 0.45),
          fatBurn: Math.round(durationSec * 0.55),
          aerobic: 0,
          anaerobic: 0,
          extreme: 0,
        },
        elevationGainM: 24,
        elevationLossM: 22,
        aerobicEffect: 1.6,
        anaerobicEffect: null,
        recoveryTimeHours: 6,
        avgStrideCm: 76,
        avgGroundContactMs: null,
        tzOffsetMin: foreignTz,
        spo2Avg: 97.6,
        spo2Min: 96,
        spo2Max: 99,
        vo2MaxEstimate: null,
        vo2ExcludedByElevation: false,
      },
    ];
  }

  if (!isToday && pattern !== 0 && pattern !== 2 && pattern !== 4 && pattern !== 5) {
    return [];
  }

  const u = seededUnit(member.seedOffset * 13 + dayOffsetFromStart * 31);
  if (isToday || pattern === 0) {
    // Exactly 1 recent non-today run per member (in the past 7 days) is a hilly trail/bridge run,
    // matching `excludedHillyWorkoutsCount: 1` and appearing right on Page 1 of the Workout Log.
    const isHillyRun =
      !isToday && dayOffsetFromStart >= TOTAL_DAYS - 8 && dayOffsetFromStart < TOTAL_DAYS - 1;
    const startTime = dayStart + (isToday ? 7 * 3600 + 5 * 60 : 18 * 3600);
    const durationSec = isToday ? 1980 : Math.round(1680 + u * 720);
    const distanceM = Math.round((durationSec / 60) * (isToday ? 148 : 138 + u * 22));
    return [
      {
        startTime,
        endTime: startTime + durationSec,
        date: isoDate,
        sportKey: 'outdoor_running',
        category: 'running',
        sportType: 1,
        durationSec,
        distanceM,
        calories: Math.round((durationSec / 60) * 13.8),
        avgHr: Math.round(144 + u * 8),
        maxHr: Math.round(164 + u * 10),
        minHr: 108,
        avgPaceSecPerKm: Math.round(durationSec / (distanceM / 1000)),
        maxSpeedKmh: 11.4,
        steps: Math.round(durationSec * 2.18),
        avgCadence: isHillyRun ? 156 : 168,
        zonesSec: {
          warmup: Math.round(durationSec * 0.06),
          fatBurn: Math.round(durationSec * 0.22),
          aerobic: Math.round(durationSec * 0.42),
          anaerobic: Math.round(durationSec * 0.28),
          extreme: Math.round(durationSec * 0.02),
        },
        elevationGainM: isHillyRun ? 215 : 32,
        elevationLossM: isHillyRun ? 210 : 30,
        aerobicEffect: isHillyRun ? 4.1 : 3.4,
        anaerobicEffect: isHillyRun ? 1.9 : 0.8,
        recoveryTimeHours: isHillyRun ? 32 : 18,
        avgStrideCm: isHillyRun ? 102 : 108,
        avgGroundContactMs: isHillyRun ? 262 : 248,
        tzOffsetMin: localTzAt(startTime),
        spo2Avg: 97.4,
        spo2Min: 95,
        spo2Max: 99,
        vo2MaxEstimate: isHillyRun
          ? null
          : member.user.id === 'demo-alex'
            ? round1(46.8 + u * 1.4)
            : round1(40.6 + u * 1.2),
        vo2ExcludedByElevation: isHillyRun,
      },
    ];
  }

  if (pattern === 2) {
    const startTime = dayStart + 19 * 3600 + 30 * 60;
    const durationSec = Math.round(2100 + u * 600);
    const distanceM = Math.round((durationSec / 3600) * 16500);
    return [
      {
        startTime,
        endTime: startTime + durationSec,
        date: isoDate,
        sportKey: 'outdoor_riding',
        category: 'outdoor_riding',
        sportType: 6,
        durationSec,
        distanceM,
        calories: Math.round((durationSec / 60) * 10.2),
        avgHr: Math.round(124 + u * 10),
        maxHr: Math.round(146 + u * 8),
        minHr: 84,
        avgPaceSecPerKm: null,
        maxSpeedKmh: 25.4,
        steps: null,
        avgCadence: null,
        zonesSec: {
          warmup: Math.round(durationSec * 0.14),
          fatBurn: Math.round(durationSec * 0.48),
          aerobic: Math.round(durationSec * 0.34),
          anaerobic: Math.round(durationSec * 0.04),
          extreme: 0,
        },
        elevationGainM: 88,
        elevationLossM: 85,
        aerobicEffect: 2.8,
        anaerobicEffect: 0.4,
        recoveryTimeHours: 12,
        avgStrideCm: null,
        avgGroundContactMs: null,
        tzOffsetMin: localTzAt(startTime),
        spo2Avg: 97.8,
        spo2Min: 96,
        spo2Max: 99,
      },
    ];
  }

  if (pattern === 4) {
    const startTime = dayStart + 21 * 3600;
    const durationSec = Math.round(1800 + u * 450);
    const distanceM = Math.round((durationSec / 60) * 78);
    return [
      {
        startTime,
        endTime: startTime + durationSec,
        date: isoDate,
        sportKey: 'outdoor_walking',
        category: 'walking',
        sportType: 2,
        durationSec,
        distanceM,
        calories: Math.round((durationSec / 60) * 5.2),
        avgHr: Math.round(92 + u * 10),
        maxHr: Math.round(112 + u * 10),
        minHr: 72,
        avgPaceSecPerKm: Math.round(durationSec / (distanceM / 1000)),
        maxSpeedKmh: 6.4,
        steps: Math.round(durationSec * 1.6),
        avgCadence: 106,
        zonesSec: {
          warmup: Math.round(durationSec * 0.72),
          fatBurn: Math.round(durationSec * 0.28),
          aerobic: 0,
          anaerobic: 0,
          extreme: 0,
        },
        elevationGainM: 18,
        elevationLossM: 18,
        aerobicEffect: 1.4,
        anaerobicEffect: null,
        recoveryTimeHours: 6,
        avgStrideCm: 74,
        avgGroundContactMs: null,
        tzOffsetMin: localTzAt(startTime),
        spo2Avg: 98.1,
        spo2Min: 96,
        spo2Max: 99,
      },
    ];
  }

  const startTime = dayStart + 18 * 3600 + 20 * 60;
  const durationSec = 2400;
  return [
    {
      startTime,
      endTime: startTime + durationSec,
      date: isoDate,
      sportKey: 'free_training',
      category: 'free_training',
      sportType: 10,
      durationSec,
      distanceM: null,
      calories: 265,
      avgHr: 118,
      maxHr: 149,
      minHr: 78,
      avgPaceSecPerKm: null,
      maxSpeedKmh: null,
      steps: null,
      avgCadence: null,
      zonesSec: {
        warmup: 420,
        fatBurn: 1120,
        aerobic: 680,
        anaerobic: 180,
        extreme: 0,
      },
      elevationGainM: null,
      elevationLossM: null,
      aerobicEffect: 2.3,
      anaerobicEffect: 1.1,
      recoveryTimeHours: 14,
      avgStrideCm: null,
      avgGroundContactMs: null,
      tzOffsetMin: localTzAt(startTime),
      spo2Avg: 97.6,
      spo2Min: 96,
      spo2Max: 99,
    },
  ];
}

function calcDemoBmr(profile: UserProfileSettings): number | null {
  if (profile.heightCm == null || profile.weightKg == null) return null;
  const base = 10 * profile.weightKg + 6.25 * profile.heightCm - 5 * profile.age;
  if (profile.sex === 'male') return Math.round(base + 5);
  if (profile.sex === 'female') return Math.round(base - 161);
  return Math.round(base - 78);
}

function buildDayForMember(member: DemoMemberState, isoDate: string, todayIso: string, dayOffsetFromStart: number): {
  overview: DailyOverview;
  trend: TrendPoint;
  workouts: WorkoutSummary[];
} {
  const isToday = isoDate === todayIso;
  const seed = member.seedOffset * 1000 + dayOffsetFromStart * 17;
  const u1 = seededUnit(seed + 1);
  const u2 = seededUnit(seed + 2);
  const u3 = seededUnit(seed + 3);
  const u4 = seededUnit(seed + 4);

  const isAlertDay =
    !isToday &&
    (dayOffsetFromStart === TOTAL_DAYS - 1 - DEMO_HEALTH_ALERT_DAYS_AGO ||
      dayOffsetFromStart % 19 === 11);
  const isTravelDay =
    !isToday && !isAlertDay && dayOffsetFromStart === TOTAL_DAYS - 1 - DEMO_TRAVEL_DAYS_AGO;
  // Mildly higher stress on periodic work-crunch days, coupled to next day's recovery
  const isHighStressDay =
    !isToday && (dayOffsetFromStart % 5 === 1 || dayOffsetFromStart % 5 === 3 || dayOffsetFromStart % 19 === 10);

  // Recovery score variation: mix of green/yellow/red over 60d, strong green on today
  let recoveryScore: number;
  if (isToday) {
    recoveryScore = member.user.id === 'demo-alex' ? 84 : 76;
  } else {
    const cycleMod = dayOffsetFromStart % 9;
    if (isAlertDay) {
      recoveryScore = Math.round(28 + u1 * 8); // occasional red recovery day
    } else if (cycleMod === 3 || cycleMod === 7) {
      recoveryScore = Math.round(52 + u1 * 14); // yellow
    } else {
      recoveryScore = Math.round(69 + u1 * 24); // green
    }
  }
  recoveryScore = clamp(recoveryScore, 20, 96);

  const zone: RecoveryResult['zone'] =
    recoveryScore >= 67 ? 'green' : recoveryScore >= 34 ? 'yellow' : 'red';

  // Gently reflect prior-day stress in next-day overnight HRV so Trends shows realistic correlation
  const prevWasHighStress =
    dayOffsetFromStart > 0 &&
    ((dayOffsetFromStart - 1) % 5 === 1 ||
      (dayOffsetFromStart - 1) % 5 === 3 ||
      (dayOffsetFromStart - 1) % 19 === 10);
  const stressCarryPenalty = !isToday && prevWasHighStress ? -6.5 : !isToday ? 2.0 : 0;

  const hrvOffset = isAlertDay
    ? -(member.hrvMean * 0.24)
    : ((recoveryScore - 65) / 30) * 8 + (u2 - 0.5) * 4 + stressCarryPenalty;
  const hrvMs = round1(clamp(member.hrvMean + hrvOffset, 32, 98));
  const hrvDeltaPct = round1(((hrvMs - member.hrvMean) / member.hrvMean) * 100);

  const rhrOffset = isAlertDay
    ? 6.0
    : -((recoveryScore - 65) / 35) * 3.2 + (u3 - 0.5) * 2;
  const restingHrBpm = Math.round(clamp(member.rhrMean + rhrOffset, 44, 72));
  const rhrDeltaBpm = round1(restingHrBpm - member.rhrMean);

  // Sleep data
  const durationMin = isToday
    ? member.user.id === 'demo-alex'
      ? 458
      : 446
    : Math.round(375 + u2 * 105);
  const deepMin = Math.round(durationMin * (0.18 + u3 * 0.06));
  const remMin = Math.round(durationMin * (0.21 + u1 * 0.05));
  const awakeMin = Math.round(12 + u4 * 16);
  const lightMin = Math.max(40, durationMin - deepMin - remMin - awakeMin);
  const efficiency = clamp(Math.round(((durationMin - awakeMin) / durationMin) * 100), 84, 97);
  const sleepNeedMin = member.profile.baseSleepNeedMin + (isToday ? 12 : Math.round((u4 - 0.5) * 25));
  const sleepScore = isToday
    ? member.user.id === 'demo-alex'
      ? 87
      : 84
    : clamp(Math.round(70 + (durationMin / sleepNeedMin) * 18 + (u3 - 0.5) * 6), 58, 95);

  const sleepLatencyMin = isToday
    ? member.user.id === 'demo-alex'
      ? 11
      : 14
    : Math.round(8 + u1 * 18);
  const awakeningsCount = isToday
    ? member.user.id === 'demo-alex'
      ? 1
      : 2
    : Math.round(1 + u4 * 2);
  const breathRateBaseline = member.user.id === 'demo-alex' ? 14.8 : 15.4;
  const breathRate = isAlertDay
    ? round1(breathRateBaseline + 2.6)
    : round1(breathRateBaseline + (u2 - 0.5) * 1.6);
  const breathQuality = isAlertDay ? 74 : Math.round(88 + u3 * 9);
  const breathStatus = isAlertDay ? 'elevated' : 'normal';
  const regularity = {
    score: member.user.id === 'demo-alex' ? 84 : 76,
    bedtimeStdMin: member.user.id === 'demo-alex' ? 22 : 29,
    wakeTimeStdMin: member.user.id === 'demo-alex' ? 18 : 25,
    avgStdMin: member.user.id === 'demo-alex' ? 20 : 27,
    avgBedtimeMin: 23 * 60 + 25,
    avgWakeTimeMin: 6 * 60 + 55,
    socialJetlagMin: member.user.id === 'demo-alex' ? 34 : 46,
    sampleDays: 14,
    status: (member.user.id === 'demo-alex' ? 'consistent' : 'moderate') as
      | 'consistent'
      | 'moderate',
  };

  // Workout / Strain data
  const isHardWorkoutDay = isToday || dayOffsetFromStart % 3 !== 1;
  const strainPct = isToday
    ? member.user.id === 'demo-alex'
      ? 58
      : 49
    : clamp(Math.round(isHardWorkoutDay ? 44 + u4 * 34 : 18 + u4 * 18), 14, 86);
  const strainIndex = round1((strainPct / 100) * 21);
  const rawTrimp = round1(strainPct * 1.15);

  const aerobicMin = Math.round(isToday ? 34 : isHardWorkoutDay ? 24 + u2 * 34 : 8 + u3 * 10);
  const zone2 = Math.round(aerobicMin * 0.52);
  const zone3 = Math.round(aerobicMin * 0.34);
  const zone4 = Math.max(0, aerobicMin - zone2 - zone3 - (strainPct > 65 ? 3 : 0));
  const zone5 = strainPct > 65 ? 3 : 0;
  const zone1 = Math.round(45 + u1 * 40);

  // Heart rate series across the day (every 10 min for today, or full 24h up to 22:30 for past days)
  const dayStart = dayEpochStartSec(isoDate);
  const maxHr = member.profile.customMaxHr ?? 208 - Math.round(0.7 * member.profile.age);
  const nowSec = Math.floor(Date.now() / 1000);
  const endHourSec = isToday ? Math.max(dayStart + 9 * 3600, Math.min(nowSec, dayStart + 21 * 3600)) : dayStart + 23 * 3600;

  const workoutCenterSec = dayStart + (isToday ? 7.5 * 3600 : 18.2 * 3600);
  const heartRateSeries: Array<{ ts: number; bpm: number }> = [];
  for (let ts = dayStart; ts <= endHourSec; ts += 600) {
    const hour = (ts - dayStart) / 3600;
    let bpm: number;
    if (hour < 6.8) {
      // Overnight sleeping HR
      bpm = restingHrBpm + Math.sin(hour * 2.1 + u1) * 4 + (seededUnit(ts) - 0.5) * 5;
    } else {
      const distWorkout = Math.abs(ts - workoutCenterSec) / 60;
      const workoutBump = isHardWorkoutDay && distWorkout < 40
        ? Math.cos((distWorkout / 40) * (Math.PI / 2)) * (56 + u4 * 24)
        : 0;
      const daytimeWave = Math.sin(hour * 0.9 + u2 * 3) * 8 + (seededUnit(ts) - 0.5) * 10;
      bpm = restingHrBpm + 18 + daytimeWave + workoutBump;
    }
    heartRateSeries.push({
      ts,
      bpm: Math.round(clamp(bpm, 44, maxHr - 6)),
    });
  }

  // Daytime stress series (awake 07:00 .. endHourSec every 15 min)
  const stressSeries: Array<{ ts: number; value: number }> = [];
  const stressBase = isHighStressDay ? 50 : isToday ? 34 : 31;
  const stressStartSec = dayStart + 7 * 3600;
  for (let ts = stressStartSec; ts <= endHourSec; ts += 900) {
    const hour = (ts - dayStart) / 3600;
    const workWave =
      hour >= 9 && hour <= 18
        ? Math.sin(((hour - 9) / 9) * Math.PI) * (isHighStressDay ? 26 : 16)
        : -6;
    const afternoonPeak =
      isHighStressDay && hour >= 13.5 && hour <= 16.5 ? 12 : 0;
    const jitter = (seededUnit(ts * 3 + member.seedOffset) - 0.5) * 16;
    const val = Math.round(clamp(stressBase + workWave + afternoonPeak + jitter, 12, 92));
    stressSeries.push({ ts, value: val });
  }
  const stressZonesMin = { relaxed: 0, normal: 0, moderate: 0, high: 0 };
  let stressSum = 0;
  let stressMinVal = 100;
  let stressMaxVal = 0;
  for (const pt of stressSeries) {
    stressSum += pt.value;
    if (pt.value < stressMinVal) stressMinVal = pt.value;
    if (pt.value > stressMaxVal) stressMaxVal = pt.value;
    if (pt.value < 30) stressZonesMin.relaxed += 15;
    else if (pt.value < 60) stressZonesMin.normal += 15;
    else if (pt.value < 80) stressZonesMin.moderate += 15;
    else stressZonesMin.high += 15;
  }
  const stressTotalMin = Math.max(
    1,
    stressZonesMin.relaxed + stressZonesMin.normal + stressZonesMin.moderate + stressZonesMin.high,
  );
  const stressAvg = stressSeries.length > 0 ? Math.round(stressSum / stressSeries.length) : null;
  const relaxedPct = Math.round((stressZonesMin.relaxed / stressTotalMin) * 100);
  const normalPct = Math.round((stressZonesMin.normal / stressTotalMin) * 100);
  const moderatePct = Math.round((stressZonesMin.moderate / stressTotalMin) * 100);
  const highPct = Math.max(0, 100 - relaxedPct - normalPct - moderatePct);
  const stressBalanceScore =
    stressAvg != null
      ? clamp(Math.round(100 - stressAvg * 0.85 - Math.min(20, highPct * 0.5 + moderatePct * 0.2)), 0, 100)
      : null;
  const stress: StressAnalysisResult = {
    avg: stressAvg,
    max: stressSeries.length > 0 ? stressMaxVal : null,
    min: stressSeries.length > 0 ? stressMinVal : null,
    latest: stressSeries.length > 0 ? stressSeries[stressSeries.length - 1].value : null,
    level:
      stressAvg == null
        ? null
        : stressAvg < 30
          ? 'relaxed'
          : stressAvg < 60
            ? 'normal'
            : stressAvg < 80
              ? 'moderate'
              : 'high',
    sampleCount: stressSeries.length,
    highStressMin: stressZonesMin.moderate + stressZonesMin.high,
    relaxedMin: stressZonesMin.relaxed,
    zonesPct: { relaxed: relaxedPct, normal: normalPct, moderate: moderatePct, high: highPct },
    zonesMin: stressZonesMin,
    balanceScore: stressBalanceScore,
    balanceStatus:
      stressBalanceScore == null
        ? null
        : stressBalanceScore >= 67
          ? 'restorative'
          : stressBalanceScore >= 40
            ? 'balanced'
            : 'strained',
  };

  const peakBpm = heartRateSeries.reduce((mx, p) => Math.max(mx, p.bpm), 0);
  const avgBpm = Math.round(heartRateSeries.reduce((s, p) => s + p.bpm, 0) / heartRateSeries.length);

  const { sleepStages, sleepWindow } = buildSleepStages(dayStart, durationMin, deepMin, remMin, awakeMin);

  const hrvComp = clamp(Math.round(70 + hrvDeltaPct * 2.1), 25, 100);
  const rhrComp = clamp(Math.round(74 - rhrDeltaBpm * 6), 25, 100);
  const sleepComp = clamp(sleepScore, 30, 100);

  const spo2Avg = isAlertDay ? 94.6 : round1(96.8 + u2 * 1.9);
  const steps = isToday
    ? member.user.id === 'demo-alex'
      ? 8640
      : 7120
    : Math.round(isHardWorkoutDay ? 7800 + u3 * 5800 : 4600 + u3 * 2800);

  const recovery: RecoveryResult = {
    score: recoveryScore,
    zone,
    calibrating: false,
    hrvComponent: hrvComp,
    rhrComponent: rhrComp,
    sleepComponent: sleepComp,
    hrvBaseline: { mean: member.hrvMean, std: 6.4, count: 30 },
    rhrBaseline: { mean: member.rhrMean, std: 2.1, count: 30 },
    hrvDeltaPct,
    rhrDeltaBpm,
    spo2Penalty: isAlertDay ? 4 : 0,
    notes: isTravelDay ? ['jet_lag_protected'] : [],
  };

  const healthMonitor: HealthMonitorResult = isAlertDay
    ? {
        status: 'alert',
        flaggedCount: 3,
        signals: [
          {
            key: 'rhr',
            severity: 'alert',
            value: restingHrBpm,
            baselineMean: member.rhrMean,
            zScore: 2.4,
            delta: rhrDeltaBpm,
          },
          {
            key: 'hrv',
            severity: 'alert',
            value: hrvMs,
            baselineMean: member.hrvMean,
            zScore: -1.9,
            delta: Math.round(hrvDeltaPct),
          },
          {
            key: 'spo2',
            severity: 'elevated',
            value: spo2Avg,
            baselineMean: 97.4,
            zScore: -2.1,
            delta: round1(spo2Avg - 97.4),
          },
          {
            key: 'breath_rate',
            severity: 'alert',
            value: breathRate,
            baselineMean: breathRateBaseline,
            zScore: 2.3,
            delta: round1(breathRate - breathRateBaseline),
          },
        ],
        reasonCodes: ['rhr_hrv_strain', 'breath_rate_elevated'],
        recommendRest: true,
      }
    : {
        status: 'normal',
        flaggedCount: 0,
        signals: [
          {
            key: 'rhr',
            severity: 'normal',
            value: restingHrBpm,
            baselineMean: member.rhrMean,
            zScore: round1(rhrDeltaBpm / 2.5),
            delta: rhrDeltaBpm,
          },
          {
            key: 'hrv',
            severity: 'normal',
            value: hrvMs,
            baselineMean: member.hrvMean,
            zScore: round1(hrvDeltaPct / 15),
            delta: Math.round(hrvDeltaPct),
          },
          {
            key: 'spo2',
            severity: 'normal',
            value: spo2Avg,
            baselineMean: 97.4,
            zScore: 0.1,
            delta: round1(spo2Avg - 97.4),
          },
          {
            key: 'breath_rate',
            severity: 'normal',
            value: breathRate,
            baselineMean: breathRateBaseline,
            zScore: 0.1,
            delta: round1(breathRate - breathRateBaseline),
          },
        ],
        reasonCodes: [],
        recommendRest: false,
      };

  const trainingLoad: TrainingLoadSummary = {
    acuteTrimp7d: member.user.id === 'demo-alex' ? 54.6 : 46.2,
    chronicTrimp28d: member.user.id === 'demo-alex' ? 48.8 : 44.1,
    acwr: member.user.id === 'demo-alex' ? 1.12 : 1.05,
    status: member.user.id === 'demo-alex' ? 'productive' : 'maintaining',
    activeSpanDays: 60,
    calibrating: false,
    weeklyTrimpTotal: member.user.id === 'demo-alex' ? 382 : 323,
    weeklyAerobicMin: member.user.id === 'demo-alex' ? 168 : 138,
    weeklyAerobicGoalMin: 150,
  };

  const minPct = isAlertDay ? 0 : zone === 'green' ? 50 : zone === 'yellow' ? 30 : 0;
  const maxPct = isAlertDay ? 25 : zone === 'green' ? 70 : zone === 'yellow' ? 50 : 25;
  const progressStatus: 'below' | 'in_zone' | 'above' =
    strainPct < minPct ? 'below' : strainPct > maxPct ? 'above' : 'in_zone';

  const dayWorkouts = buildWorkoutsForDay(
    member,
    isoDate,
    todayIso,
    dayOffsetFromStart,
    isTravelDay,
  );
  const cardioFitness = buildDemoCardioFitness(member);
  const workoutCals = dayWorkouts.reduce((s, w) => s + (w.calories ?? 0), 0);
  const activeCalories = Math.round(workoutCals + Math.round((steps / 1000) * 32) + 120);
  const bmrCalories = calcDemoBmr(member.profile);
  const totalCalories = bmrCalories != null ? bmrCalories + activeCalories : null;

  // Hourly steps series distributed realistically across awake hours (peaking at workout & lunch)
  const hourlyStepsSeries: Array<{ ts: number; steps: number }> = [];
  const lastHourIdx = Math.min(22, Math.floor((endHourSec - dayStart) / 3600));
  const rawWeights: Array<{ hour: number; w: number }> = [];
  const workoutHour = Math.floor((workoutCenterSec - dayStart) / 3600);
  for (let h = 6; h <= lastHourIdx; h++) {
    let w = 0.35 + seededUnit(seed + h * 19) * 0.45;
    if (isHardWorkoutDay && h === workoutHour) w += 4.2;
    else if (h === 8 || h === 12 || h === 18) w += 1.3;
    else if (h === 14 || h === 15) w *= 0.25; // sedentary afternoon desk block
    rawWeights.push({ hour: h, w });
  }
  const weightSum = rawWeights.reduce((s, x) => s + x.w, 0);
  if (weightSum > 0 && steps > 0) {
    let allocated = 0;
    for (let i = 0; i < rawWeights.length; i++) {
      const { hour, w } = rawWeights[i];
      const bucketSteps =
        i === rawWeights.length - 1
          ? Math.max(0, steps - allocated)
          : Math.round((w / weightSum) * steps);
      allocated += bucketSteps;
      if (bucketSteps > 0) {
        hourlyStepsSeries.push({ ts: dayStart + hour * 3600, steps: bucketSteps });
      }
    }
  }

  const overview: DailyOverview = {
    date: isoDate,
    recovery,
    healthMonitor,
    travelStatus: isTravelDay
      ? {
          active: true,
          originOffsetMin: 480,
          currentOffsetMin: -480,
          circadianShiftHours: 8,
          direction: 'eastward',
          transitionDate: isoDate,
          daysSinceArrival: 0,
          estimatedAdaptationDays: 7,
          remainingAdaptationDays: 7,
        }
      : {
          active: false,
          originOffsetMin: null,
          currentOffsetMin: null,
          circadianShiftHours: null,
          direction: null,
          transitionDate: null,
          daysSinceArrival: null,
          estimatedAdaptationDays: null,
          remainingAdaptationDays: null,
        },
    strain: {
      strainPct,
      strainIndex,
      rawTrimp,
      maxHrUsed: maxHr,
      restingHrUsed: restingHrBpm,
      peakBpm,
      avgBpm,
      sampleCount: heartRateSeries.length,
      zones: { zone1, zone2, zone3, zone4, zone5 },
    },
    sleep: {
      score: sleepScore,
      durationMin,
      baseSleepNeedMin: member.profile.baseSleepNeedMin,
      sleepNeedMin,
      efficiency,
      deepMin,
      lightMin,
      remMin,
      awakeMin,
      restorativePct: Math.round(((deepMin + remMin) / durationMin) * 100),
      debtMin: Math.max(0, sleepNeedMin - durationMin),
      hasOvernight: true,
      sleepLatencyMin,
      awakeningsCount,
      breathRate,
      breathQuality,
      breathRateBaseline,
      breathStatus,
      regularity,
      hrDip: {
        nadirBpm: Math.max(40, Math.round(restingHrBpm - 2)),
        nadirTimestamp: Math.round(
          sleepWindow.startTime +
            (sleepWindow.endTime - sleepWindow.startTime) * (isAlertDay ? 0.82 : 0.42),
        ),
        nadirPct: isAlertDay ? 82 : 42,
        status: isAlertDay ? 'late' : 'early',
      },
    },
    stress,
    targetStrain: {
      minPct,
      maxPct,
      minIndex: round1((minPct / 100) * 21),
      maxIndex: round1((maxPct / 100) * 21),
      currentPct: strainPct,
      progressStatus,
      loadAdjustment: isAlertDay ? 'capped' : 'none',
      adviceCode: isAlertDay
        ? 'health_alert_rest'
        : progressStatus === 'in_zone'
          ? 'in_zone_done'
          : progressStatus === 'above'
            ? 'above_target'
            : zone === 'green'
              ? 'green_push'
              : zone === 'yellow'
                ? 'yellow_steady'
                : 'red_recover',
    },
    trainingLoad,
    cardioFitness,
    workouts: dayWorkouts,
    hrvMs,
    hrvRange: { min: Math.round(hrvMs - 11), max: Math.round(hrvMs + 14) },
    restingHrBpm,
    spo2Avg,
    steps,
    activeCalories,
    caloriesSource: 'heart_rate',
    bmrCalories,
    totalCalories,
    stepGoal: member.profile.stepGoal ?? 8000,
    sleepStages,
    sleepWindow,
    heartRateSeries,
    hourlyStepsSeries,
    stressSeries,
    miConnected: member.miStatus.connected,
    syncStatus: member.miStatus.syncStatus,
    syncing: false,
  };

  const trend: TrendPoint = {
    date: isoDate,
    recoveryScore,
    recoveryZone: zone,
    strainPct,
    strainIndex,
    rawTrimp,
    aerobicMin,
    sleepScore,
    sleepDurationMin: durationMin,
    hrvMs,
    restingHrBpm,
    spo2Avg,
    stressAvg,
    highStressMin: stress.highStressMin,
    steps,
    activeCalories,
  };

  return { overview, trend, workouts: dayWorkouts };
}

function buildPendingDayOverview(member: DemoMemberState, isoDate: string): DailyOverview {
  return {
    date: isoDate,
    recovery: {
      score: null,
      zone: 'pending',
      calibrating: false,
      hrvComponent: null,
      rhrComponent: null,
      sleepComponent: null,
      hrvBaseline: { mean: member.hrvMean, std: 6.4, count: 30 },
      rhrBaseline: { mean: member.rhrMean, std: 2.1, count: 30 },
      hrvDeltaPct: null,
      rhrDeltaBpm: null,
      spo2Penalty: 0,
      notes: [],
    },
    strain: {
      strainPct: 0,
      strainIndex: 0,
      rawTrimp: 0,
      maxHrUsed: member.maxHr,
      restingHrUsed: member.rhrMean,
      peakBpm: null,
      avgBpm: null,
      sampleCount: 0,
      zones: { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 },
    },
    sleep: {
      score: null,
      durationMin: 0,
      sleepNeedMin: member.profile.baseSleepNeedMin,
      efficiency: 0,
      deepMin: 0,
      lightMin: 0,
      remMin: 0,
      awakeMin: 0,
      restorativePct: 0,
      debtMin: 0,
    },
    hrvMs: null,
    hrvRange: null,
    restingHrBpm: null,
    spo2Avg: null,
    steps: 0,
    activeCalories: 0,
    bmrCalories: calcDemoBmr(member.profile),
    totalCalories: calcDemoBmr(member.profile),
    stepGoal: member.profile.stepGoal ?? 8000,
    sleepStages: [],
    sleepWindow: null,
    heartRateSeries: [],
    hourlyStepsSeries: [],
    miConnected: member.miStatus.connected,
    syncStatus: member.miStatus.syncStatus,
    syncing: false,
  };
}

function getMemberTrendsAndDays(member: DemoMemberState): {
  daysByDate: Map<string, DailyOverview>;
  points: TrendPoint[];
  allWorkouts: WorkoutSummary[];
} {
  const todayIso = getTodayIsoDate();
  const startIso = addDaysIso(todayIso, -(TOTAL_DAYS - 1));
  const daysByDate = new Map<string, DailyOverview>();
  const points: TrendPoint[] = [];
  const allWorkouts: WorkoutSummary[] = [];

  for (let i = 0; i < TOTAL_DAYS; i++) {
    const iso = addDaysIso(startIso, i);
    const { overview, trend, workouts } = buildDayForMember(member, iso, todayIso, i);
    daysByDate.set(iso, overview);
    points.push(trend);
    allWorkouts.push(...workouts);
  }

  allWorkouts.sort((a, b) => b.startTime - a.startTime);
  return { daysByDate, points, allWorkouts };
}

function buildDemoPeriodComparison(
  allPoints: TrendPoint[],
  targetDate: string,
): PeriodComparisonResult {
  const byDate = new Map(allPoints.map((p) => [p.date, p]));
  const target = byDate.get(targetDate) ?? allPoints[allPoints.length - 1];
  const start7d = addDaysIso(targetDate, -7);
  const start30d = addDaysIso(targetDate, -30);
  const endPrior = addDaysIso(targetDate, -1);
  const prior7d = allPoints.filter((p) => p.date >= start7d && p.date <= endPrior);
  const prior30d = allPoints.filter((p) => p.date >= start30d && p.date <= endPrior);

  type Spec = {
    key: ComparisonMetricKey;
    polarity: 'higher_better' | 'lower_better' | 'cumulative';
    deadband: number;
    decimals: 0 | 1;
    geometric?: boolean;
    extract: (p: TrendPoint) => number | null;
  };

  const specs: Spec[] = [
    { key: 'recovery', polarity: 'higher_better', deadband: 2, decimals: 0, extract: (p) => p.recoveryScore },
    { key: 'hrv', polarity: 'higher_better', deadband: 1, decimals: 1, geometric: true, extract: (p) => p.hrvMs },
    { key: 'rhr', polarity: 'lower_better', deadband: 1, decimals: 1, extract: (p) => p.restingHrBpm },
    { key: 'sleep', polarity: 'higher_better', deadband: 10, decimals: 0, extract: (p) => (p.sleepDurationMin > 0 ? p.sleepDurationMin : null) },
    { key: 'spo2', polarity: 'higher_better', deadband: 0.5, decimals: 1, extract: (p) => p.spo2Avg ?? null },
    { key: 'steps', polarity: 'cumulative', deadband: 300, decimals: 0, extract: (p) => (p.steps > 0 ? p.steps : null) },
    { key: 'activeCalories', polarity: 'cumulative', deadband: 30, decimals: 0, extract: (p) => ((p.activeCalories ?? 0) > 0 ? (p.activeCalories ?? 0) : null) },
    { key: 'strain', polarity: 'cumulative', deadband: 3, decimals: 0, extract: (p) => (p.strainPct > 0 ? p.strainPct : null) },
    { key: 'stress', polarity: 'lower_better', deadband: 2, decimals: 0, extract: (p) => p.stressAvg ?? null },
  ];

  const roundVal = (v: number, dec: 0 | 1) => (dec === 1 ? round1(v) : Math.round(v));
  const avgOf = (vals: number[], geo?: boolean): number | null => {
    if (vals.length === 0) return null;
    if (geo) {
      const lnMean = vals.reduce((s, v) => s + Math.log(v), 0) / vals.length;
      return Math.exp(lnMean);
    }
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  };
  const makeStat = (todayVal: number, vals: number[], spec: Spec): ComparisonWindowStat => {
    const rawAvg = avgOf(vals, spec.geometric);
    if (rawAvg == null) return { avg: null, delta: null, count: 0, sentiment: 'neutral' };
    const avg = roundVal(rawAvg, spec.decimals);
    const delta = roundVal(todayVal - avg, spec.decimals);
    let sentiment: ComparisonSentiment = 'neutral';
    if (Math.abs(delta) >= spec.deadband) {
      if (spec.polarity === 'higher_better') sentiment = delta > 0 ? 'positive' : 'negative';
      else if (spec.polarity === 'lower_better') sentiment = delta < 0 ? 'positive' : 'negative';
      else sentiment = delta > 0 ? 'positive' : 'neutral';
    }
    return { avg, delta, count: vals.length, sentiment };
  };

  const rows: ComparisonMetricRow[] = [];
  const excludedMetrics: ComparisonMetricKey[] = [];
  for (const spec of specs) {
    const tv = target ? spec.extract(target) : null;
    if (tv == null) {
      excludedMetrics.push(spec.key);
      continue;
    }
    const todayValue = roundVal(tv, spec.decimals);
    const v7 = prior7d.map(spec.extract).filter((v): v is number => v != null);
    const v30 = prior30d.map(spec.extract).filter((v): v is number => v != null);
    rows.push({
      key: spec.key,
      todayValue,
      w7: makeStat(todayValue, v7, spec),
      w30: makeStat(todayValue, v30, spec),
    });
  }

  return {
    targetDate,
    isTargetToday: true,
    days7d: prior7d.length,
    days30d: prior30d.length,
    rows,
    excludedMetrics,
  };
}

export async function demoPingServer(): Promise<PingResult> {
  const active = getActiveMember();
  return {
    ok: true,
    service: 'miband-pulse',
    authRequired: false,
    hasPasswordAuth: false,
    authenticated: true,
    multiUser: demoMembers.length > 1,
    userCount: demoMembers.length,
    user: active.user,
  };
}

export async function demoLoginToServer(): Promise<{
  token: string;
  expiresAt: number | null;
  user: AuthUser | null;
}> {
  const active = getActiveMember();
  return {
    token: active.personalToken,
    expiresAt: null,
    user: active.user,
  };
}

function parseJsonBody<T>(init?: RequestInit): T {
  if (!init?.body || typeof init.body !== 'string') return {} as T;
  return JSON.parse(init.body) as T;
}

export async function demoApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const url = new URL(path, 'https://demo.local');
  const pathname = url.pathname;
  const active = getActiveMember();

  if (pathname === '/api/dashboard/today' && method === 'GET') {
    const todayIso = getTodayIsoDate();
    const { daysByDate } = getMemberTrendsAndDays(active);
    return (daysByDate.get(todayIso) ?? buildPendingDayOverview(active, todayIso)) as T;
  }

  if (pathname.startsWith('/api/dashboard/day/') && method === 'GET') {
    const date = pathname.slice('/api/dashboard/day/'.length);
    const { daysByDate } = getMemberTrendsAndDays(active);
    return (daysByDate.get(date) ?? buildPendingDayOverview(active, date)) as T;
  }

  if (pathname === '/api/dashboard/trends' && method === 'GET') {
    const reqDays = Math.min(TOTAL_DAYS, Math.max(7, Number(url.searchParams.get('days') ?? 30) || 30));
    const { points, daysByDate, allWorkouts } = getMemberTrendsAndDays(active);
    const slice = points.slice(-reqDays);
    const startIso = slice[0]?.date ?? getTodayIsoDate();
    const todayOverview = daysByDate.get(getTodayIsoDate());
    const calVals = slice.map((p) => p.activeCalories ?? 0).filter((v) => v > 0);
    const avgActiveCalories =
      calVals.length > 0 ? Math.round(calVals.reduce((a, b) => a + b, 0) / calVals.length) : null;
    const stressVals = slice
      .map((p) => p.stressAvg)
      .filter((v): v is number => v != null && v > 0);
    const avgStress =
      stressVals.length > 0
        ? Math.round(stressVals.reduce((a, b) => a + b, 0) / stressVals.length)
        : null;

    // Pair day d stress with day d+1 HRV for demo correlation callout
    let stressHrvCorrelation: StressHrvCorrelation | null = null;
    const hrvByDate = new Map<string, number>();
    for (const p of points) {
      if (p.hrvMs != null) hrvByDate.set(p.date, p.hrvMs);
    }
    const corrSource = slice.length >= 14 ? slice : points;
    const pairs: Array<{ stress: number; nextHrv: number }> = [];
    for (const p of corrSource) {
      if (p.stressAvg == null) continue;
      const nextHrv = hrvByDate.get(addDaysIso(p.date, 1));
      if (nextHrv != null) pairs.push({ stress: p.stressAvg, nextHrv });
    }
    if (pairs.length >= 7) {
      const th = 45;
      const hi = pairs.filter((p) => p.stress >= th);
      const lo = pairs.filter((p) => p.stress < th);
      if (hi.length >= 2 && lo.length >= 2) {
        const hiAvg = round1(hi.reduce((s, p) => s + p.nextHrv, 0) / hi.length);
        const loAvg = round1(lo.reduce((s, p) => s + p.nextHrv, 0) / lo.length);
        stressHrvCorrelation = {
          pairedDays: pairs.length,
          highStressDays: hi.length,
          calmDays: lo.length,
          thresholdStress: th,
          highStressNextHrvAvg: hiAvg,
          calmNextHrvAvg: loAvg,
          hrvDiffPct: Math.round(((hiAvg - loAvg) / loAvg) * 100),
        };
      }
    }

    const recent7dHrvVals = points
      .slice(-7)
      .map((p) => p.hrvMs)
      .filter((v): v is number => v != null && v >= 5);
    const demo7dGeo =
      recent7dHrvVals.length > 0
        ? round1(
            Math.exp(
              recent7dHrvVals.reduce((s, v) => s + Math.log(v), 0) / recent7dHrvVals.length,
            ),
          )
        : round1(active.hrvMean);
    const demoHrvDeltaPct = Math.round(((demo7dGeo - active.hrvMean) / active.hrvMean) * 100);
    const resp: TrendsResponse = {
      days: reqDays,
      hrvBaselineMean: round1(active.hrvMean),
      hrvBaselineStd: 6.4,
      hrvStatus: {
        status: 'balanced',
        rolling7dGeoMean: demo7dGeo,
        baselineGeoMean: round1(active.hrvMean),
        zScore: round1((demo7dGeo - active.hrvMean) / 6.4),
        deltaPct: demoHrvDeltaPct,
        recent7dCount: recent7dHrvVals.length,
        baselineCount: Math.max(30, points.length - 1),
        balancedLowMs: round1(active.hrvMean * 0.93),
        balancedHighMs: round1(active.hrvMean * 1.15),
      },
      rhrBaselineMean: round1(active.rhrMean),
      rhrBaselineStd: 2.1,
      trainingLoad: todayOverview?.trainingLoad,
      cardioFitness: todayOverview?.cardioFitness,
      avgActiveCalories,
      bmrCalories: calcDemoBmr(active.profile),
      avgStress,
      stressHrvCorrelation,
      periodComparison: buildDemoPeriodComparison(points, getTodayIsoDate()),
      workouts: allWorkouts.filter((w) => w.date >= startIso),
      points: slice,
    };
    return resp as T;
  }

  if (pathname === '/api/mi/status' && method === 'GET') {
    return { ...active.miStatus } as T;
  }

  if (pathname === '/api/mi/region' && method === 'PUT') {
    const body = parseJsonBody<{ region?: string }>(init);
    const region = body.region || 'sg';
    const hostMap: Record<string, string> = {
      cn: 'hlth.io.mi.com',
      sg: 'sg.hlth.io.mi.com',
      us: 'us.hlth.io.mi.com',
      de: 'de.hlth.io.mi.com',
      ru: 'ru.hlth.io.mi.com',
      i2: 'i2.hlth.io.mi.com',
    };
    active.miStatus = {
      ...active.miStatus,
      region,
      healthHost: hostMap[region] ?? `${region}.hlth.io.mi.com`,
    };
    return { ok: true, region, healthHost: active.miStatus.healthHost } as T;
  }

  if (pathname === '/api/mi/login/password' && method === 'POST') {
    active.miStatus = {
      ...active.miStatus,
      connected: true,
    };
    return { ok: true, userId: active.miStatus.userId, region: active.miStatus.region } as T;
  }

  if (pathname === '/api/mi/login/otp' && method === 'POST') {
    return { ok: true, userId: active.miStatus.userId, region: active.miStatus.region } as T;
  }

  if (pathname === '/api/mi/login/otp/resend' && method === 'POST') {
    return { ok: true, maskedTarget: 'a***@demo.example' } as T;
  }

  if (pathname === '/api/mi/logout' && method === 'POST') {
    active.miStatus = { ...active.miStatus, connected: false };
    return { ok: true } as T;
  }

  if (pathname === '/api/sync/now' && method === 'POST') {
    await new Promise((r) => setTimeout(r, 350));
    const counts = {
      heartRate: 240,
      restingHr: 1,
      sleep: 1,
      spo2: 18,
      steps: 1,
      hrvSessionsFound: 1,
    };
    active.miStatus = {
      ...active.miStatus,
      syncStatus: {
        lastSyncAt: Math.floor(Date.now() / 1000),
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastCounts: counts,
      },
    };
    return { ok: true, result: counts } as T;
  }

  if (pathname === '/api/settings' && method === 'GET') {
    return {
      profile: { ...active.profile },
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Taipei',
    } as T;
  }

  if (pathname === '/api/settings' && method === 'PUT') {
    const patch = parseJsonBody<Partial<UserProfileSettings>>(init);
    active.profile = { ...active.profile, ...patch };
    return { profile: { ...active.profile } } as T;
  }

  if (pathname === '/api/account' && method === 'GET') {
    const info: AccountInfoResponse = {
      user: { ...active.user },
      personalApiToken: active.personalToken,
      authRequired: false,
    };
    return info as T;
  }

  if (pathname === '/api/account' && method === 'PUT') {
    const patch = parseJsonBody<{ displayName?: string; username?: string }>(init);
    if (patch.displayName?.trim()) active.user.displayName = patch.displayName.trim();
    if (patch.username?.trim()) active.user.username = patch.username.trim();
    return { ok: true, user: { ...active.user } } as T;
  }

  if (pathname === '/api/account/token/rotate' && method === 'POST') {
    active.personalToken = `demo-shortcuts-${active.user.username}-${Math.random().toString(36).slice(2, 8)}`;
    return { ok: true, personalApiToken: active.personalToken } as T;
  }

  if (pathname === '/api/users' && method === 'GET') {
    const users: FamilyMemberSummary[] = demoMembers.map((m) => ({
      ...m.user,
      miConnected: m.miStatus.connected,
      lastSyncAt: m.miStatus.syncStatus.lastSyncAt,
    }));
    return { users } as T;
  }

  if (pathname === '/api/users' && method === 'POST') {
    const body = parseJsonBody<{ username: string; displayName: string; role?: UserRole }>(init);
    const id = `demo-${Date.now().toString(36)}`;
    const newMember: DemoMemberState = {
      user: {
        id,
        username: body.username.trim() || `member${demoMembers.length + 1}`,
        displayName: body.displayName.trim() || 'Member',
        role: body.role ?? 'member',
        createdAt: Math.floor(Date.now() / 1000),
        hasPassword: false,
      },
      profile: {
        age: 30,
        sex: 'male',
        customMaxHr: null,
        baseSleepNeedMin: 450,
        syncIntervalMinutes: 60,
        language: 'zh-TW',
      },
      miStatus: {
        connected: true,
        userId: `227390000${demoMembers.length + 1} (Demo)`,
        region: 'sg',
        healthHost: 'sg.hlth.io.mi.com',
        syncing: false,
        syncStatus: {
          lastSyncAt: Math.floor(Date.now() / 1000) - 1200,
          lastSyncStatus: 'ok',
          lastSyncError: null,
          lastCounts: {
            heartRate: 210,
            restingHr: 1,
            sleep: 1,
            spo2: 16,
            steps: 1,
            hrvSessionsFound: 1,
          },
        },
      },
      personalToken: `demo-shortcuts-${id}`,
      seedOffset: 300 + demoMembers.length * 41,
      hrvMean: 59,
      rhrMean: 56,
      maxHr: 185,
    };
    demoMembers.push(newMember);
    return { ok: true, user: { ...newMember.user } } as T;
  }

  if (pathname.startsWith('/api/users/') && method === 'PUT') {
    const id = pathname.slice('/api/users/'.length);
    const target = demoMembers.find((m) => m.user.id === id);
    if (!target) throw new Error('User not found');
    const patch = parseJsonBody<{ username?: string; displayName?: string; role?: UserRole }>(init);
    if (patch.displayName?.trim()) target.user.displayName = patch.displayName.trim();
    if (patch.username?.trim()) target.user.username = patch.username.trim();
    if (patch.role) target.user.role = patch.role;
    return { ok: true, user: { ...target.user } } as T;
  }

  if (pathname.startsWith('/api/users/') && method === 'DELETE') {
    const id = pathname.slice('/api/users/'.length);
    const idx = demoMembers.findIndex((m) => m.user.id === id);
    if (idx === -1) throw new Error('User not found');
    if (id === activeUserId) throw new Error('Cannot delete the currently active account.');
    if (demoMembers.length <= 1) throw new Error('Cannot delete the only remaining account.');
    demoMembers.splice(idx, 1);
    return { ok: true } as T;
  }

  if (pathname === '/api/auth/switch' && method === 'POST') {
    const body = parseJsonBody<{ userId: string }>(init);
    const target = demoMembers.find((m) => m.user.id === body.userId);
    if (!target) throw new Error('User not found');
    activeUserId = target.user.id;
    return {
      ok: true,
      token: target.personalToken,
      user: { ...target.user },
    } as T;
  }

  throw new Error(`Unsupported demo route: ${method} ${pathname}`);
}
