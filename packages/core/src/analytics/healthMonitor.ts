import { computeStats } from './recovery.js';

export type HealthSignalKey = 'rhr' | 'hrv' | 'spo2' | 'breath_rate';
export type HealthSignalSeverity = 'normal' | 'elevated' | 'alert' | 'no_data';
export type HealthMonitorStatus = 'normal' | 'watch' | 'alert' | 'calibrating';
export type HealthMonitorReasonCode =
  | 'rhr_hrv_strain'
  | 'low_spo2'
  | 'rhr_spike'
  | 'hrv_drop'
  | 'breath_rate_elevated';

export interface HealthMonitorSignal {
  key: HealthSignalKey;
  severity: HealthSignalSeverity;
  value: number | null;
  baselineMean: number | null;
  zScore: number | null;
  /** Signed delta vs. baseline (bpm for RHR, % for HRV, % pts for SpO2, br/min for breath_rate). */
  delta: number | null;
}

export interface HealthMonitorInput {
  hrvMs: number | null;
  restingHrBpm: number | null;
  /** Outlier-resistant overnight SpO2 median (requires >= 3 overnight samples). */
  overnightSpo2Median?: number | null;
  breathRate?: number | null;
  baselineHrvValues: number[];
  baselineRhrValues: number[];
  baselineSpo2Values?: number[];
  baselineBreathRateValues?: number[];
  /** When true (active cross-timezone adaptation), suppresses marginal RHR/HRV-only `watch` alerts while keeping all `alert` & SpO2/breath alerts. */
  jetLagProtection?: boolean;
}

export interface HealthMonitorResult {
  status: HealthMonitorStatus;
  flaggedCount: number;
  signals: HealthMonitorSignal[];
  reasonCodes: HealthMonitorReasonCode[];
  /** True when physiological anomalies are strong enough to recommend resting/capping daily strain. */
  recommendRest: boolean;
}

const MIN_BASELINE_DAYS = 7;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Evaluates early physiological anomaly / illness radar signals from rolling 60-day
 * personal baselines (RHR, ln(HRV), overnight SpO2 median, and optional respiratory rate).
 *
 * Designed to avoid false alarms during the first-week calibration period (requires >= 7
 * baseline days for Z-score deviations) while catching classic autonomic stress signatures
 * such as RHR >= +2 SD combined with ln(HRV) <= -1.5 SD or low overnight SpO2 (< 94%).
 */
