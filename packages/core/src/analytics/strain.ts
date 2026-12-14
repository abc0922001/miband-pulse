import type { HeartRateSample } from '../domain/types.js';

export interface HrZonesMinutes {
  zone1: number; // 50-60% HRR (Karvonen Warm-up / Easy)
  zone2: number; // 60-70% HRR (Karvonen Aerobic / Fat burn)
  zone3: number; // 70-80% HRR (Karvonen Tempo)
  zone4: number; // 80-90% HRR (Karvonen Threshold)
  zone5: number; // 90%+ HRR (Karvonen Anaerobic / VO2max)
}

export interface StrainResult {
  /** Percentage scale (0–100) */
  strainPct: number;
  /** Logarithmic strain index (0–21) */
  strainIndex: number;
  /** Raw Banister TRIMP score */
  rawTrimp: number;
  maxHrUsed: number;
  restingHrUsed: number;
  peakBpm: number | null;
  avgBpm: number | null;
  sampleCount: number;
  zones: HrZonesMinutes;
}

export interface StrainOptions {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr?: number | null;
  restingHr?: number | null;
}

/**
 * Tanaka formula (2001): HRmax = 208 - 0.7 * age
 */
export function estimateMaxHr(age: number, customMaxHr?: number | null): number {
  if (
    customMaxHr != null &&
    Number.isFinite(customMaxHr) &&
    customMaxHr >= 120 &&
    customMaxHr <= 230
  ) {
    return Math.round(customMaxHr);
  }
  const safeAge = Number.isFinite(age) ? age : 30;
  return Math.round(208 - 0.7 * Math.min(100, Math.max(12, safeAge)));
}

/**
 * Computes daily cardiovascular strain using Banister's exponential TRIMP model:
 *   %HRR = clamp((HR - RHR) / (HRmax - RHR), 0, 1.05)
 *   dTRIMP = dt_min * %HRR * 0.64 * exp(k * %HRR)
 *
 * Only integrates samples above the resting activity threshold (%HRR > 0.25)
 * and ignores gaps > 15 minutes to avoid inflating strain when band is off-wrist.
 */
