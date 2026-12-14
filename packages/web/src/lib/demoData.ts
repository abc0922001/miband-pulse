import {
  buildDailyOverview,
  buildTrends,
  DEFAULT_USER_PROFILE,
  formatDateInTz,
  HeartRateSample,
  normalizeUserProfilePatch,
  PulseDataReader,
  shiftIsoDate,
  SleepStage,
  SpO2Sample,
  StoredSleepRow,
  StoredWorkoutRow,
  StressSample,
} from '@miband-pulse/core';
import type { PingResult } from './api';
import type {
  AccountInfoResponse,
  AuthUser,
  DailyOverview,
  FamilyMemberSummary,
  MiStatusResponse,
  TrendsResponse,
  UserProfileSettings,
  UserRole,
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
}

const HISTORY_DAYS = 95; // Enough for 60D Trends + 60D rolling baseline lookback
const INITIAL_NOW_SEC = Math.floor(Date.now() / 1000);

function detectDemoTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Taipei';
  } catch {
    return 'Asia/Taipei';
  }
}

function getTodayIsoDate(timeZone: string): string {
  return formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
}

function dayEpochStartSec(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d, 0, 0, 0) / 1000) - 8 * 3600;
}

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function buildSleepStages(
  startTime: number,
  durationMin: number,
  deepMin: number,
  remMin: number,
  awakeMin: number,
): SleepStage[] {
  const endTime = startTime + durationMin * 60;
  const lightMin = Math.max(20, durationMin - deepMin - remMin - awakeMin);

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

  const stages: SleepStage[] = [];
  let cursor = startTime;
  for (let i = 0; i < segments.length; i++) {
    const segEnd =
      i === segments.length - 1 ? endTime : Math.min(endTime, cursor + segments[i].min * 60);
    if (segEnd > cursor) {
      stages.push({ startTime: cursor, endTime: segEnd, stage: segments[i].stage });
      cursor = segEnd;
    }
  }
  return stages;
}

/**
 * In-memory synthetic `PulseDataReader` generating 95 days of realistic raw Mi Band
 * telemetry so Demo mode executes the exact same `@miband-pulse/core` analytics engine
 * as Server and Mobile with zero formula drift.
 */
class DemoPulseDataReader implements PulseDataReader {
  private readonly sleepRows: StoredSleepRow[] = [];
  private readonly rhrMap = new Map<string, number>();
  private readonly hrByDate = new Map<string, HeartRateSample[]>();
  private readonly spo2ByDate = new Map<string, number[]>();
  private readonly spo2Samples: SpO2Sample[] = [];
  private readonly stressByDate = new Map<string, StressSample[]>();
  private readonly stepsByDate = new Map<string, number>();
  private readonly hourlyStepsByDate = new Map<string, Array<{ ts: number; steps: number }>>();
  private readonly caloriesByDate = new Map<string, number>();
  private readonly workouts: StoredWorkoutRow[] = [];

  constructor(
    private readonly member: DemoMemberState,
    public readonly anchorDate: string,
  ) {
    this.populate();
  }

