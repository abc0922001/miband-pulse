import type { StressSample } from '../domain/types.js';
import { SleepInterval } from './energy.js';

export type StressLevel = 'relaxed' | 'normal' | 'moderate' | 'high';
export type StressBalanceStatus = 'restorative' | 'balanced' | 'strained';

export interface StressZonesPct {
  /** 1–29: Relaxed / restorative state */
  relaxed: number;
  /** 30–59: Normal / mild everyday load */
  normal: number;
  /** 60–79: Moderate mental/physiological stress */
  moderate: number;
  /** 80–100: High stress */
  high: number;
}

export interface StressZonesMin {
  relaxed: number;
  normal: number;
  moderate: number;
  high: number;
}

export interface StressAnalysisResult {
  avg: number | null;
  max: number | null;
  min: number | null;
  latest: number | null;
  level: StressLevel | null;
  sampleCount: number;
  /** Combined minutes spent in moderate + high stress (>= 60). */
  highStressMin: number;
  /** Total minutes spent in relaxed (< 30) state. */
  relaxedMin: number;
  zonesPct: StressZonesPct;
  zonesMin: StressZonesMin;
  /** 0–100 autonomic calm/balance index (higher = calmer daytime profile). */
  balanceScore: number | null;
  balanceStatus: StressBalanceStatus | null;
}

export interface StressHrvCorrelation {
  pairedDays: number;
  highStressDays: number;
  calmDays: number;
  /** Threshold separating higher-stress days from calmer days (1–100). */
  thresholdStress: number;
  /** Average next-morning overnight HRV (ms) following higher-stress days. */
  highStressNextHrvAvg: number;
  /** Average next-morning overnight HRV (ms) following calmer days. */
  calmNextHrvAvg: number;
  /** Signed percentage difference: (highStressNextHrv - calmNextHrv) / calmNextHrv * 100. */
  hrvDiffPct: number;
}

const MAX_CONTIGUOUS_GAP_MIN = 30;
const MAX_SAMPLE_CREDIT_MIN = 15;
const DEFAULT_SAMPLE_MIN = 5;

export function classifyStressLevel(score: number): StressLevel {
  if (score < 30) return 'relaxed';
  if (score < 60) return 'normal';
  if (score < 80) return 'moderate';
  return 'high';
}

function isInsideAnySleepInterval(ts: number, sortedIntervals: SleepInterval[]): boolean {
  for (const iv of sortedIntervals) {
    if (ts < iv.startTime) return false;
    if (ts >= iv.startTime && ts <= iv.endTime) return true;
  }
  return false;
}

