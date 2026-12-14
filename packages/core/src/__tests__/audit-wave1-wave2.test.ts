import { describe, expect, it } from 'vitest';
import {
  calculateDailyStrain,
  calculateHrEnergy,
  calculateOvernightHrDip,
  calculateSleepAnalysis,
  computePeriodComparison,
  dedupeStoredSleepRows,
  InMemoryAuthChallengeStore,
  mapSleepRow,
  mergeSleepRowInMemory,
  mergeWorkoutRowInMemory,
  sendEmailOtp,
  SimpleCookieJar,
  verifyEmailOtp,
  type ComparisonDailyPoint,
  type MiHttpRequest,
  type MiHttpResponse,
  type MiHttpTransport,
  type SleepSession,
  type StoredSleepRow,
  type WorkoutRecord,
} from '../index.js';
import { clusterAndMergeWorkouts, workoutRichnessScore } from '../domain/dedupe.js';
import type { PendingSession } from '../miclient/auth/challengeStore.js';
import { warmOtpSession } from '../miclient/auth/otp.js';
import { fetchFollowingRedirects, followStsRedirects } from '../miclient/auth/sts.js';

function makeSleep(overrides: Partial<StoredSleepRow> = {}): StoredSleepRow {
  return {
    date: '2026-12-10',
    startTime: 1765320000,
    endTime: 1765320000 + 480 * 60,
    durationMin: 480,
    deepMin: 100,
    lightMin: 260,
    remMin: 120,
    awakeMin: 10,
    efficiency: 96,
    stages: [{ startTime: 1765320000, endTime: 1765323600, stage: 3 }],
    avgHrvMs: null,
    minHrvMs: null,
    maxHrvMs: null,
    hrvAnalysisTimeSec: null,
    avgHr: 52,
    inBedStartTs: null,
    inBedEndTs: null,
    breathRate: null,
    breathQuality: null,
    tzOffsetMin: 480,
    ...overrides,
  };
}

function makeWorkout(overrides: Partial<WorkoutRecord> = {}): WorkoutRecord {
  return {
    startTime: 1765340000,
    endTime: 1765341800,
    sportKey: 'outdoor_running',
    category: 'running',
    sportType: 1,
    durationSec: 1800,
    distanceM: null,
    calories: null,
    avgHr: null,
    maxHr: null,
    minHr: null,
    avgPaceSecPerKm: null,
    maxSpeedKmh: null,
    steps: null,
    avgCadence: null,
    zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
    ...overrides,
  };
}

