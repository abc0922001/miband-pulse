import { HeartRateSample } from '../miclient/types.js';
import { estimateMaxHr } from './strain.js';

export interface EnergyProfile {
  age: number;
  sex: 'male' | 'female' | 'other';
  heightCm: number | null;
  weightKg: number | null;
  customMaxHr?: number | null;
}

export interface HrEnergyResult {
  /** Active energy above resting metabolism, estimated from heart rate (kcal) */
  activeKcal: number;
  /** Minutes spent above the Flex-HR threshold */
  activeMinutes: number;
  /** Minutes of heart-rate coverage used in the estimate */
  coverageMinutes: number;
  flexHr: number;
}

/**
 * Mifflin–St Jeor (1990) resting metabolic rate, kcal/day.
 * Returns null when height or weight is missing.
 */
export function calculateBmrKcal(profile: EnergyProfile): number | null {
  if (
    profile.heightCm == null ||
    profile.weightKg == null ||
    !Number.isFinite(profile.heightCm) ||
    !Number.isFinite(profile.weightKg) ||
    profile.heightCm <= 0 ||
    profile.weightKg <= 0
  ) {
    return null;
  }
  const safeAge = Number.isFinite(profile.age) ? Math.min(100, Math.max(12, profile.age)) : 30;
  const base = 10 * profile.weightKg + 6.25 * profile.heightCm - 5 * safeAge;
  if (profile.sex === 'male') return Math.round(base + 5);
  if (profile.sex === 'female') return Math.round(base - 161);
  return Math.round(base - 78);
}

/**
 * Keytel et al. (2005), J Sports Sci 23(3):289–297 — energy expenditure from HR,
 * weight and age (and optional calibrated VO2max), in kcal/min.
 * When calibrated VO2max is provided, uses Keytel's VO2max-inclusive equation (higher R²
 * and positive weight coefficient for both sexes).
 */
export function keytelKcalPerMin(
  hr: number,
  weightKg: number,
  age: number,
  sex: EnergyProfile['sex'],
  vo2Max?: number | null,
): number {
  if (vo2Max != null && Number.isFinite(vo2Max) && vo2Max >= 20 && vo2Max <= 85) {
    const male = -95.7735 + 0.634 * hr + 0.404 * vo2Max + 0.394 * weightKg + 0.271 * age;
    const female = -59.3954 + 0.45 * hr + 0.38 * vo2Max + 0.103 * weightKg + 0.274 * age;
    const kj = sex === 'male' ? male : sex === 'female' ? female : (male + female) / 2;
    return kj / 4.184;
  }
  const male = -55.0969 + 0.6309 * hr + 0.1988 * weightKg + 0.2017 * age;
  let female = -20.4022 + 0.4472 * hr - 0.1263 * weightKg + 0.074 * age;
  // Keytel (2005) Equation 1 for women has a negative weight coefficient (-0.1263) calibrated on
  // a ~50–75 kg cohort; above 75 kg, floor against Equation 2 using age-matched FRIEND female
  // median VO2 max (positive +0.103 * weightKg term) so heavier users never get inverted/zero kcal.
  if (weightKg > 75) {
    const refFemaleVo2 = Math.max(20, Math.min(42, 41 - 0.27 * Math.max(0, age - 20)));
    const femaleEq2 = -59.3954 + 0.45 * hr + 0.38 * refFemaleVo2 + 0.103 * weightKg + 0.274 * age;
    female = Math.max(female, femaleEq2);
  }
  const kj = sex === 'male' ? male : sex === 'female' ? female : (male + female) / 2;
  return kj / 4.184;
}

const OFF_WRIST_GAP_SEC = 15 * 60;
const MAX_PERIODIC_INTERVAL_SEC = 10 * 60;

export interface SleepInterval {
  startTime: number;
  endTime: number;
}

/**
 * Flex-HR method (Spurr et al. 1988; Ceesay et al. 1989):
 * - Below the Flex-HR threshold the body is considered at rest → covered by BMR.
 * - Above it, total EE per minute follows the Keytel HR regression and the
 *   portion exceeding resting metabolism is counted as active energy.
 * Flex HR = RHR + 25% of heart-rate reserve (same threshold the strain model uses).
 * Off-wrist gaps (> 15 min) count as 1 min at current HR (or inferred interval for 1s bursts);
 * periodic intervals (<= 15 min) integrate up to 10 min (matching strain.ts) using midpoint HR.
 * Confirmed sleep intervals are excluded from active burn so nocturnal elevated HR never
 * credits exercise calories while asleep.
 */
