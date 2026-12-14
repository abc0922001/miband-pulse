import { RecoveryResult } from './recovery.js';

export type TrainingLoadStatus =
  | 'calibrating'
  | 'undertraining'
  | 'maintaining'
  | 'productive'
  | 'overreaching';

export interface DailyLoadEntry {
  date: string;
  rawTrimp: number;
  strainPct: number;
  aerobicMin: number;
  hasHrData: boolean;
  isPartialDay?: boolean;
}

export interface TrainingLoadSummary {
  acuteTrimp7d: number;
  chronicTrimp28d: number;
  acwr: number | null;
  status: TrainingLoadStatus;
  activeSpanDays: number;
  wornDays: number;
  calibrating: boolean;
  weeklyTrimpTotal: number;
  weeklyAerobicMin: number;
  weeklyAerobicGoalMin: number;
}

export type TargetAdviceCode =
  | 'green_push'
  | 'green_boost'
  | 'yellow_steady'
  | 'red_recover'
  | 'health_alert_rest'
  | 'capped_overreach'
  | 'in_zone_done'
  | 'above_target'
  | 'calibrating_moderate'
  | 'awaiting_sleep';

export interface TargetStrainGuidance {
  minPct: number;
  maxPct: number;
  minIndex: number;
  maxIndex: number;
  currentPct: number;
  progressStatus: 'below' | 'in_zone' | 'above';
  loadAdjustment: 'none' | 'boost' | 'capped';
  adviceCode: TargetAdviceCode;
}

const WEEKLY_AEROBIC_GOAL_MIN = 150;
/**
 * Lookback span fed into Williams et al. (2017) EWMA chronic load (λc = 2/29 ≈ 0.06897).
 * At 56 days the residual weight beyond the window is (1 - 2/29)^55 < 2%, guaranteeing
 * full convergence and exact Today/Trends/Activity parity while calibration & wornDays
 * remain strictly scoped to the trailing 28-day window.
 */
export const TRAINING_LOAD_EWMA_DAYS = 56;
const LAMBDA_ACUTE = 2 / (7 + 1); // 0.25
const LAMBDA_CHRONIC = 2 / (28 + 1); // ~0.06897
/**
 * Pause EWMA decay for short non-wear gaps (<= 7 consecutive days, e.g. charging or travel
 * without band — no meaningful aerobic detraining occurs within a week) so returning to
 * normal training never triggers false overreaching. Longer gaps (> 7d) decay normally.
 */
const MAX_NON_WEAR_PAUSE_DAYS = 7;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Zero-bias (bias-corrected) Williams et al. (2017) EWMA recurrence:
 *   S_t = λ * x_t + (1 - λ) * S_{t-1}
 *   W_t = λ + (1 - λ) * W_{t-1}
 *   EWMA_t = S_t / W_t
 * Eliminates Day-1 anchor bias on short histories while converging asymptotically
 * to exact Williams (2017) EWMA as n grows.
 */
function computeBiasCorrectedEwma(entries: DailyLoadEntry[]): { acute: number; chronic: number } {
  const firstActiveIdx = entries.findIndex((e) => e.hasHrData);
  if (firstActiveIdx === -1) return { acute: 0, chronic: 0 };

  let numA = 0;
  let denA = 0;
  let numC = 0;
  let denC = 0;
  let consecMissing = 0;

  for (let i = firstActiveIdx; i < entries.length; i++) {
    const e = entries[i];
    if (!e.hasHrData) {
      consecMissing += 1;
      if (consecMissing > MAX_NON_WEAR_PAUSE_DAYS && denC > 0) {
        numA = (1 - LAMBDA_ACUTE) * numA;
        denA = LAMBDA_ACUTE + (1 - LAMBDA_ACUTE) * denA;
        numC = (1 - LAMBDA_CHRONIC) * numC;
        denC = LAMBDA_CHRONIC + (1 - LAMBDA_CHRONIC) * denC;
      }
      continue;
    }
    consecMissing = 0;
    const x = Number.isFinite(e.rawTrimp) && e.rawTrimp > 0 ? e.rawTrimp : 0;
    numA = LAMBDA_ACUTE * x + (1 - LAMBDA_ACUTE) * numA;
    denA = LAMBDA_ACUTE + (1 - LAMBDA_ACUTE) * denA;
    numC = LAMBDA_CHRONIC * x + (1 - LAMBDA_CHRONIC) * numC;
    denC = LAMBDA_CHRONIC + (1 - LAMBDA_CHRONIC) * denC;
  }

  return {
    acute: denA > 0 ? numA / denA : 0,
    chronic: denC > 0 ? numC / denC : 0,
  };
}