describe('Audit Wave 1 + Wave 2 Core Regression Suite', () => {
  it('H-CORE-1: calculateHrEnergy stays smooth & monotonic across Flex-HR threshold (no 86% cliff)', () => {
    const profile = { age: 30, sex: 'male' as const, heightCm: 175, weightKg: 70 };
    const rhr = 60; // flexHr = 98
    const makeSamples = (bpm: number) =>
      Array.from({ length: 60 }, (_, i) => ({ timestamp: 1765350000 + i * 60, bpm }));

    const below = calculateHrEnergy(makeSamples(97), profile, rhr, null, undefined, 6000);
    const atFlex = calculateHrEnergy(makeSamples(98), profile, rhr, null, undefined, 6000);
    const midRamp = calculateHrEnergy(makeSamples(104), profile, rhr, null, undefined, 6000);
    const fullRamp = calculateHrEnergy(makeSamples(115), profile, rhr, null, undefined, 6000);

    expect(below).not.toBeNull();
    expect(atFlex).not.toBeNull();
    expect(atFlex!.activeKcal).toBeGreaterThanOrEqual(below!.activeKcal - 5);
    expect(midRamp!.activeKcal).toBeGreaterThanOrEqual(atFlex!.activeKcal);
    expect(fullRamp!.activeKcal).toBeGreaterThan(midRamp!.activeKcal);
  });

  it('M-CORE-7: calculateDailyStrain and calculateHrEnergy filter NaN/out-of-range HR and timestamps', () => {
    const dirty = [
      { timestamp: 1765350000, bpm: 80 },
      { timestamp: 1765350060, bpm: Number.NaN },
      { timestamp: Number.NaN, bpm: 120 },
      { timestamp: 1765350120, bpm: 5 },
      { timestamp: 1765350180, bpm: 130 },
    ];
    const strain = calculateDailyStrain(dirty, {
      age: 30,
      sex: 'male',
      restingHr: 55,
      customMaxHr: 190,
    });
    expect(Number.isFinite(strain.strainPct)).toBe(true);
    expect(Number.isFinite(strain.avgBpm!)).toBe(true);
    expect(Number.isFinite(strain.rawTrimp)).toBe(true);

    const energy = calculateHrEnergy(
      dirty,
      { age: 30, sex: 'male', heightCm: 175, weightKg: 70 },
      55,
      null,
      undefined,
      3000,
    );
    expect(energy).not.toBeNull();
    expect(Number.isFinite(energy!.activeKcal)).toBe(true);
    expect(Number.isFinite(energy!.coverageMinutes)).toBe(true);
  });

  it('M-CORE-1: calculateSleepAnalysis clamps weighted efficiency to <= 100% on partial overlaps', () => {
    const start = 1765320000;
    const rows = [
      makeSleep({ startTime: start, endTime: start + 240 * 60, durationMin: 240, efficiency: 95 }),
      makeSleep({
        startTime: start + 160 * 60,
        endTime: start + 400 * 60,
        durationMin: 240,
        efficiency: 95,
      }),
    ];
    const analysis = calculateSleepAnalysis(rows, 450);
    expect(analysis.efficiency).toBeLessThanOrEqual(100);
    expect(analysis.efficiency).toBe(95);
  });

  it('M-CORE-3: calculateOvernightHrDip rejects half-night coverage and smooths 1-sample PPG dips', () => {
    const sleepStart = 1765292400;
    const sleepEnd = sleepStart + 8 * 3600;

    // Only first 4h covered (band died mid-night): must return null instead of false 'early'
    const halfNight = Array.from({ length: 48 }, (_, i) => ({
      timestamp: sleepStart + i * 300,
      bpm: 56 - Math.min(4, Math.floor(i / 10)),
    }));
    expect(calculateOvernightHrDip(halfNight, sleepStart, sleepEnd)).toBeNull();

    // 15-min periodic monitoring (1 sample per bin) with a single loose-strap 30 bpm dip at 90%
    const periodic15m = Array.from({ length: 32 }, (_, i) => {
      const pct = i / 31;
      // Genuine physiological nadir around 30% (bin 9-11 at 49 bpm), rising to 56 bpm late
      const baseBpm = Math.abs(pct - 0.3) < 0.12 ? 49 : 56;
      return { timestamp: sleepStart + i * 900 + 60, bpm: baseBpm };
    });
    periodic15m[28] = { timestamp: sleepStart + 28 * 900 + 60, bpm: 30 }; // single-sample dip
    const dip = calculateOvernightHrDip(periodic15m, sleepStart, sleepEnd);
    expect(dip).not.toBeNull();
    expect(dip!.status).toBe('early');
    expect(dip!.nadirBpm).toBe(49);
  });

  it('M-CORE-4: computePeriodComparison excludes nap-only days (< 180 min) from sleep averages', () => {
    const mkPoint = (date: string, sleepDurationMin: number): ComparisonDailyPoint => ({
      date,
      recoveryScore: 75,
      hrvMs: 60,
      restingHrBpm: 52,
      sleepDurationMin,
      spo2Avg: 97,
      steps: 7000,
      activeCalories: 450,
      strainPct: 45,
      rawTrimp: 45,
      stressAvg: 35,
    });
    const res = computePeriodComparison({
      targetDate: '2026-12-10',
      isTargetToday: true,
      dailyPoints: [
        mkPoint('2026-12-08', 450),
        mkPoint('2026-12-09', 20), // nap-only day
        mkPoint('2026-12-10', 440),
      ],
    });
    const sleepRow = res.rows.find((r) => r.key === 'sleep');
    expect(sleepRow?.w7.avg).toBe(450);
    expect(sleepRow?.w7.count).toBe(1);
  });

  it('M-CORE-2: dedupeStoredSleepRows uses a transitive comparator independent of input permutation', () => {
    const start = 1765320000;
    const A = makeSleep({
      startTime: start,
      endTime: start + 100 * 60,
      durationMin: 100,
      stages: [],
      avgHrvMs: null,
    });
    const B = makeSleep({
      startTime: start,
      endTime: start + 88 * 60,
      durationMin: 88,
      stages: [],
      avgHrvMs: 60,
    });
    const C = makeSleep({
      startTime: start,
      endTime: start + 80 * 60,
      durationMin: 80,
      stages: [{ startTime: start, endTime: start + 600, stage: 3 }],
      avgHrvMs: null,
    });
    const r1 = dedupeStoredSleepRows([A, B, C])[0];
    const r2 = dedupeStoredSleepRows([B, C, A])[0];
    const r3 = dedupeStoredSleepRows([C, A, B])[0];
    expect(r1.durationMin).toBe(r2.durationMin);
    expect(r2.durationMin).toBe(r3.durationMin);
    expect(r1.durationMin).toBe(88); // near-full (>= 85% of 100) + HRV beats A; C (80m) is < 85%
  });

  it('H-CORE-2 & M-CORE-8: sleep upsert merge preserves full-night sleep against shorter HRV fragment & guards mapSleepRow stages_json', () => {
    const full = makeSleep({ durationMin: 480, endTime: 1765320000 + 480 * 60, avgHrvMs: null });
    const hrvFrag: SleepSession = {
      startTime: full.startTime,
      endTime: full.startTime + 60 * 60,
      inBedStart: full.startTime,
      inBedEnd: full.startTime + 60 * 60,
      durationMin: 60,
      deepMin: 0,
      lightMin: 0,
      remMin: 0,
      awakeMin: 0,
      efficiency: 0,
      stages: [],
      avgHrvMs: 68,
      minHrvMs: 55,
      maxHrvMs: 82,
      hrvAnalysisTimeSec: full.startTime + 1800,
      avgHr: null,
      tzIn15Min: 32,
      tzOffsetMin: 480,
    };
    const merged = mergeSleepRowInMemory(full, hrvFrag, 'Asia/Taipei');
    expect(merged.durationMin).toBe(480);
    expect(merged.endTime).toBe(full.endTime);
    expect(merged.deepMin).toBe(100);
    expect(merged.avgHrvMs).toBe(68);

    const mapped = mapSleepRow({
      start_ts: 1000,
      end_ts: 2000,
      date: '2026-12-10',
      duration_min: 420,
      deep_min: 90,
      light_min: 230,
      rem_min: 100,
      awake_min: 10,
      efficiency: 95,
      stages_json: 'null',
      avg_hrv: null,
      min_hrv: null,
      max_hrv: null,
      hrv_ts: null,
      avg_hr: null,
    });
    expect(Array.isArray(mapped.stages)).toBe(true);
    expect(mapped.stages).toEqual([]);
  });

  it('H-CORE-3: workout dedupe and merge preserve core GPS/HR/zones telemetry', () => {
    const bandRun = makeWorkout({
      avgHr: 152,
      maxHr: 170,
      zonesSec: { warmup: 60, fatBurn: 300, aerobic: 1000, anaerobic: 440, extreme: 0 },
    });
    const phoneGps = makeWorkout({
      distanceM: 5000,
      avgPaceSecPerKm: 360,
      calories: 340,
      elevationGainM: 42,
    });
    const merged = clusterAndMergeWorkouts([
      { record: bandRun, richness: workoutRichnessScore(bandRun, false) },
      { record: phoneGps, richness: workoutRichnessScore(phoneGps, true) },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].avgHr).toBe(152);
    expect(merged[0].distanceM).toBe(5000);
    expect(merged[0].avgPaceSecPerKm).toBe(360);
    expect(merged[0].elevationGainM).toBe(42);

    const stored = mergeWorkoutRowInMemory(undefined, merged[0], 'Asia/Taipei');
    const sparseIncoming = makeWorkout({
      startTime: merged[0].startTime,
      endTime: merged[0].endTime,
      distanceM: null,
      avgHr: null,
      zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
    });
    const afterSparse = mergeWorkoutRowInMemory(stored, sparseIncoming, 'Asia/Taipei');
    expect(afterSparse.distanceM).toBe(5000);
    expect(afterSparse.avgHr).toBe(152);
    expect(afterSparse.zonesSec.aerobic).toBe(1000);
  });

  it('H-CORE-4 & H-CORE-5: InMemoryAuthChallengeStore.get() does not evict at capacity and OTP enforces strict ownerId isolation', async () => {
    const store = new InMemoryAuthChallengeStore({ maxEntries: 2, ttlMs: 60_000 });
    const dummyTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        throw new Error('should not invoke network');
      },
    };
    const mkSession = (ownerId?: string): PendingSession => ({
      jar: new SimpleCookieJar(),
      transport: dummyTransport,
      email: 'a@example.com',
      passwordHash: 'HASH',
      deviceId: 'wb_1',
      meta: { sign: '', qs: '', callback: '' },
      ownerId,
      notificationUrl: 'https://account.xiaomi.com/identity/authStart?context=ctx',
      createdAt: Date.now(),
    });

    store.set('c1', mkSession('alice'));
    store.set('c2', mkSession('bob'));
    expect(store.size).toBe(2);
    // Reading oldest at capacity must NOT evict c1
    expect(store.get('c1')?.ownerId).toBe('alice');
    expect(store.size).toBe(2);

    // Omitting ownerId on an owned challenge must be rejected
    await expect(sendEmailOtp('c1', dummyTransport, { store })).rejects.toThrow(/expired/i);
    await expect(verifyEmailOtp('c1', '123456', dummyTransport, { store })).rejects.toThrow(
      /expired/i,
    );

    // Passing ownerId on an unowned challenge must also be rejected
    store.set('c3', mkSession(undefined)); // evicts c1 cleanly on set()
    expect(store.size).toBe(2);
    await expect(
      sendEmailOtp('c3', dummyTransport, { ownerId: 'mallory', store }),
    ).rejects.toThrow(/expired/i);
  });

  it('H-CORE-6 & M-CORE-5: blocks off-domain hop-0 URLs, rejects cross-domain cookies, scopes serviceToken, and retries warmOtpSession after 502', async () => {
    const jar = new SimpleCookieJar();
    const dummyTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        throw new Error('network should not be called');
      },
    };
    await expect(
      fetchFollowingRedirects(dummyTransport, jar, 'https://evil.example/steal'),
    ).rejects.toThrow(/Blocked unexpected/i);
    await expect(
      followStsRedirects(dummyTransport, jar, 'http://169.254.169.254/latest/meta-data'),
    ).rejects.toThrow(/Blocked unexpected/i);

    // Off-domain cookie injection rejection & serviceToken scoping
    jar.ingestSetCookies(['passToken=poisoned; Domain=.xiaomi.com'], 'evil.example');
    expect(jar.find('passToken')).toBeUndefined();
    jar.ingestSetCookies(['serviceToken=acct_tok; Domain=.xiaomi.com'], 'account.xiaomi.com');
    expect(jar.findServiceToken('miothealth')).toBeUndefined();
    jar.ingestSetCookies(['serviceToken=hlth_tok; Domain=.hlth.io.mi.com'], 'sg.hlth.io.mi.com');
    expect(jar.findServiceToken('miothealth')).toBe('hlth_tok');

    // warmOtpSession must NOT lock sessionWarmed=true when /identity/list returns 502 HTML without identity_session
    let listCalls = 0;
    const flakyTransport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('/identity/authStart')) {
          return { status: 200, ok: true, headers: {}, setCookies: [], text: '<html>ok</html>' };
        }
        if (req.url.includes('/identity/list')) {
          listCalls += 1;
          if (listCalls === 1) {
            return { status: 502, ok: false, headers: {}, setCookies: [], text: '<html>502</html>' };
          }
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['identity_session=id_ok; Domain=.xiaomi.com'],
            text: '&&&START&&&{"flag":8,"options":[8]}',
          };
        }
        throw new Error(`Unexpected URL ${req.url}`);
      },
    };
    const sess: PendingSession = {
      jar: new SimpleCookieJar(),
      transport: flakyTransport,
      email: 'u@example.com',
      passwordHash: 'H',
      deviceId: 'wb_2',
      meta: { sign: '', qs: '', callback: '' },
      notificationUrl: 'https://account.xiaomi.com/identity/authStart?context=ctx2',
      createdAt: Date.now(),
    };
    await warmOtpSession(sess, flakyTransport);
    expect(sess.sessionWarmed).toBeFalsy();
    await warmOtpSession(sess, flakyTransport);
    expect(sess.sessionWarmed).toBe(true);
    expect(listCalls).toBe(2);
  });

  it('Wave 2.5 (M-CORE-3 & M-CORE-6): rejects boundary/30-min single-sample PPG spikes and refuses empty userId in Attempt 0', async () => {
    const sleepStart = 1700000000;
    const sleepEnd = sleepStart + 8 * 3600; // 32 bins of 15 min

    // 1. Boundary bin 0 single-sample PPG spike (30 bpm) vs true nadir (49 bpm) around hour 3
    const boundarySamples = Array.from({ length: 32 }, (_, bin) => {
      const ts = sleepStart + bin * 900 + 300;
      if (bin === 0) return { timestamp: ts, bpm: 30 }; // boundary noise
      if (bin >= 11 && bin <= 14) return { timestamp: ts, bpm: 49 };
      return { timestamp: ts, bpm: 56 };
    });
    const boundaryDip = calculateOvernightHrDip(boundarySamples, sleepStart, sleepEnd);
    expect(boundaryDip).not.toBeNull();
    expect(boundaryDip!.nadirBpm).toBe(49);

    // 2. 30-min periodic monitoring (even bins only: 0, 2, ..., 30 — 50% coverage) with stray 30 bpm spike at bin 2
    const periodic30Samples = Array.from({ length: 16 }, (_, k) => {
      const bin = k * 2;
      const ts = sleepStart + bin * 900 + 300;
      if (bin === 2) return { timestamp: ts, bpm: 30 }; // single 30-min PPG dropout
      if (bin >= 14 && bin <= 18) return { timestamp: ts, bpm: 48 }; // genuine mid-night nadir
      return { timestamp: ts, bpm: 56 };
    });
    const periodicDip = calculateOvernightHrDip(periodic30Samples, sleepStart, sleepEnd);
    expect(periodicDip).not.toBeNull();
    expect(periodicDip!.nadirBpm).toBe(48);

    // 3. verifyEmailOtp Attempt 0 must NOT short-circuit when only cUserId is present without numeric userId
    const store = new InMemoryAuthChallengeStore();
    let hitAttempt2OrFallback = false;
    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('/identity/auth/verifyEmail')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [],
            text: '&&&START&&&{"code":0,"location":"https://account.xiaomi.com/identity/auth/end?ticket=t1"}',
          };
        }
        if (req.url.includes('/identity/auth/end')) {
          return {
            status: 302,
            ok: false,
            headers: {
              location: 'https://sts-hlth.io.mi.com/healthapp/sts',
              'extension-pragma': JSON.stringify({ ssecurity: 'ssec_only_cuser' }),
            },
            setCookies: ['cUserId=c_only_123; Domain=.xiaomi.com; Path=/'],
            text: '',
          };
        }
        if (req.url.includes('sts-hlth.io.mi.com/healthapp/sts')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['miothealth_serviceToken=svc_tok_cuser; Domain=.hlth.io.mi.com; Path=/'],
            text: 'ok',
          };
        }
        if (req.url.includes('/pass/serviceLogin?') || req.url.includes('/pass/serviceLoginAuth2')) {
          hitAttempt2OrFallback = true;
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['userId=998877; Domain=.xiaomi.com; Path=/'],
            text: '&&&START&&&{"code":0,"userId":"998877","ssecurity":"ssec_real","nonce":12345,"location":"https://sts-hlth.io.mi.com/healthapp/sts?p_idc=Singapore"}',
          };
        }
        throw new Error(`Unexpected URL ${req.url}`);
      },
    };
    const sess: PendingSession = {
      jar: new SimpleCookieJar(),
      transport,
      email: 'u@example.com',
      passwordHash: 'H',
      deviceId: 'wb_cuser',
      meta: { sign: 'sig', qs: '?sid=miothealth', callback: 'https://sts-hlth.io.mi.com/healthapp/sts' },
      notificationUrl: 'https://account.xiaomi.com/identity/authStart?context=ctx',
      createdAt: Date.now(),
      sessionWarmed: true,
      ticketSent: true,
    };
    store.set('c_empty_uid', sess);
    const creds = await verifyEmailOtp('c_empty_uid', '123456', transport, { store });
    expect(hitAttempt2OrFallback).toBe(true);
    expect(creds.userId).toBe('998877');
  });
});