export function calculateHrEnergy(
  samples: HeartRateSample[],
  profile: EnergyProfile,
  restingHr: number | null,
  calibratedVo2Max?: number | null,
  sleepIntervals?: SleepInterval[],
): HrEnergyResult | null {
  if (
    profile.weightKg == null ||
    !Number.isFinite(profile.weightKg) ||
    profile.weightKg <= 0 ||
    samples.length === 0
  ) {
    return null;
  }
  const weight = profile.weightKg;
  const safeAge = Number.isFinite(profile.age) ? Math.min(100, Math.max(12, profile.age)) : 30;
  const maxHr = estimateMaxHr(safeAge, profile.customMaxHr);
  const maxValidRhr = Math.min(130, maxHr - 20);
  const rhr =
    restingHr != null &&
    Number.isFinite(restingHr) &&
    restingHr >= 30 &&
    restingHr <= maxValidRhr
      ? restingHr
      : 60;
  const flexHr = Math.round(rhr + 0.25 * Math.max(40, maxHr - rhr));

  const fallbackHeight = profile.sex === 'female' ? 158 : 170;
  const safeHeight =
    profile.heightCm != null && Number.isFinite(profile.heightCm) && profile.heightCm > 0
      ? profile.heightCm
      : fallbackHeight;
  const bmrDay =
    calculateBmrKcal({ ...profile, age: safeAge, heightCm: safeHeight }) ?? 1500;
  const bmrPerMin = bmrDay / 1440;

  let isStrictlyIncreasing = true;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].timestamp <= samples[i - 1].timestamp) {
      isStrictlyIncreasing = false;
      break;
    }
  }
  let sorted: HeartRateSample[];
  if (isStrictlyIncreasing) {
    sorted = samples;
  } else {
    const deduped = new Map<number, HeartRateSample>();
    for (const s of samples) {
      const prev = deduped.get(s.timestamp);
      if (!prev || s.bpm > prev.bpm) deduped.set(s.timestamp, s);
    }
    sorted = [...deduped.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  const normalizedSleep =
    sleepIntervals && sleepIntervals.length > 0
      ? [...sleepIntervals]
          .filter((w) => Number.isFinite(w.startTime) && Number.isFinite(w.endTime) && w.endTime > w.startTime)
          .sort((a, b) => a.startTime - b.startTime)
      : null;
  let sleepIdx = 0;

  let activeKcal = 0;
  let activeMinutes = 0;
  let coverageMinutes = 0;
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const next = sorted[i + 1];
    const rawGap = next ? Math.max(0, next.timestamp - cur.timestamp) : 60;
    const isOffWrist = !next || rawGap > OFF_WRIST_GAP_SEC;
    let dtSec: number;
    if (isOffWrist) {
      const prev = i > 0 ? sorted[i - 1] : null;
      const prevGap = prev ? cur.timestamp - prev.timestamp : 60;
      dtSec = prevGap > 0 && prevGap < 60 ? prevGap : 60;
    } else {
      dtSec = Math.min(MAX_PERIODIC_INTERVAL_SEC, rawGap);
    }
    const effectiveBpm = !isOffWrist && rawGap > 60 ? (cur.bpm + next.bpm) / 2 : cur.bpm;

    const dtMin = dtSec / 60;
    coverageMinutes += dtMin;

    if (normalizedSleep) {
      while (sleepIdx < normalizedSleep.length && normalizedSleep[sleepIdx].endTime < cur.timestamp) {
        sleepIdx++;
      }
      if (
        sleepIdx < normalizedSleep.length &&
        cur.timestamp >= normalizedSleep[sleepIdx].startTime &&
        cur.timestamp <= normalizedSleep[sleepIdx].endTime
      ) {
        continue;
      }
    }

    if (effectiveBpm < flexHr) continue;
    const ee = keytelKcalPerMin(
      Math.min(effectiveBpm, maxHr + 5),
      weight,
      safeAge,
      profile.sex,
      calibratedVo2Max,
    );
    // Ramp in over 10 bpm above Flex HR so borderline readings (stress, posture, caffeine)
    // don't jump straight to exercise-level expenditure.
    const ramp = Math.min(1, (effectiveBpm - flexHr + 1) / 10);
    const active = (ee - bmrPerMin) * ramp;
    if (active <= 0) continue;
    activeKcal += active * dtMin;
    activeMinutes += dtMin;
  }

  return {
    activeKcal: Math.round(activeKcal),
    activeMinutes: Math.round(activeMinutes),
    coverageMinutes: Math.round(coverageMinutes),
    flexHr,
  };
}