function medianPositive(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function filterActiveStressSamples(
  samples: StressSample[],
  sleepIntervals: SleepInterval[] = [],
): StressSample[] {
  const valid = samples
    .filter(
      (s) =>
        Number.isFinite(s.timestamp) &&
        s.timestamp > 0 &&
        Number.isFinite(s.value) &&
        s.value >= 1 &&
        s.value <= 100,
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (valid.length === 0) return [];

  const sortedSleep = sleepIntervals
    .filter((iv) => iv.endTime > iv.startTime)
    .sort((a, b) => a.startTime - b.startTime);

  const awakeOnly =
    sortedSleep.length > 0
      ? valid.filter((s) => !isInsideAnySleepInterval(s.timestamp, sortedSleep))
      : valid;

  return awakeOnly.length > 0 ? awakeOnly : valid;
}

/**
 * Summarizes daytime PPG/HRV stress samples (1–100) into time-weighted zone distribution,
 * average/peak scores, and an overall stress-recovery balance score.
 * Excludes confirmed sleep intervals when awake readings exist so overnight low readings
 * never dilute genuine daytime work stress.
 */
export function calculateDailyStress(
  samples: StressSample[],
  sleepIntervals: SleepInterval[] = [],
): StressAnalysisResult {
  const active = filterActiveStressSamples(samples, sleepIntervals);

  if (active.length === 0) {
    return {
      avg: null,
      max: null,
      min: null,
      latest: null,
      level: null,
      sampleCount: 0,
      highStressMin: 0,
      relaxedMin: 0,
      zonesPct: { relaxed: 0, normal: 0, moderate: 0, high: 0 },
      zonesMin: { relaxed: 0, normal: 0, moderate: 0, high: 0 },
      balanceScore: null,
      balanceStatus: null,
    };
  }

  // Estimate typical sampling cadence (usually 5 min on Mi Band) for isolated/trailing samples.
  const contiguousGaps: number[] = [];
  for (let i = 0; i < active.length - 1; i++) {
    const gapMin = (active[i + 1].timestamp - active[i].timestamp) / 60;
    if (gapMin > 0 && gapMin <= MAX_CONTIGUOUS_GAP_MIN) {
      contiguousGaps.push(Math.min(MAX_SAMPLE_CREDIT_MIN, gapMin));
    }
  }
  const typicalStepMin = Math.max(
    1,
    Math.min(10, medianPositive(contiguousGaps) ?? DEFAULT_SAMPLE_MIN),
  );

  let weightedSum = 0;
  let totalMin = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;
  const rawZonesMin: StressZonesMin = { relaxed: 0, normal: 0, moderate: 0, high: 0 };

  for (let i = 0; i < active.length; i++) {
    const cur = active[i];
    if (cur.value < minVal) minVal = cur.value;
    if (cur.value > maxVal) maxVal = cur.value;

    let durMin = typicalStepMin;
    if (i < active.length - 1) {
      const gapMin = (active[i + 1].timestamp - cur.timestamp) / 60;
      if (gapMin > 0 && gapMin <= MAX_CONTIGUOUS_GAP_MIN) {
        durMin = Math.max(1, Math.min(MAX_SAMPLE_CREDIT_MIN, gapMin));
      }
    }

    weightedSum += cur.value * durMin;
    totalMin += durMin;
    const lvl = classifyStressLevel(cur.value);
    rawZonesMin[lvl] += durMin;
  }

  const avg = totalMin > 0 ? Math.round(weightedSum / totalMin) : Math.round(active[0].value);
  const zonesMin: StressZonesMin = {
    relaxed: Math.round(rawZonesMin.relaxed),
    normal: Math.round(rawZonesMin.normal),
    moderate: Math.round(rawZonesMin.moderate),
    high: Math.round(rawZonesMin.high),
  };

  // Largest-remainder rounding so percentages sum cleanly to 100%.
  const pctKeys: Array<keyof StressZonesPct> = ['relaxed', 'normal', 'moderate', 'high'];
  const rawPcts = pctKeys.map((k) => ({
    key: k,
    exact: totalMin > 0 ? (rawZonesMin[k] / totalMin) * 100 : 0,
  }));
  const floored = rawPcts.map((p) => ({
    key: p.key,
    val: Math.floor(p.exact),
    rem: p.exact - Math.floor(p.exact),
  }));
  let remainder = 100 - floored.reduce((acc, p) => acc + p.val, 0);
  const byRem = [...floored].sort((a, b) => b.rem - a.rem);
  for (let i = 0; i < byRem.length && remainder > 0; i++) {
    byRem[i].val += 1;
    remainder -= 1;
  }
  const zonesPct: StressZonesPct = { relaxed: 0, normal: 0, moderate: 0, high: 0 };
  for (const p of floored) zonesPct[p.key] = p.val;

  const highStressPenalty = Math.min(20, zonesPct.high * 0.5 + zonesPct.moderate * 0.2);
  const balanceScore = Math.max(
    0,
    Math.min(100, Math.round(100 - avg * 0.85 - highStressPenalty)),
  );
  const balanceStatus: StressBalanceStatus =
    balanceScore >= 67 ? 'restorative' : balanceScore >= 40 ? 'balanced' : 'strained';

  return {
    avg,
    max: Math.round(maxVal),
    min: Math.round(minVal),
    latest: Math.round(active[active.length - 1].value),
    level: classifyStressLevel(avg),
    sampleCount: active.length,
    highStressMin: zonesMin.moderate + zonesMin.high,
    relaxedMin: zonesMin.relaxed,
    zonesPct,
    zonesMin,
    balanceScore,
    balanceStatus,
  };
}

/**
 * Downsamples a day's stress timeline for crisp chart rendering while preserving
 * peaks and diurnal shape. Excludes confirmed sleep intervals when awake readings
 * exist so the plotted curve stays 100% consistent with `calculateDailyStress`.
 */
export function downsampleStress(
  samples: StressSample[],
  maxPoints = 180,
  sleepIntervals: SleepInterval[] = [],
): Array<{ ts: number; value: number }> {
  const active = filterActiveStressSamples(samples, sleepIntervals);
  if (active.length <= maxPoints) {
    return active.map((s) => ({ ts: s.timestamp, value: s.value }));
  }
  const bucketSize = Math.ceil(active.length / maxPoints);
  const out: Array<{ ts: number; value: number }> = [];
  for (let i = 0; i < active.length; i += bucketSize) {
    const slice = active.slice(i, i + bucketSize);
    const avgVal = Math.round(slice.reduce((a, s) => a + s.value, 0) / slice.length);
    out.push({ ts: slice[Math.floor(slice.length / 2)].timestamp, value: avgVal });
  }
  return out;
}

function nextIsoDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Compares next-morning overnight HRV after higher-stress days vs. calmer days.
 * Requires >= 7 consecutive (day d stress, day d+1 HRV) pairs and >= 2 days per bucket
 * with meaningful daytime stress contrast (>= 6 pts) so insights stay grounded.
 */
export function calculateStressHrvCorrelation(
  days: Array<{ date: string; stressAvg: number | null; hrvMs: number | null }>,
): StressHrvCorrelation | null {
  const hrvByDate = new Map<string, number>();
  for (const d of days) {
    if (d.hrvMs != null && Number.isFinite(d.hrvMs) && d.hrvMs >= 5 && d.hrvMs <= 300) {
      hrvByDate.set(d.date, d.hrvMs);
    }
  }

  const pairs: Array<{ stress: number; nextHrv: number }> = [];
  for (const d of days) {
    if (d.stressAvg == null || !Number.isFinite(d.stressAvg) || d.stressAvg < 1 || d.stressAvg > 100) {
      continue;
    }
    const nextHrv = hrvByDate.get(nextIsoDate(d.date));
    if (nextHrv != null) {
      pairs.push({ stress: d.stressAvg, nextHrv });
    }
  }

  if (pairs.length < 7) return null;

  // Prefer natural 45-point split (mild vs elevated daytime stress), falling back to personal median
  // when user's stress distribution sits mostly on one side.
  let threshold = 45;
  let highBucket = pairs.filter((p) => p.stress >= threshold);
  let calmBucket = pairs.filter((p) => p.stress < threshold);

  if (highBucket.length < 2 || calmBucket.length < 2) {
    const sortedStress = pairs.map((p) => p.stress).sort((a, b) => a - b);
    const mid = Math.floor(sortedStress.length / 2);
    threshold = Math.round(
      sortedStress.length % 2 === 1
        ? sortedStress[mid]
        : (sortedStress[mid - 1] + sortedStress[mid]) / 2,
    );
    highBucket = pairs.filter((p) => p.stress > threshold);
    calmBucket = pairs.filter((p) => p.stress <= threshold);
    if (highBucket.length < 2 || calmBucket.length < 2) {
      highBucket = pairs.filter((p) => p.stress >= threshold);
      calmBucket = pairs.filter((p) => p.stress < threshold);
    }
  }

  if (highBucket.length < 2 || calmBucket.length < 2) return null;

  const avgOf = (vals: number[]) => vals.reduce((a, b) => a + b, 0) / vals.length;
  const highStressMean = avgOf(highBucket.map((p) => p.stress));
  const calmStressMean = avgOf(calmBucket.map((p) => p.stress));
  if (highStressMean - calmStressMean < 6) return null;

  const highNextHrv = Math.round(avgOf(highBucket.map((p) => p.nextHrv)) * 10) / 10;
  const calmNextHrv = Math.round(avgOf(calmBucket.map((p) => p.nextHrv)) * 10) / 10;
  if (calmNextHrv <= 0) return null;

  const hrvDiffPct = Math.round(((highNextHrv - calmNextHrv) / calmNextHrv) * 100);

  return {
    pairedDays: pairs.length,
    highStressDays: highBucket.length,
    calmDays: calmBucket.length,
    thresholdStress: threshold,
    highStressNextHrvAvg: highNextHrv,
    calmNextHrvAvg: calmNextHrv,
    hrvDiffPct,
  };
}