  private populate(): void {
    const { seedOffset, hrvMean, rhrMean, user } = this.member;
    const isAlex = user.id === 'demo-alex';
    const basePace = isAlex ? 320 : 358; // ~5:20/km (Alex) vs ~5:58/km (Jamie)

    for (let daysAgo = HISTORY_DAYS - 1; daysAgo >= 0; daysAgo--) {
      const date = shiftIsoDate(this.anchorDate, -daysAgo);
      const dayStart = dayEpochStartSec(date);
      const seed = seedOffset + (HISTORY_DAYS - daysAgo) * 17;
      const u1 = seededUnit(seed);
      const u2 = seededUnit(seed + 31);
      const u3 = seededUnit(seed + 73);

      const isAlertDay = daysAgo === DEMO_HEALTH_ALERT_DAYS_AGO;
      const isTravelWindow = daysAgo <= DEMO_TRAVEL_DAYS_AGO;
      // Simulate a westward -6h trip (UTC+8 -> UTC+2) starting DEMO_TRAVEL_DAYS_AGO so
      // viewing that date triggers genuine Core travel protection while Today is adapted.
      const tzOffsetMin = isTravelWindow ? 120 : 480;

      // High-stress days vs calm days (creates a clean, realistic stress -> next-day HRV signal)
      const prevSeed = seedOffset + (HISTORY_DAYS - (daysAgo + 1)) * 17;
      const prevWasHighStress = (daysAgo + 1) % 3 === 0 || seededUnit(prevSeed + 55) > 0.68;
      const isHighStressDay = daysAgo % 3 === 0 || u3 > 0.68;

      const hrv = Math.round(
        isAlertDay
          ? hrvMean - 20
          : hrvMean + (u1 - 0.5) * 14 + (prevWasHighStress ? -7 : 4),
      );
      const rhr = Math.round(
        isAlertDay ? rhrMean + 8 : rhrMean + (u2 - 0.5) * 5 + (prevWasHighStress ? 2 : -1),
      );
      this.rhrMap.set(date, rhr);

      // Sleep session (bedtime ~23:10 +/- 25m, duration ~7.2-8.2h, latency 9-18m)
      const bedtimeJitterMin = Math.round((u2 - 0.5) * 40);
      const sleepStart = dayStart - 50 * 60 + bedtimeJitterMin * 60;
      const durationMin = isAlertDay
        ? 375
        : Math.round(435 + (u1 - 0.45) * 80);
      const sleepEnd = sleepStart + durationMin * 60;
      const deepMin = Math.round(durationMin * (0.21 + (u3 - 0.5) * 0.06));
      const remMin = Math.round(durationMin * (0.22 + (u1 - 0.5) * 0.05));
      const awakeMin = Math.round(10 + u2 * 12);
      const lightMin = Math.max(20, durationMin - deepMin - remMin - awakeMin);
      const latencyMin = 10 + Math.round(u3 * 8);
      const breathRate = isAlertDay
        ? 18.6
        : Math.round((14.2 + (u2 - 0.5) * 1.4) * 10) / 10;

      this.sleepRows.push({
        startTime: sleepStart,
        endTime: sleepEnd,
        date,
        durationMin,
        deepMin,
        lightMin,
        remMin,
        awakeMin,
        efficiency: Math.min(98, Math.max(82, Math.round(((durationMin - awakeMin) / durationMin) * 100))),
        stages: buildSleepStages(sleepStart, durationMin, deepMin, remMin, awakeMin),
        avgHrvMs: hrv,
        minHrvMs: Math.max(18, hrv - 14),
        maxHrvMs: hrv + 18,
        hrvAnalysisTimeSec: sleepEnd - 1800,
        avgHr: rhr + 3,
        inBedStartTs: sleepStart - latencyMin * 60,
        inBedEndTs: sleepEnd + 5 * 60,
        breathRate,
        breathQuality: isAlertDay ? 72 : 91,
        tzOffsetMin,
      });

      // Workouts: today has a crisp outdoor run; 1 hilly trail run on daysAgo=4 so
      // cardioFitness.excludedHillyWorkoutsCount === 1; regular running/cycling/strength cadence.
      let workoutWindow: { start: number; end: number; peakHr: number } | null = null;
      const isFlatRunDay =
        daysAgo === 0 || (daysAgo > 0 && daysAgo !== 4 && !isAlertDay && daysAgo % 3 === 1);
      const isHillyTrailDay = daysAgo === 4;
      const isCyclingDay = !isFlatRunDay && !isHillyTrailDay && !isAlertDay && daysAgo % 4 === 2;
      const isStrengthDay = !isFlatRunDay && !isHillyTrailDay && !isCyclingDay && !isAlertDay && daysAgo % 5 === 3;

      if (isFlatRunDay || isHillyTrailDay) {
        const wStart = dayStart + 18 * 3600 + 15 * 60;
        const durationSec = isHillyTrailDay ? 2700 : 2100 + Math.round(u1 * 900);
        const wEnd = wStart + durationSec;
        const distanceM = isHillyTrailDay ? 6200 : Math.round((durationSec / basePace) * 1000);
        const avgHr = isHillyTrailDay ? 158 : Math.round(146 + (u2 - 0.5) * 8);
        const maxHr = avgHr + 16;
        const cal = Math.round((durationSec / 60) * (isAlex ? 10.8 : 8.9));
        workoutWindow = { start: wStart, end: wEnd, peakHr: avgHr };
        this.workouts.push({
          startTime: wStart,
          endTime: wEnd,
          date,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec,
          distanceM,
          calories: cal,
          avgHr,
          maxHr,
          minHr: avgHr - 28,
          avgPaceSecPerKm: Math.round(durationSec / (distanceM / 1000)),
          maxSpeedKmh: Math.round((3600 / (basePace - 35)) * 10) / 10,
          steps: Math.round((durationSec / 60) * 170),
          avgCadence: 168 + Math.round(u3 * 6),
          zonesSec: {
            warmup: Math.round(durationSec * 0.08),
            fatBurn: Math.round(durationSec * 0.16),
            aerobic: Math.round(durationSec * 0.56),
            anaerobic: Math.round(durationSec * 0.17),
            extreme: Math.round(durationSec * 0.03),
          },
          elevationGainM: isHillyTrailDay ? 245 : 18 + Math.round(u1 * 14),
          elevationLossM: isHillyTrailDay ? 240 : 16 + Math.round(u2 * 12),
          aerobicEffect: isHillyTrailDay ? 4.1 : 3.4,
          anaerobicEffect: isHillyTrailDay ? 2.4 : 1.5,
          recoveryTimeHours: isHillyTrailDay ? 28 : 18,
          avgStrideCm: isAlex ? 112 : 98,
          avgGroundContactMs: isAlex ? 236 : 248,
          tzOffsetMin,
        });
      } else if (isCyclingDay) {
        const wStart = dayStart + 17 * 3600 + 30 * 60;
        const durationSec = 2700;
        const wEnd = wStart + durationSec;
        const avgHr = 136 + Math.round(u1 * 8);
        workoutWindow = { start: wStart, end: wEnd, peakHr: avgHr };
        this.workouts.push({
          startTime: wStart,
          endTime: wEnd,
          date,
          sportKey: 'outdoor_cycling',
          category: 'cycling',
          sportType: 7,
          durationSec,
          distanceM: 18400,
          calories: 410,
          avgHr,
          maxHr: avgHr + 18,
          minHr: 102,
          avgPaceSecPerKm: null,
          maxSpeedKmh: 33.4,
          steps: null,
          avgCadence: null,
          zonesSec: {
            warmup: 240,
            fatBurn: 780,
            aerobic: 1380,
            anaerobic: 300,
            extreme: 0,
          },
          elevationGainM: 120,
          elevationLossM: 118,
          aerobicEffect: 3.2,
          anaerobicEffect: 1.1,
          recoveryTimeHours: 14,
          tzOffsetMin,
        });
      } else if (isStrengthDay) {
        const wStart = dayStart + 19 * 3600;
        const durationSec = 2400;
        const wEnd = wStart + durationSec;
        const avgHr = 122 + Math.round(u2 * 8);
        workoutWindow = { start: wStart, end: wEnd, peakHr: avgHr };
        this.workouts.push({
          startTime: wStart,
          endTime: wEnd,
          date,
          sportKey: 'strength_training',
          category: 'strength',
          sportType: 14,
          durationSec,
          distanceM: null,
          calories: 260,
          avgHr,
          maxHr: avgHr + 22,
          minHr: 90,
          avgPaceSecPerKm: null,
          maxSpeedKmh: null,
          steps: null,
          avgCadence: null,
          zonesSec: {
            warmup: 420,
            fatBurn: 1080,
            aerobic: 780,
            anaerobic: 120,
            extreme: 0,
          },
          aerobicEffect: 2.1,
          anaerobicEffect: 1.8,
          recoveryTimeHours: 12,
          tzOffsetMin,
        });
      }

      // 5-minute continuous HR series across 24h (overnight dip + daytime baseline + workout peak)
      const hrSamples: HeartRateSample[] = [];
      for (let m = 0; m < 1440; m += 5) {
        const ts = dayStart + m * 60;
        let bpm: number;
        if (ts >= sleepStart && ts <= sleepEnd) {
          const progress = (ts - sleepStart) / Math.max(1, sleepEnd - sleepStart);
          // Early-to-mid night nadir around 35% into sleep
          const dip = Math.cos((progress - 0.35) * Math.PI) * -5;
          bpm = Math.round(rhr + 4 + dip + Math.sin(m * 0.13 + seed) * 2);
        } else if (workoutWindow && ts >= workoutWindow.start && ts <= workoutWindow.end) {
          const wProg = (ts - workoutWindow.start) / Math.max(1, workoutWindow.end - workoutWindow.start);
          bpm = Math.round(workoutWindow.peakHr - 8 + Math.sin(wProg * Math.PI) * 14);
        } else {
          const hour = m / 60;
          const circadian = Math.sin(((hour - 7) / 16) * Math.PI) * 14;
          bpm = Math.round(rhr + 18 + Math.max(0, circadian) + Math.sin(m * 0.07 + seed) * 5);
        }
        hrSamples.push({ timestamp: ts, bpm: Math.max(40, Math.min(195, bpm)), source: 'heart_rate' });
      }
      this.hrByDate.set(date, hrSamples);

      // Timestamped overnight SpO2 (every 30 min during sleep)
      const spo2Vals: number[] = [];
      const baseSpo2 = isAlertDay ? 94 : 98;
      for (let ts = sleepStart + 1800; ts < sleepEnd - 900; ts += 1800) {
        const val = Math.min(100, Math.max(91, baseSpo2 + (seededUnit(ts + seed) > 0.65 ? 1 : 0)));
        spo2Vals.push(val);
        this.spo2Samples.push({ timestamp: ts, value: val });
      }
      this.spo2ByDate.set(date, spo2Vals);

      // Daytime stress samples (every 30 min between 08:00 and 22:00)
      const stressSamples: StressSample[] = [];
      const stressBase = isAlertDay ? 68 : isHighStressDay ? 56 : 31;
      for (let h = 8; h <= 21; h++) {
        for (const min of [0, 30]) {
          const ts = dayStart + h * 3600 + min * 60;
          const workPeak = h >= 10 && h <= 17 ? 12 : -6;
          const val = Math.round(
            Math.max(12, Math.min(92, stressBase + workPeak + (seededUnit(ts + seed) - 0.5) * 18)),
          );
          stressSamples.push({ timestamp: ts, value: val, source: 'stress' });
        }
      }
      this.stressByDate.set(date, stressSamples);

      // Hourly steps + total steps & device calories
      const hourlySteps: Array<{ ts: number; steps: number }> = [];
      let totalSteps = 0;
      for (let h = 7; h <= 22; h++) {
        const ts = dayStart + h * 3600;
        const isWorkoutHour = workoutWindow && ts >= workoutWindow.start - 1800 && ts <= workoutWindow.end;
        const baseHour = isWorkoutHour
          ? 2400
          : h === 8 || h === 12 || h === 18
            ? 850
            : 320;
        const s = Math.max(40, Math.round(baseHour * (0.75 + seededUnit(ts + seed) * 0.55)));
        hourlySteps.push({ ts, steps: s });
        totalSteps += s;
      }
      this.hourlyStepsByDate.set(date, hourlySteps);
      this.stepsByDate.set(date, totalSteps);
      this.caloriesByDate.set(date, Math.round(totalSteps * 0.042 + (workoutWindow ? 320 : 120)));
    }

    this.spo2Samples.sort((a, b) => a.timestamp - b.timestamp);
    this.workouts.sort((a, b) => b.startTime - a.startTime);
  }