export function calculateHealthMonitor(input: HealthMonitorInput): HealthMonitorResult {
  const validRhr = input.baselineRhrValues.filter(
    (v) => Number.isFinite(v) && v >= 30 && v <= 130,
  );
  const validHrv = input.baselineHrvValues.filter(
    (v) => Number.isFinite(v) && v >= 5 && v <= 300,
  );
  const validSpo2Base = (input.baselineSpo2Values ?? []).filter(
    (v) => Number.isFinite(v) && v >= 70 && v <= 100,
  );
  const validBreathBase = (input.baselineBreathRateValues ?? []).filter(
    (v) => Number.isFinite(v) && v >= 6 && v <= 40,
  );

  // 1. Resting Heart Rate signal
  const rhrSignal: HealthMonitorSignal = {
    key: 'rhr',
    severity: 'no_data',
    value: null,
    baselineMean: null,
    zScore: null,
    delta: null,
  };
  let rhrCalibrated = false;
  if (
    input.restingHrBpm != null &&
    Number.isFinite(input.restingHrBpm) &&
    input.restingHrBpm >= 30 &&
    input.restingHrBpm <= 130
  ) {
    rhrSignal.value = round1(input.restingHrBpm);
    if (validRhr.length >= MIN_BASELINE_DAYS) {
      const stats = computeStats(validRhr, 2.5);
      if (stats) {
        rhrCalibrated = true;
        const delta = round1(input.restingHrBpm - stats.mean);
        const z = (input.restingHrBpm - stats.mean) / stats.std;
        rhrSignal.baselineMean = round1(stats.mean);
        rhrSignal.delta = delta;
        rhrSignal.zScore = round2(z);
        if (z >= 2.0 && delta >= 4.0) {
          rhrSignal.severity = 'alert';
        } else if (z >= 1.5 && delta >= 3.0) {
          rhrSignal.severity = 'elevated';
        } else {
          rhrSignal.severity = 'normal';
        }
      }
    }
  }

  // 2. Overnight ln(HRV) signal
  const hrvSignal: HealthMonitorSignal = {
    key: 'hrv',
    severity: 'no_data',
    value: null,
    baselineMean: null,
    zScore: null,
    delta: null,
  };
  let hrvCalibrated = false;
  if (
    input.hrvMs != null &&
    Number.isFinite(input.hrvMs) &&
    input.hrvMs >= 5 &&
    input.hrvMs <= 300
  ) {
    hrvSignal.value = round1(input.hrvMs);
    if (validHrv.length >= MIN_BASELINE_DAYS) {
      const lnStats = computeStats(
        validHrv.map((v) => Math.log(v)),
        0.12,
      );
      if (lnStats) {
        hrvCalibrated = true;
        const geoMean = Math.exp(lnStats.mean);
        const deltaPct = Math.round(((input.hrvMs - geoMean) / geoMean) * 100);
        const z = (Math.log(input.hrvMs) - lnStats.mean) / lnStats.std;
        hrvSignal.baselineMean = round1(geoMean);
        hrvSignal.delta = deltaPct;
        hrvSignal.zScore = round2(z);
        if (z <= -1.5) {
          hrvSignal.severity = 'alert';
        } else if (z <= -1.0) {
          hrvSignal.severity = 'elevated';
        } else {
          hrvSignal.severity = 'normal';
        }
      }
    }
  }

  // 3. Overnight SpO2 median signal (always active when >= 3 overnight readings exist)
  const spo2Signal: HealthMonitorSignal = {
    key: 'spo2',
    severity: 'no_data',
    value: null,
    baselineMean: null,
    zScore: null,
    delta: null,
  };
  let spo2Evaluated = false;
  if (
    input.overnightSpo2Median != null &&
    Number.isFinite(input.overnightSpo2Median) &&
    input.overnightSpo2Median >= 70 &&
    input.overnightSpo2Median <= 100
  ) {
    spo2Evaluated = true;
    const val = round1(input.overnightSpo2Median);
    spo2Signal.value = val;
    const spo2Stats =
      validSpo2Base.length >= MIN_BASELINE_DAYS ? computeStats(validSpo2Base, 0.8) : null;
    if (spo2Stats) {
      spo2Signal.baselineMean = round1(spo2Stats.mean);
      spo2Signal.delta = round1(val - spo2Stats.mean);
      spo2Signal.zScore = round2((val - spo2Stats.mean) / spo2Stats.std);
    }
    const personalDropAlert =
      spo2Stats != null && val <= spo2Stats.mean - 2.5 && val < 95.5;
    if (val < 94 || personalDropAlert) {
      spo2Signal.severity = 'alert';
    } else if (val < 95) {
      spo2Signal.severity = 'elevated';
    } else {
      spo2Signal.severity = 'normal';
    }
  }

  // 4. Overnight Respiratory Rate signal (when reported by band)
  const breathSignal: HealthMonitorSignal = {
    key: 'breath_rate',
    severity: 'no_data',
    value: null,
    baselineMean: null,
    zScore: null,
    delta: null,
  };
  let breathEvaluated = false;
  if (
    input.breathRate != null &&
    Number.isFinite(input.breathRate) &&
    input.breathRate >= 6 &&
    input.breathRate <= 40
  ) {
    breathEvaluated = true;
    const val = round1(input.breathRate);
    breathSignal.value = val;
    const breathStats =
      validBreathBase.length >= MIN_BASELINE_DAYS ? computeStats(validBreathBase, 1.0) : null;
    if (breathStats) {
      breathSignal.baselineMean = round1(breathStats.mean);
      breathSignal.delta = round1(val - breathStats.mean);
      breathSignal.zScore = round2((val - breathStats.mean) / breathStats.std);
    }
    const personalSpikeAlert =
      breathStats != null &&
      breathSignal.zScore != null &&
      breathSignal.zScore >= 2.0 &&
      val - breathStats.mean >= 2.0;
    const personalElevated =
      breathStats != null &&
      breathSignal.zScore != null &&
      breathSignal.zScore >= 1.5 &&
      val - breathStats.mean >= 1.5;

    if (val >= 21 || personalSpikeAlert) {
      breathSignal.severity = 'alert';
    } else if (val >= 20 || personalElevated) {
      breathSignal.severity = 'elevated';
    } else {
      breathSignal.severity = 'normal';
    }
  }

  const signals: HealthMonitorSignal[] = [rhrSignal, hrvSignal, spo2Signal, breathSignal];
  const flaggedSignals = signals.filter(
    (s) => s.severity === 'alert' || s.severity === 'elevated',
  );
  const alertSignals = signals.filter((s) => s.severity === 'alert');

  const rhrAlert = rhrSignal.severity === 'alert';
  const hrvAlert = hrvSignal.severity === 'alert';
  const spo2Alert = spo2Signal.severity === 'alert';
  const breathAlert = breathSignal.severity === 'alert';

  const rhrFlagged = rhrAlert || rhrSignal.severity === 'elevated';
  const hrvFlagged = hrvAlert || hrvSignal.severity === 'elevated';

  const reasonCodes: HealthMonitorReasonCode[] = [];
  if (rhrFlagged && hrvFlagged) {
    reasonCodes.push('rhr_hrv_strain');
  } else {
    if (rhrAlert) reasonCodes.push('rhr_spike');
    if (hrvAlert) reasonCodes.push('hrv_drop');
  }
  if (spo2Alert) reasonCodes.push('low_spo2');
  if (breathAlert) reasonCodes.push('breath_rate_elevated');

  const isAlert =
    (rhrAlert && hrvAlert) ||
    spo2Alert ||
    alertSignals.length >= 2 ||
    (rhrSignal.zScore != null && rhrSignal.zScore >= 2.5 && flaggedSignals.length >= 2);

  const isWatch =
    !isAlert &&
    (input.jetLagProtection
      ? breathAlert ||
        (rhrSignal.zScore != null && rhrSignal.zScore >= 2.5 && (rhrSignal.delta ?? 0) >= 6.0) ||
        (hrvSignal.zScore != null && hrvSignal.zScore <= -2.5) ||
        (rhrAlert && hrvFlagged) ||
        (hrvAlert && rhrFlagged)
      : (rhrFlagged && hrvFlagged) ||
        rhrAlert ||
        breathAlert ||
        (hrvSignal.zScore != null && hrvSignal.zScore <= -2.0));

  const hasAnyEvaluated = rhrCalibrated || hrvCalibrated || spo2Evaluated || breathEvaluated;

  const status: HealthMonitorStatus = isAlert
    ? 'alert'
    : isWatch
      ? 'watch'
      : hasAnyEvaluated
        ? 'normal'
        : 'calibrating';

  return {
    status,
    flaggedCount: flaggedSignals.length,
    signals,
    reasonCodes: status === 'alert' || status === 'watch' ? reasonCodes : [],
    recommendRest: status === 'alert',
  };
}