export function calculateDailyStrain(
  samples: HeartRateSample[],
  options: StrainOptions,
): StrainResult {
  const maxHr = estimateMaxHr(options.age, options.customMaxHr);
  const maxValidRhr = Math.min(130, maxHr - 20);
  const restingHr =
    options.restingHr != null &&
    Number.isFinite(options.restingHr) &&
    options.restingHr >= 30 &&
    options.restingHr <= maxValidRhr
      ? options.restingHr
      : 60;
  const hrrSpan = Math.max(40, maxHr - restingHr);

  // Banister (1991) sex-specific TRIMP coefficients:
  // male: 0.64 * exp(1.92 * %HRR), female: 0.86 * exp(1.67 * %HRR), neutral midpoint: 0.75 * exp(1.80 * %HRR)
  const a = options.sex === 'male' ? 0.64 : options.sex === 'female' ? 0.86 : 0.75;
  const k = options.sex === 'male' ? 1.92 : options.sex === 'female' ? 1.67 : 1.8;

  const zones: HrZonesMinutes = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };

  if (samples.length === 0) {
    return {
      strainPct: 0,
      strainIndex: 0,
      rawTrimp: 0,
      maxHrUsed: maxHr,
      restingHrUsed: restingHr,
      peakBpm: null,
      avgBpm: null,
      sampleCount: 0,
      zones,
    };
  }

  // Fast-path pre-sorted, valid, strictly increasing DB rows without allocating a Map or sorting.
  let isCleanAndStrictlyIncreasing = true;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (
      !Number.isFinite(s.timestamp) ||
      s.timestamp < 0 ||
      !Number.isFinite(s.bpm) ||
      s.bpm < 25 ||
      s.bpm > 240
    ) {
      isCleanAndStrictlyIncreasing = false;
      break;
    }
    if (i > 0 && s.timestamp <= samples[i - 1].timestamp) {
      isCleanAndStrictlyIncreasing = false;
      break;
    }
  }
  let sorted: HeartRateSample[];
  if (isCleanAndStrictlyIncreasing) {
    sorted = samples;
  } else {
    // Deduplicate identical timestamps (keeping highest BPM per second) before integrating.
    const dedupedByTs = new Map<number, HeartRateSample>();
    for (const s of samples) {
      if (
        !Number.isFinite(s.timestamp) ||
        s.timestamp < 0 ||
        !Number.isFinite(s.bpm) ||
        s.bpm < 25 ||
        s.bpm > 240
      ) {
        continue;
      }
      const prev = dedupedByTs.get(s.timestamp);
      if (!prev || s.bpm > prev.bpm) {
        dedupedByTs.set(s.timestamp, s);
      }
    }
    sorted = [...dedupedByTs.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  if (sorted.length === 0) {
    return {
      strainPct: 0,
      strainIndex: 0,
      rawTrimp: 0,
      maxHrUsed: maxHr,
      restingHrUsed: restingHr,
      peakBpm: null,
      avgBpm: null,
      sampleCount: 0,
      zones,
    };
  }

  let totalTrimp = 0;
  let peakBpm = 0;
  let weightedBpmSum = 0;
  let totalWeightMin = 0;

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    if (s.bpm > peakBpm) peakBpm = s.bpm;

    const inferBoundaryMin = (): number => {
      const next = sorted[i + 1];
      if (next) {
        const nextGap = next.timestamp - s.timestamp;
        if (nextGap > 0 && nextGap < 60) return nextGap / 60;
      }
      return 1;
    };

    let dtMin = i === 0 ? inferBoundaryMin() : 1;
    let effectiveBpm = s.bpm;
    if (i > 0) {
      const gapSec = s.timestamp - sorted[i - 1].timestamp;
      if (gapSec <= 0) continue;
      if (gapSec > 900) {
        // Off-wrist gap (> 15 min): credit only a single slice (inferred for 1s bursts, else 1 min)
        dtMin = inferBoundaryMin();
      } else {
        dtMin = Math.min(10, gapSec / 60);
        // For multi-minute periodic gaps, use midpoint HR so isolated spikes don't inflate the whole interval
        if (gapSec > 60) {
          effectiveBpm = (sorted[i - 1].bpm + s.bpm) / 2;
        }
      }
    }

    weightedBpmSum += effectiveBpm * dtMin;
    totalWeightMin += dtMin;

    const hrr = Math.max(0, Math.min(1.05, (effectiveBpm - restingHr) / hrrSpan));
    // Karvonen %HRR five-zone model (Swain & Leutholtz 1997; ACSM): anchors intensity to
    // personal Heart Rate Reserve rather than raw %HRmax so low-RHR users aren't over-credited.
    if (hrr >= 0.9) zones.zone5 += dtMin;
    else if (hrr >= 0.8) zones.zone4 += dtMin;
    else if (hrr >= 0.7) zones.zone3 += dtMin;
    else if (hrr >= 0.6) zones.zone2 += dtMin;
    else if (hrr >= 0.5) zones.zone1 += dtMin;

    if (hrr > 0.25) {
      // Smooth quadratic ramp from light daily movement (0.25 HRR, weight 0.12)
      // up to full Banister aerobic load (0.50 HRR, weight 1.0) to avoid step discontinuities.
      const rampT = Math.min(1, (hrr - 0.25) / 0.25);
      const weight = 0.12 + 0.88 * rampT * rampT;
      totalTrimp += dtMin * weight * hrr * a * Math.exp(k * hrr);
    }
  }

  // Logarithmic compression calibrated to physiological daily TRIMP ranges:
  // Quiet office day (~5-10 TRIMP) -> 10-18% (2-4), 45-60m run (~60-120 TRIMP) -> 56-75% (12-16)
  const strainPctRaw =
    totalTrimp <= 0
      ? 0
      : Math.min(100, (Math.log(1 + totalTrimp / 14) / Math.log(1 + 240 / 14)) * 100);
  const strainPct = Math.round(strainPctRaw);
  const strainIndex = Math.round((strainPctRaw / 100) * 21 * 10) / 10;

  return {
    strainPct,
    strainIndex,
    rawTrimp: Math.round(totalTrimp * 10) / 10,
    maxHrUsed: maxHr,
    restingHrUsed: restingHr,
    peakBpm,
    avgBpm: totalWeightMin > 0 ? Math.round(weightedBpmSum / totalWeightMin) : null,
    sampleCount: sorted.length,
    zones: {
      zone1: Math.round(zones.zone1),
      zone2: Math.round(zones.zone2),
      zone3: Math.round(zones.zone3),
      zone4: Math.round(zones.zone4),
      zone5: Math.round(zones.zone5),
    },
  };
}
