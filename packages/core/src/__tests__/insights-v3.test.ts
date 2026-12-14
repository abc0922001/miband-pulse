import { describe, expect, it } from 'vitest';
import {
  buildDailyOverview,
  buildDailyOverviewAsync,
  buildTrends,
  buildTrendsAsync,
  calculateDailyStress,
  calculateHealthMonitor,
  calculateSleepAnalysis,
  calculateSleepRegularity,
  calculateStressHrvCorrelation,
  calculateTargetStrain,
  DEFAULT_USER_PROFILE,
  downsampleStress,
  evaluateBreathStatus,
  parseSleepSessions,
  parseStressSamples,
  shiftIsoDate,
  type AsyncPulseDataReader,
  type PulseDataReader,
  type StoredSleepRow,
  type StressSample,
} from '../index.js';

describe('Issue #29 Item 1: Sleep Depth Analytics (SOL, WASO, Regularity, Breath)', () => {
  it('parses bed_timestamp, out_bed_timestamp, avg_breath_rate, and breath_quality without fabricating missing values', () => {
    const bedTs = 1765033200; // 23:00
    const sleepStart = bedTs + 18 * 60; // 23:18 -> 18m SOL
    const sleepEnd = sleepStart + 450 * 60;
    const outBedTs = sleepEnd + 10 * 60;

    const sessions = parseSleepSessions([
      {
        key: 'sleep',
        time: sleepEnd,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({
          bedtime: sleepStart,
          wake_up_time: sleepEnd,
          bed_timestamp: bedTs,
          out_bed_timestamp: outBedTs,
          duration: 435,
          sleep_deep_duration: 95,
          sleep_light_duration: 235,
          sleep_rem_duration: 105,
          sleep_awake_duration: 15,
          avg_breath_rate: 15.2,
          breath_quality: 91,
        }),
      },
      {
        key: 'sleep',
        time: sleepEnd + 86400,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({
          bedtime: sleepStart + 86400,
          wake_up_time: sleepEnd + 86400,
          bed_timestamp: 0, // absent/zero must stay null
          duration: 420,
          sleep_deep_duration: 85,
          sleep_light_duration: 245,
          sleep_rem_duration: 90,
          sleep_awake_duration: 10,
          avg_breath_rate: 0, // sentinel must be rejected
          breath_quality: 255, // out-of-range must be rejected
        }),
      },
    ]);

    expect(sessions).toHaveLength(2);
    expect(sessions[0].inBedStartTs).toBe(bedTs);
    expect(sessions[0].inBedEndTs).toBe(outBedTs);
    expect(sessions[0].breathRate).toBe(15.2);
    expect(sessions[0].breathQuality).toBe(91);

    expect(sessions[1].inBedStartTs).toBeNull();
    expect(sessions[1].inBedEndTs).toBeNull();
    expect(sessions[1].breathRate).toBeNull();
    expect(sessions[1].breathQuality).toBeNull();
  });

  it('prevents spanning summary sleep rows from corrupting split-night segment 2 inBedStartTs', () => {
    const seg1Bed = 1765033200;
    const seg1Start = seg1Bed + 15 * 60;
    const seg1End = seg1Start + 210 * 60;
    const seg2Start = seg1End + 35 * 60; // >600s later
    const seg2End = seg2Start + 200 * 60;

    const sessions = parseSleepSessions([
      // Spanning summary (contains bed_timestamp from start of night)
      {
        key: 'sleep',
        time: seg2End,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({
          bedtime: seg1Start,
          wake_up_time: seg2End,
          bed_timestamp: seg1Bed,
          duration: 410,
          sleep_deep_duration: 90,
          sleep_light_duration: 230,
          sleep_rem_duration: 90,
          sleep_awake_duration: 35,
          avg_breath_rate: 14.8,
        }),
      },
      // Separate watch_night_sleep segments
      {
        key: 'watch_night_sleep',
        time: seg1End,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({
          bedtime: seg1Start,
          wake_up_time: seg1End,
          duration: 210,
          sleep_deep_duration: 55,
          sleep_light_duration: 115,
          sleep_rem_duration: 40,
          items: [{ start_time: seg1Start, end_time: seg1End, state: 2 }],
        }),
      },
      {
        key: 'watch_night_sleep',
        time: seg2End,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({
          bedtime: seg2Start,
          wake_up_time: seg2End,
          duration: 200,
          sleep_deep_duration: 35,
          sleep_light_duration: 115,
          sleep_rem_duration: 50,
          items: [{ start_time: seg2Start, end_time: seg2End, state: 2 }],
        }),
      },
    ]);

    expect(sessions).toHaveLength(2);
    expect(sessions[0].inBedStartTs).toBe(seg1Bed);
    expect(sessions[1].inBedStartTs).toBeNull();
    expect(sessions[0].breathRate).toBe(14.8);
  });

  it('computes SOL, WASO awakenings (excluding leading/trailing awake), and weighted breath stats', () => {
    const start = 1765034100;
    const row: StoredSleepRow = {
      startTime: start,
      endTime: start + 460 * 60,
      date: '2026-12-07',
      inBedStartTs: start - 16 * 60, // 16m SOL
      inBedEndTs: start + 465 * 60,
      durationMin: 440,
      deepMin: 95,
      lightMin: 240,
      remMin: 105,
      awakeMin: 20,
      efficiency: 95,
      avgHrvMs: 65,
      minHrvMs: 50,
      maxHrvMs: 82,
      hrvAnalysisTimeSec: 20000,
      avgHr: 52,
      breathRate: 15.4,
      breathQuality: 92,
      stages: [
        // Leading awake before falling asleep (NOT WASO)
        { startTime: start, endTime: start + 5 * 60, stage: 5 },
        { startTime: start + 5 * 60, endTime: start + 120 * 60, stage: 2 },
        // Mid-sleep awakening #1 (two contiguous awake stages -> 1 bout)
        { startTime: start + 120 * 60, endTime: start + 124 * 60, stage: 5 },
        { startTime: start + 124 * 60, endTime: start + 128 * 60, stage: 5 },
        { startTime: start + 128 * 60, endTime: start + 300 * 60, stage: 3 },
        // Mid-sleep awakening #2
        { startTime: start + 300 * 60, endTime: start + 307 * 60, stage: 5 },
        { startTime: start + 307 * 60, endTime: start + 455 * 60, stage: 4 },
        // Trailing awake at wake-up (NOT WASO)
        { startTime: start + 455 * 60, endTime: start + 460 * 60, stage: 5 },
      ],
    };

    const res = calculateSleepAnalysis([row], 450, 0);
    expect(res.sleepLatencyMin).toBe(16);
    expect(res.awakeningsCount).toBe(2);
    expect(res.breathRate).toBe(15.4);
    expect(res.breathQuality).toBe(92);
  });

  it('computes circular Sleep Regularity cleanly across midnight and detects Social Jetlag', () => {
    const tz = 'Asia/Taipei';
    const rows: StoredSleepRow[] = [];
    // 10 nights from Mon 2026-11-30 to Wed 2026-12-09 (Asia/Taipei = UTC+8)
    // Weekdays: bed alternates 23:45 / 00:15 (wraps midnight!), wake 07:00
    // Weekend (Sat 2026-12-05, Sun 2026-12-06): bed 01:00, wake 08:30 -> +75m midpoint shift
    for (let i = 0; i < 10; i++) {
      const date = shiftIsoDate('2026-11-30', i);
      const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
      const isWeekend = dow === 0 || dow === 6;
      // Local midnight in UTC+8 = UTC date 00:00 minus 8 hours
      const localMidnightSec = Math.floor(Date.parse(`${date}T00:00:00+08:00`) / 1000);
      const bedOffsetMin = isWeekend ? 60 : i % 2 === 0 ? -15 : 15; // 23:45 vs 00:15 on weekdays
      const wakeOffsetMin = isWeekend ? 8 * 60 + 30 : 7 * 60;
      const startTime = localMidnightSec + bedOffsetMin * 60;
      const endTime = localMidnightSec + wakeOffsetMin * 60;
      rows.push({
        startTime,
        endTime,
        date,
        durationMin: Math.round((endTime - startTime) / 60),
        deepMin: 90,
        lightMin: 240,
        remMin: 100,
        awakeMin: 10,
        efficiency: 96,
        avgHrvMs: 64,
        minHrvMs: 50,
        maxHrvMs: 80,
        hrvAnalysisTimeSec: 20000,
        avgHr: 52,
        stages: [],
      });
    }

    const reg = calculateSleepRegularity(rows, tz);
    expect(reg).not.toBeNull();
    expect(reg!.sampleDays).toBe(10);
    // Bedtime SD across midnight should be small (~30-40m), NEVER ~700m!
    expect(reg!.bedtimeStdMin).toBeLessThan(60);
    expect(reg!.wakeTimeStdMin).toBeLessThan(60);
    // Weekend midpoint (04:45) vs Weekday midpoint (~03:30) ≈ 75m Social Jetlag
    expect(reg!.socialJetlagMin).not.toBeNull();
    expect(reg!.socialJetlagMin!).toBeGreaterThanOrEqual(60);
    expect(reg!.socialJetlagMin!).toBeLessThanOrEqual(90);

    // Fewer than 4 nights -> null
    expect(calculateSleepRegularity(rows.slice(0, 3), tz)).toBeNull();
  });

  it('evaluates overnight breath status against absolute thresholds and personal baseline', () => {
    const base = [14.6, 14.9, 15.1, 14.8, 15.0, 14.7, 15.2, 14.9, 15.0, 14.8];
    expect(evaluateBreathStatus(15.1, 90, base).breathStatus).toBe('normal');
    expect(evaluateBreathStatus(18.0, 88, base).breathStatus).toBe('elevated'); // +3.1 br/min, z > 2
    expect(evaluateBreathStatus(9.2, 85, base).breathStatus).toBe('low');
    expect(evaluateBreathStatus(15.0, 58, base).breathStatus).toBe('watch');
  });
});