  getUserProfile(): UserProfileSettings {
    return { ...this.member.profile };
  }

  getSleepSessionsByDateRange(startDate: string, endDate: string): StoredSleepRow[] {
    return this.sleepRows.filter((s) => s.date >= startDate && s.date <= endDate);
  }

  getRestingHrRange(startDate: string, endDate: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const [d, v] of this.rhrMap) if (d >= startDate && d <= endDate) out.set(d, v);
    return out;
  }

  getHeartRateByDateRange(startDate: string, endDate: string): Map<string, HeartRateSample[]> {
    const out = new Map<string, HeartRateSample[]>();
    for (const [d, v] of this.hrByDate) if (d >= startDate && d <= endDate) out.set(d, v);
    return out;
  }

  getSpO2ByDateRange(startDate: string, endDate: string): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (const [d, v] of this.spo2ByDate) if (d >= startDate && d <= endDate) out.set(d, v);
    return out;
  }

  getSpO2SamplesByTimestampRange(startTs: number, endTs: number): number[] {
    return this.spo2Samples
      .filter((s) => s.timestamp >= startTs && s.timestamp <= endTs)
      .map((s) => s.value);
  }

  getSpO2SamplesWithTimestampsByDateRange(): SpO2Sample[] {
    return this.spo2Samples;
  }

  getStressByDateRange(startDate: string, endDate: string): Map<string, StressSample[]> {
    const out = new Map<string, StressSample[]>();
    for (const [d, v] of this.stressByDate) if (d >= startDate && d <= endDate) out.set(d, v);
    return out;
  }

  getStepsByDateRange(startDate: string, endDate: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const [d, v] of this.stepsByDate) if (d >= startDate && d <= endDate) out.set(d, v);
    return out;
  }

  getHourlyStepsByDateRange(
    startDate: string,
    endDate: string,
  ): Map<string, Array<{ ts: number; steps: number }>> {
    const out = new Map<string, Array<{ ts: number; steps: number }>>();
    for (const [d, v] of this.hourlyStepsByDate) if (d >= startDate && d <= endDate) out.set(d, v);
    return out;
  }

  getCaloriesByDateRange(startDate: string, endDate: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const [d, v] of this.caloriesByDate) if (d >= startDate && d <= endDate) out.set(d, v);
    return out;
  }

  getWorkoutsByDateRange(startDate: string, endDate: string): StoredWorkoutRow[] {
    return this.workouts.filter((w) => w.date >= startDate && w.date <= endDate);
  }
}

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
      deviceModelName: 'Xiaomi Smart Band 10',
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
          calories: 1,
          stress: 28,
          workouts: 1,
        },
      },
    },
    personalToken: 'demo-shortcuts-alex-sample-token',
    seedOffset: 101,
    hrvMean: 64,
    rhrMean: 52,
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
      deviceModelName: 'Xiaomi Smart Band 10',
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
          calories: 1,
          stress: 26,
          workouts: 1,
        },
      },
    },
    personalToken: 'demo-shortcuts-jamie-sample-token',
    seedOffset: 202,
    hrvMean: 56,
    rhrMean: 58,
  },
];