/**
 * Computes 7-day acute vs. 28-day chronic Banister TRIMP balance (ACWR) using
 * Williams et al. (2017) bias-corrected Exponentially Weighted Moving Averages (EWMA)
 * plus weekly Zone 2–5 aerobic minutes.
 */
export function calculateTrainingLoad(entries: DailyLoadEntry[]): TrainingLoadSummary {
  const window56 = entries.slice(-TRAINING_LOAD_EWMA_DAYS);
  const window28 = window56.slice(-28);
  const firstActiveIdx = window28.findIndex((e) => e.hasHrData);
  if (firstActiveIdx === -1) {
    return {
      acuteTrimp7d: 0,
      chronicTrimp28d: 0,
      acwr: null,
      status: 'calibrating',
      activeSpanDays: 0,
      wornDays: 0,
      calibrating: true,
      weeklyTrimpTotal: 0,
      weeklyAerobicMin: 0,
      weeklyAerobicGoalMin: WEEKLY_AEROBIC_GOAL_MIN,
    };
  }

  const activeSlice = window28.slice(firstActiveIdx);
  const activeSpanDays = activeSlice.length;
  const acuteSlice = activeSlice.slice(-Math.min(7, activeSpanDays));

  const lastIsPartial = activeSlice[activeSlice.length - 1]?.isPartialDay === true && activeSpanDays >= 2;
  const countWornDays = (slice: DailyLoadEntry[]): number =>
    slice.reduce((acc, e) => acc + (e.hasHrData ? 1 : 0), 0);

  const acuteWornDays = countWornDays(acuteSlice);
  const chronicWornDays = countWornDays(activeSlice);
  const acuteSum = acuteSlice.reduce((sum, e) => sum + (e.hasHrData ? e.rawTrimp : 0), 0);
  const currentEwma = computeBiasCorrectedEwma(window56);

  let acuteTrimp7d = round1(currentEwma.acute);
  let chronicTrimp28d = round1(currentEwma.chronic);
  let weeklyTrimpTotal = round1(acuteSum);
  let weeklyAerobicMin = Math.round(acuteSlice.reduce((sum, e) => sum + e.aerobicMin, 0));
  let effectiveAcuteWornDays = acuteWornDays;
  let effectiveChronicWornDays = chronicWornDays;

  if (lastIsPartial) {
    const partialEntry = activeSlice[activeSlice.length - 1];
    const completed56 = window56.slice(0, -1);
    const completedSlice = activeSlice.slice(0, -1);
    const completedAcute = completedSlice.slice(-Math.min(7, completedSlice.length));
    const completedAcuteWorn = countWornDays(completedAcute);
    const completedChronicWorn = countWornDays(completedSlice);
    const completedAcuteSum = completedAcute.reduce(
      (sum, e) => sum + (e.hasHrData ? e.rawTrimp : 0),
      0,
    );
    const completedAerobic = Math.round(
      completedAcute.reduce((sum, e) => sum + e.aerobicMin, 0),
    );
    const completedEwma = computeBiasCorrectedEwma(completed56);

    // Always preserve full 7-day rolling totals when today is still partial/unsynced.
    weeklyTrimpTotal = round1(Math.max(completedAcuteSum, acuteSum));
    weeklyAerobicMin = Math.max(completedAerobic, weeklyAerobicMin);

    // Use one consistent window (prior completed days vs including partial today)
    // so morning partial days (TRIMP ≈ 0) never drag down acute EWMA by ~25%.
    if (!partialEntry.hasHrData || completedEwma.acute >= currentEwma.acute) {
      acuteTrimp7d = round1(completedEwma.acute);
      chronicTrimp28d = round1(completedEwma.chronic);
      effectiveAcuteWornDays = completedAcuteWorn;
      effectiveChronicWornDays = completedChronicWorn;
    }
  }

  // Show an early ACWR ratio only when the selected chronic window strictly exceeds the
  // 7-day acute window (>= 8 actual worn days in the effective slice, >= 4 in recent 7d)
  // so Day-8 morning never emits a tautological 1.00; keep `calibrating` anchored to total
  // `chronicWornDays` so morning partial-day exclusion never regresses a 14-day user to 13d.
  const hasEarlyRatio = effectiveChronicWornDays >= 8 && effectiveAcuteWornDays >= 4;
  const calibrating = chronicWornDays < 14 || effectiveAcuteWornDays < 4;
  const acwr = hasEarlyRatio ? round2(acuteTrimp7d / Math.max(8, chronicTrimp28d)) : null;

  let status: TrainingLoadStatus;
  if (calibrating || acwr == null) {
    status = 'calibrating';
  } else if (acwr > 1.35 && acuteTrimp7d >= 20) {
    status = 'overreaching';
  } else if (acwr < 0.8 || acuteTrimp7d < 12) {
    status = 'undertraining';
  } else if (acwr >= 1.0) {
    status = 'productive';
  } else {
    status = 'maintaining';
  }

  return {
    acuteTrimp7d,
    chronicTrimp28d,
    acwr,
    status,
    activeSpanDays,
    wornDays: chronicWornDays,
    calibrating,
    weeklyTrimpTotal,
    weeklyAerobicMin,
    weeklyAerobicGoalMin: WEEKLY_AEROBIC_GOAL_MIN,
  };
}