describe('Issue #29 Item 2: Health Monitor / Illness Radar & Strain Cap', () => {
  const baselineRhr = [51, 52, 50, 53, 51, 52, 51, 52, 50, 52, 51, 53, 51, 52];
  const baselineHrv = [64, 66, 62, 68, 65, 63, 67, 65, 64, 66, 63, 65, 67, 64];

  it('avoids false alarms during the <7 day calibration window', () => {
    const res = calculateHealthMonitor({
      restingHrBpm: 62,
      hrvMs: 40,
      baselineRhrValues: [52, 51, 53, 52],
      baselineHrvValues: [65, 64, 66, 63],
    });
    expect(res.status).toBe('calibrating');
    expect(res.recommendRest).toBe(false);
  });

  it('triggers alert and recommendRest when RHR >= +2 SD and ln(HRV) <= -1.5 SD, capping target strain', () => {
    const hm = calculateHealthMonitor({
      restingHrBpm: 60, // ~+8.5 bpm, z > 3
      hrvMs: 45, // ln drop z < -2
      overnightSpo2Median: 97,
      baselineRhrValues: baselineRhr,
      baselineHrvValues: baselineHrv,
    });
    expect(hm.status).toBe('alert');
    expect(hm.recommendRest).toBe(true);
    expect(hm.reasonCodes).toContain('rhr_hrv_strain');

    // Verify Target Strain automatically caps to 0–25% with health_alert_rest advice
    const target = calculateTargetStrain({
      recoveryScore: 55,
      recoveryZone: 'yellow',
      currentStrainPct: 12,
      trainingLoad: {
        acuteTrimp7d: 50,
        chronicTrimp28d: 50,
        acwr: 1.0,
        status: 'maintaining',
        activeSpanDays: 20,
        wornDays: 20,
        calibrating: false,
        weeklyTrimpTotal: 350,
        weeklyAerobicMin: 160,
        weeklyAerobicGoalMin: 150,
      },
      healthAlert: hm.recommendRest,
    });
    expect(target.minPct).toBe(0);
    expect(target.maxPct).toBe(25);
    expect(target.loadAdjustment).toBe('capped');
    expect(target.adviceCode).toBe('health_alert_rest');
  });

  it('triggers alert on low overnight SpO2 median (< 94%) even if RHR/HRV are normal', () => {
    const hm = calculateHealthMonitor({
      restingHrBpm: 52,
      hrvMs: 64,
      overnightSpo2Median: 93.2,
      baselineRhrValues: baselineRhr,
      baselineHrvValues: baselineHrv,
    });
    expect(hm.status).toBe('alert');
    expect(hm.recommendRest).toBe(true);
    expect(hm.reasonCodes).toContain('low_spo2');
  });

  it('surfaces watch (without forcing rest) on single elevated signal', () => {
    const hm = calculateHealthMonitor({
      restingHrBpm: 58, // alert alone
      hrvMs: 65, // normal
      overnightSpo2Median: 98,
      baselineRhrValues: baselineRhr,
      baselineHrvValues: baselineHrv,
    });
    expect(hm.status).toBe('watch');
    expect(hm.recommendRest).toBe(false);
    expect(hm.reasonCodes).toContain('rhr_spike');
  });
});