let activeUserId = demoMembers[0].user.id;
const readerCache = new Map<string, DemoPulseDataReader>();

function getActiveMember(): DemoMemberState {
  return demoMembers.find((m) => m.user.id === activeUserId) ?? demoMembers[0];
}

function getDemoReader(member: DemoMemberState, todayIso: string): DemoPulseDataReader {
  const key = `${member.user.id}:${todayIso}`;
  let reader = readerCache.get(key);
  if (!reader) {
    reader = new DemoPulseDataReader(member, todayIso);
    readerCache.set(key, reader);
  }
  return reader;
}

function parseJsonBody<T>(init?: RequestInit): T {
  if (!init?.body || typeof init.body !== 'string') return {} as T;
  try {
    return JSON.parse(init.body) as T;
  } catch {
    return {} as T;
  }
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
    user: { ...active.user },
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
    user: { ...active.user },
  };
}

export async function demoApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const [pathname, queryStr] = path.split('?');
  const params = new URLSearchParams(queryStr ?? '');
  const active = getActiveMember();
  const timeZone = detectDemoTimeZone();
  const todayIso = getTodayIsoDate(timeZone);

  if (pathname === '/api/dashboard/today' && method === 'GET') {
    const reader = getDemoReader(active, todayIso);
    const overview = buildDailyOverview(reader, todayIso, timeZone);
    return {
      ...overview,
      miConnected: active.miStatus.connected,
      syncStatus: active.miStatus.syncStatus,
      syncing: false,
    } as DailyOverview as T;
  }

  if (pathname.startsWith('/api/dashboard/day/') && method === 'GET') {
    const date = decodeURIComponent(pathname.slice('/api/dashboard/day/'.length));
    const reader = getDemoReader(active, todayIso);
    const overview = buildDailyOverview(reader, date, timeZone);
    return {
      ...overview,
      miConnected: active.miStatus.connected,
      syncStatus: active.miStatus.syncStatus,
      syncing: false,
    } as DailyOverview as T;
  }

  if (pathname === '/api/dashboard/trends' && method === 'GET') {
    const days = Number(params.get('days') ?? 30) || 30;
    const reader = getDemoReader(active, todayIso);
    const trends: TrendsResponse = buildTrends(reader, days, todayIso, 'default', timeZone);
    return trends as T;
  }

  if (pathname === '/api/mi/status' && method === 'GET') {
    return { ...active.miStatus } as T;
  }

  if (pathname === '/api/mi/region' && method === 'PUT') {
    const body = parseJsonBody<{ region?: string }>(init);
    const region = body.region ?? active.miStatus.region ?? 'sg';
    active.miStatus = {
      ...active.miStatus,
      region,
      healthHost: `${region}.hlth.io.mi.com`,
    };
    return { ok: true, region, healthHost: active.miStatus.healthHost } as T;
  }

  if (pathname === '/api/mi/login/password' && method === 'POST') {
    active.miStatus = { ...active.miStatus, connected: true };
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
      heartRate: 288,
      restingHr: 1,
      sleep: 1,
      spo2: 24,
      steps: 1,
      calories: 1,
      stress: 28,
      workouts: 1,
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
    return { ok: true, result: { ...counts, hrvSessionsFound: 1 } } as T;
  }

  if (pathname === '/api/settings' && method === 'GET') {
    return {
      profile: { ...active.profile },
      timeZone,
    } as T;
  }

  if (pathname === '/api/settings' && method === 'PUT') {
    const patch = parseJsonBody<Partial<UserProfileSettings>>(init);
    active.profile = normalizeUserProfilePatch(active.profile, patch);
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
        ...DEFAULT_USER_PROFILE,
        heightCm: 170,
        weightKg: 65,
      },
      miStatus: {
        connected: true,
        userId: `227390000${demoMembers.length + 1} (Demo)`,
        region: 'sg',
        healthHost: 'sg.hlth.io.mi.com',
        deviceModelName: 'Xiaomi Smart Band 10',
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
            calories: 1,
            stress: 24,
            workouts: 1,
          },
        },
      },
      personalToken: `demo-shortcuts-${id}`,
      seedOffset: 300 + demoMembers.length * 41,
      hrvMean: 59,
      rhrMean: 56,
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