/**
 * Recommends a daily cardiovascular Strain target band based on overnight Recovery,
 * 7d/28d Training Load guardrails, and Health Monitor anomaly alerts.
 */
export function calculateTargetStrain(input: {
  recoveryScore: number | null;
  recoveryZone: RecoveryResult['zone'];
  currentStrainPct: number;
  trainingLoad: TrainingLoadSummary;
  healthAlert?: boolean;
}): TargetStrainGuidance {
  const { recoveryScore, recoveryZone, currentStrainPct, trainingLoad, healthAlert = false } = input;

  let minPct: number;
  let maxPct: number;

  if (recoveryZone === 'green') {
    if (recoveryScore != null && recoveryScore >= 85) {
      minPct = 55;
      maxPct = 75;
    } else {
      minPct = 50;
      maxPct = 70;
    }
  } else if (recoveryZone === 'yellow') {
    minPct = 30;
    maxPct = 50;
  } else if (recoveryZone === 'red') {
    minPct = 0;
    maxPct = 25;
  } else {
    minPct = 35;
    maxPct = 55;
  }

  let loadAdjustment: 'none' | 'boost' | 'capped' = 'none';
  if (healthAlert && recoveryZone !== 'pending') {
    minPct = 0;
    maxPct = 25;
    loadAdjustment = 'capped';
  } else if (trainingLoad.status === 'overreaching' && recoveryZone !== 'red') {
    minPct = Math.max(0, minPct - 10);
    maxPct = Math.max(15, maxPct - 10);
    loadAdjustment = 'capped';
  } else if (trainingLoad.status === 'undertraining' && recoveryZone === 'green') {
    loadAdjustment = 'boost';
  }

  const progressStatus: 'below' | 'in_zone' | 'above' =
    currentStrainPct < minPct ? 'below' : currentStrainPct > maxPct ? 'above' : 'in_zone';

  let adviceCode: TargetAdviceCode;
  if (recoveryZone === 'pending') {
    adviceCode = 'awaiting_sleep';
  } else if (progressStatus === 'above') {
    adviceCode = 'above_target';
  } else if (healthAlert) {
    adviceCode = 'health_alert_rest';
  } else if (progressStatus === 'in_zone' && recoveryZone !== 'red') {
    adviceCode = 'in_zone_done';
  } else if (recoveryZone === 'red') {
    adviceCode = 'red_recover';
  } else if (loadAdjustment === 'capped') {
    adviceCode = 'capped_overreach';
  } else if (recoveryZone === 'green' && loadAdjustment === 'boost') {
    adviceCode = 'green_boost';
  } else if (recoveryZone === 'green') {
    adviceCode = 'green_push';
  } else if (recoveryZone === 'yellow') {
    adviceCode = 'yellow_steady';
  } else {
    adviceCode = 'calibrating_moderate';
  }

  return {
    minPct,
    maxPct,
    minIndex: round1((minPct / 100) * 21),
    maxIndex: round1((maxPct / 100) * 21),
    currentPct: currentStrainPct,
    progressStatus,
    loadAdjustment,
    adviceCode,
  };
}