describe('Issue #29 Item 3: Daytime Stress & Stress -> Next-Day HRV Correlation', () => {
  it('parses stress and single_stress streams, drops invalid values, and prefers wearable over phone', () => {
    const ts = 1765072800;
    const parsed = parseStressSamples([
      {
        key: 'stress',
        time: ts,
        sid: 'mihlth.xiaomi.fitness.phone',
        value: JSON.stringify({ stress: 42, time: ts }),
      },
      {
        key: 'stress',
        time: ts,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({ stress: 64, time: ts }),
      },
      {
        key: 'single_stress',
        time: ts + 300,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({ value: 28, time: ts + 300 }),
      },
      {
        key: 'stress',
        time: ts + 600,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({ stress: 0, time: ts + 600 }),
      },
      {
        key: 'stress',
        time: ts + 900,
        sid: 'xiaomi.watch.miband10',
        value: JSON.stringify({ stress: 255, time: ts + 900 }),
      },
    ]);

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ timestamp: ts, value: 64 });
    expect(parsed[1]).toMatchObject({ timestamp: ts + 300, value: 28 });
  });

  it('excludes confirmed sleep intervals and computes time-weighted zones summing to 100%', () => {
    const sleepStart = 1765033200; // 23:00
    const sleepEnd = sleepStart + 8 * 3600; // 07:00
    const awakeStart = sleepEnd + 3600; // 08:00

    const samples: StressSample[] = [
      // Sleeping low readings (must be excluded when awake readings exist)
      { timestamp: sleepStart + 3600, value: 12 },
      { timestamp: sleepStart + 7200, value: 14 },
      // Awake readings every 5 min: 2 relaxed, 2 normal, 2 moderate, 2 high
      { timestamp: awakeStart + 0 * 300, value: 20 },
      { timestamp: awakeStart + 1 * 300, value: 25 },
      { timestamp: awakeStart + 2 * 300, value: 40 },
      { timestamp: awakeStart + 3 * 300, value: 50 },
      { timestamp: awakeStart + 4 * 300, value: 68 },
      { timestamp: awakeStart + 5 * 300, value: 75 },
      { timestamp: awakeStart + 6 * 300, value: 84 },
      { timestamp: awakeStart + 7 * 300, value: 90 },
    ];

    const res = calculateDailyStress(samples, [{ startTime: sleepStart, endTime: sleepEnd }]);
    expect(res.sampleCount).toBe(8);
    expect(res.min).toBe(20);
    expect(res.max).toBe(90);
    expect(res.avg).toBe(Math.round((20 + 25 + 40 + 50 + 68 + 75 + 84 + 90) / 8));
    expect(
      res.zonesPct.relaxed + res.zonesPct.normal + res.zonesPct.moderate + res.zonesPct.high,
    ).toBe(100);
    expect(res.zonesPct).toEqual({ relaxed: 25, normal: 25, moderate: 25, high: 25 });
    expect(res.highStressMin).toBe(res.zonesMin.moderate + res.zonesMin.high);
    expect(res.balanceScore).toBeGreaterThanOrEqual(0);
    expect(res.balanceScore).toBeLessThanOrEqual(100);
  });

  it('computes daytime stress -> next-day HRV correlation accurately', () => {
    const days = [
      { date: '2026-12-01', stressAvg: 58, hrvMs: 66 },
      { date: '2026-12-02', stressAvg: 28, hrvMs: 52 }, // after high stress (12-01)
      { date: '2026-12-03', stressAvg: 62, hrvMs: 68 }, // after calm (12-02)
      { date: '2026-12-04', stressAvg: 30, hrvMs: 50 }, // after high stress (12-03)
      { date: '2026-12-05', stressAvg: 55, hrvMs: 70 }, // after calm (12-04)
      { date: '2026-12-06', stressAvg: 26, hrvMs: 54 }, // after high stress (12-05)
      { date: '2026-12-07', stressAvg: 60, hrvMs: 69 }, // after calm (12-06)
      { date: '2026-12-08', stressAvg: 32, hrvMs: 51 }, // after high stress (12-07)
      { date: '2026-12-09', stressAvg: 30, hrvMs: 67 }, // after calm (12-08)
    ];

    const corr = calculateStressHrvCorrelation(days);
    expect(corr).not.toBeNull();
    expect(corr!.pairedDays).toBe(8);
    expect(corr!.highStressNextHrvAvg).toBeCloseTo(51.8, 1);
    expect(corr!.calmNextHrvAvg).toBeCloseTo(68.5, 1);
    expect(corr!.hrvDiffPct).toBeLessThan(-20);
  });
});

