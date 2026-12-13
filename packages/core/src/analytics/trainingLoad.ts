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

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Computes 7-day acute vs. 28-day chronic Banister TRIMP balance (ACWR)
 * plus weekly Zone 2–5 aerobic minutes.
 */
export function calculateTrainingLoad(entries: DailyLoadEntry[]): TrainingLoadSummary {
  const window28 = entries.slice(-28);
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
  const chronicSum = activeSlice.reduce((sum, e) => sum + (e.hasHrData ? e.rawTrimp : 0), 0);
  // Divide chronic & acute averages by actual worn days (hasHrData: true) so non-wear gaps
  // never masquerade as 0-TRIMP rest days and trigger false overreaching upon return.
  const currentAcuteAvg = acuteWornDays > 0 ? acuteSum / acuteWornDays : 0;
  const currentChronicAvg = chronicWornDays > 0 ? chronicSum / chronicWornDays : 0;

  let acuteTrimp7d = round1(currentAcuteAvg);
  let chronicTrimp28d = round1(currentChronicAvg);
  let weeklyTrimpTotal = round1(acuteSum);
  let weeklyAerobicMin = Math.round(acuteSlice.reduce((sum, e) => sum + e.aerobicMin, 0));
  let effectiveAcuteWornDays = acuteWornDays;
  let effectiveChronicWornDays = chronicWornDays;

  if (lastIsPartial) {
    const partialEntry = activeSlice[activeSlice.length - 1];
    const completedSlice = activeSlice.slice(0, -1);
    const completedAcute = completedSlice.slice(-Math.min(7, completedSlice.length));
    const completedAcuteWorn = countWornDays(completedAcute);
    const completedChronicWorn = countWornDays(completedSlice);
    const completedAcuteSum = completedAcute.reduce(
      (sum, e) => sum + (e.hasHrData ? e.rawTrimp : 0),
      0,
    );
    const completedChronicSum = completedSlice.reduce(
      (sum, e) => sum + (e.hasHrData ? e.rawTrimp : 0),
      0,
    );
    const completedAcuteAvg = completedAcuteWorn > 0 ? completedAcuteSum / completedAcuteWorn : 0;
    const completedChronicAvg =
      completedChronicWorn > 0 ? completedChronicSum / completedChronicWorn : 0;
    const completedAerobic = Math.round(
      completedAcute.reduce((sum, e) => sum + e.aerobicMin, 0),
    );

    // Always preserve full 7-day rolling totals when today is still partial/unsynced.
    weeklyTrimpTotal = round1(Math.max(completedAcuteSum, acuteSum));
    weeklyAerobicMin = Math.max(completedAerobic, weeklyAerobicMin);

    // Use one consistent window (prior completed days vs including partial today)
    // so morning partial days never drag down acute load, chronic load, or weekly totals.
    if (!partialEntry.hasHrData || completedAcuteAvg >= currentAcuteAvg) {
      acuteTrimp7d = round1(completedAcuteAvg);
      chronicTrimp28d = round1(completedChronicAvg);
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