describe('Dashboard Sync vs Async Parity with Sleep Depth, Health Monitor & Stress', () => {
  it('produces identical DailyOverview and TrendsResponse across sync and async builders', async () => {
    const tz = 'Asia/Taipei';
    const targetDate = '2026-12-14';
    const sleepRows: StoredSleepRow[] = [];
    const rhrMap = new Map<string, number>();
    const stressByDate = new Map<string, StressSample[]>();

    for (let i = 14; i >= 0; i--) {
      const date = shiftIsoDate(targetDate, -i);
      const localMidnight = Math.floor(Date.parse(`${date}T00:00:00+08:00`) / 1000);
      const isAlertDay = i === 0;
      const isHighStress = i % 2 === 1;
      const startTime = localMidnight - 30 * 60;
      const endTime = localMidnight + 7 * 3600;
      sleepRows.push({
        startTime,
        endTime,
        date,
        inBedStartTs: startTime - 14 * 60,
        inBedEndTs: endTime + 5 * 60,
        durationMin: 430,
        deepMin: 90,
        lightMin: 240,
        remMin: 100,
        awakeMin: 15,
        efficiency: 95,
        avgHrvMs: isAlertDay ? 44 : i % 2 === 0 ? 56 : 68,
        minHrvMs: 40,
        maxHrvMs: 82,
        hrvAnalysisTimeSec: 20000,
        avgHr: isAlertDay ? 60 : 52,
        breathRate: isAlertDay ? 18.5 : 14.8,
        breathQuality: isAlertDay ? 72 : 91,
        stages: [
          { startTime, endTime: startTime + 150 * 60, stage: 2 },
          { startTime: startTime + 150 * 60, endTime: startTime + 160 * 60, stage: 5 },
          { startTime: startTime + 160 * 60, endTime, stage: 3 },
        ],
      });
      rhrMap.set(date, isAlertDay ? 60 : 52);

      const dayStress: StressSample[] = [];
      for (let h = 9; h <= 18; h++) {
        dayStress.push({ timestamp: localMidnight + h * 3600, value: isHighStress ? 62 : 28 });
      }
      stressByDate.set(date, dayStress);
    }

    const syncReader: PulseDataReader = {
      getHeartRateByDateRange: () => new Map(),
      getRestingHrRange: (s, e) => {
        const out = new Map<string, number>();
        for (const [k, v] of rhrMap) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSleepSessionsByDateRange: (s, e) =>
        sleepRows.filter((r) => r.date >= s && r.date <= e),
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map([[targetDate, 7200]]),
      getCaloriesByDateRange: () => new Map([[targetDate, 320]]),
      getStressByDateRange: (s, e) => {
        const out = new Map<string, StressSample[]>();
        for (const [k, v] of stressByDate) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getWorkoutsByDateRange: () => [],
      getUserProfile: () => DEFAULT_USER_PROFILE,
    };

    const asyncReader: AsyncPulseDataReader = {
      getHeartRateByDateRange: async (s, e) => syncReader.getHeartRateByDateRange(s, e),
      getRestingHrRange: async (s, e) => syncReader.getRestingHrRange(s, e),
      getSleepSessionsByDateRange: async (s, e) => syncReader.getSleepSessionsByDateRange(s, e),
      getSpO2ByDateRange: async (s, e) => syncReader.getSpO2ByDateRange(s, e),
      getSpO2SamplesByTimestampRange: async (s, e) =>
        syncReader.getSpO2SamplesByTimestampRange(s, e),
      getStepsByDateRange: async (s, e) => syncReader.getStepsByDateRange(s, e),
      getCaloriesByDateRange: async (s, e) => syncReader.getCaloriesByDateRange(s, e),
      getStressByDateRange: async (s, e) => syncReader.getStressByDateRange!(s, e),
      getWorkoutsByDateRange: async (s, e) => syncReader.getWorkoutsByDateRange(s, e),
      getUserProfile: async () => syncReader.getUserProfile(),
    };

    const syncOverview = buildDailyOverview(syncReader, targetDate, tz, 'default');
    const asyncOverview = await buildDailyOverviewAsync(asyncReader, targetDate, tz, 'default');
    expect(asyncOverview).toEqual(syncOverview);

    expect(syncOverview.sleep.sleepLatencyMin).toBe(14);
    expect(syncOverview.sleep.awakeningsCount).toBe(1);
    expect(syncOverview.sleep.breathRate).toBe(18.5);
    expect(syncOverview.sleep.breathStatus).toBe('elevated');
    expect(syncOverview.sleep.regularity?.sampleDays).toBe(14);
    expect(syncOverview.healthMonitor.status).toBe('alert');
    expect(syncOverview.healthMonitor.recommendRest).toBe(true);
    expect(syncOverview.targetStrain.adviceCode).toBe('health_alert_rest');
    expect(syncOverview.targetStrain.maxPct).toBe(25);
    expect(syncOverview.stress.sampleCount).toBe(10);
    expect(syncOverview.stressSeries).toHaveLength(10);

    const syncTrends = buildTrends(syncReader, 14, targetDate, 'default', tz);
    const asyncTrends = await buildTrendsAsync(asyncReader, 14, targetDate, 'default', tz);
    expect(asyncTrends).toEqual(syncTrends);
    expect(syncTrends.avgStress).not.toBeNull();
    expect(syncTrends.stressHrvCorrelation).not.toBeNull();
    expect(syncTrends.stressHrvCorrelation!.hrvDiffPct).toBeLessThan(0);
  });

  it('filters sleep-interval samples out of downsampleStress to match calculateDailyStress', () => {
    const dayStart = 1_770_000_000;
    const sleepIntervals = [{ startTime: dayStart, endTime: dayStart + 7 * 3600 }];
    const samples: StressSample[] = [
      { timestamp: dayStart + 2 * 3600, value: 18 },
      { timestamp: dayStart + 5 * 3600, value: 20 },
      { timestamp: dayStart + 9 * 3600, value: 52 },
      { timestamp: dayStart + 12 * 3600, value: 64 },
    ];
    const series = downsampleStress(samples, 180, sleepIntervals);
    expect(series).toEqual([
      { ts: dayStart + 9 * 3600, value: 52 },
      { ts: dayStart + 12 * 3600, value: 64 },
    ]);
  });

  it('wires 60-day personal SpO2 baseline into Health Monitor to catch personal drops', async () => {
    const tz = 'Asia/Taipei';
    const targetDate = '2026-06-20';
    const sleepRows: StoredSleepRow[] = [];
    const spo2ByDate = new Map<string, number[]>();
    const rhrMap = new Map<string, number>();

    for (let offset = 14; offset >= 0; offset--) {
      const dt = new Date(Date.UTC(2026, 5, 20 - offset));
      const date = dt.toISOString().slice(0, 10);
      const localMidnight = Math.floor(Date.UTC(2026, 5, 20 - offset, 0, 0, 0) / 1000) - 8 * 3600;
      sleepRows.push({
        date,
        startTime: localMidnight - 3600,
        endTime: localMidnight + 7 * 3600,
        durationMin: 460,
        deepMin: 95,
        lightMin: 265,
        remMin: 100,
        awakeMin: 12,
        efficiency: 96,
        stages: [],
        avgHrvMs: 64,
        minHrvMs: 50,
        maxHrvMs: 78,
        hrvAnalysisTimeSec: localMidnight + 7 * 3600,
        avgHr: 52,
      });
      rhrMap.set(date, 52);
      // 14-day personal baseline at 98–99%; target night drops to 95% (-3.5% pts, < 95.5%)
      spo2ByDate.set(date, offset === 0 ? [95, 95, 95, 95] : [98, 99, 98, 99]);
    }

    const syncReader: PulseDataReader = {
      getHeartRateByDateRange: () => new Map(),
      getRestingHrRange: () => rhrMap,
      getSleepSessionsByDateRange: (s, e) => sleepRows.filter((r) => r.date >= s && r.date <= e),
      getSpO2ByDateRange: (s, e) => {
        const out = new Map<string, number[]>();
        for (const [k, v] of spo2ByDate) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSpO2SamplesByTimestampRange: () => [95, 95, 95, 95],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: () => [],
      getUserProfile: () => DEFAULT_USER_PROFILE,
    };

    const overview = buildDailyOverview(syncReader, targetDate, tz, 'default');
    const spo2Signal = overview.healthMonitor.signals.find((s) => s.key === 'spo2');
    expect(spo2Signal?.baselineMean).toBeGreaterThanOrEqual(98);
    expect(spo2Signal?.severity).toBe('alert');
    expect(overview.healthMonitor.status).toBe('alert');
    expect(overview.healthMonitor.reasonCodes).toContain('low_spo2');
  });
});
