export interface BaselineStats {
  mean: number;
  std: number;
  count: number;
}

export interface RecoveryInput {
  hrvMs: number | null;
  restingHrBpm: number | null;
  sleepScore: number | null;
  spo2Avg?: number | null;
  baselineHrvValues: number[];
  baselineRhrValues: number[];
  /** When true (during active cross-timezone circadian adaptation), softens negative HRV/RHR Z-scores by 0.65x. */
  jetLagProtection?: boolean;
}

export interface RecoveryResult {
  score: number | null;
  zone: 'green' | 'yellow' | 'red' | 'calibrating' | 'pending';
  calibrating: boolean;
  hrvComponent: number | null;
  rhrComponent: number | null;
  sleepComponent: number | null;
  hrvBaseline: BaselineStats | null;
  rhrBaseline: BaselineStats | null;
  hrvDeltaPct: number | null;
  rhrDeltaBpm: number | null;
  spo2Penalty: number;
  notes: string[];
}

function medianOf(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeStats(values: number[], minStd: number): BaselineStats | null {
  if (values.length === 0) return null;
  // Apply MAD Winsorization on >= 7-day baselines so a single fever or loose-strap artifact
  // night cannot inflate std for 60 days and mask genuine fatigue spikes.
  let sample = values;
  if (values.length >= 7) {
    const sorted = [...values].sort((a, b) => a - b);
    const med = medianOf(sorted);
    const absDevs = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    const mad = medianOf(absDevs);
    const robustSigma = Math.max(minStd * 0.5, 1.4826 * mad);
    const halfSpan = 3 * robustSigma;
    sample = values.map((v) => Math.max(med - halfSpan, Math.min(med + halfSpan, v)));
  }
  const mean = sample.reduce((a, b) => a + b, 0) / sample.length;
  const variance =
    sample.length > 1
      ? sample.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (sample.length - 1)
      : minStd ** 2;
  return {
    mean,
    std: Math.max(minStd, Math.sqrt(variance)),
    count: values.length,
  };
}

/**
 * Maps a Z-score to a 5–100 recovery sub-score centered at 70 when at personal baseline:
 *   z = +2.0 -> 100, z = +1.5 -> 93, z = 0 -> 70, z = -1.5 -> 31, z = -2.5 -> 5.
 * Asymmetric negative slope ensures severe illness/fatigue reliably reaches the Red zone.
 */
function zScoreToSubScore(z: number): number {
  const clamped = Math.max(-2.5, Math.min(2.0, z));
  const score = clamped >= 0 ? 70 + clamped * 15 : 70 + clamped * 26;
  return Math.round(Math.max(5, Math.min(100, score)));
}

/**
 * Calculates daily Recovery (0–100) using rolling 60-day personal baselines:
 *   - Overnight ln(HRV) Z-score (weight 45%)
 *   - Resting Heart Rate inverted Z-score (weight 30%)
 *   - Sleep performance score (weight 25%)
 *
 * Gracefully renormalizes weights when HRV or RHR is absent for a given day.
 */
export function calculateRecovery(input: RecoveryInput): RecoveryResult {
  const notes: string[] = [];

  // HRV baseline in log-space (Plews / Buchheit lnRMSSD method)
  const validHrv = input.baselineHrvValues.filter(
    (v) => Number.isFinite(v) && v >= 5 && v <= 300,
  );
  const validRhr = input.baselineRhrValues.filter(
    (v) => Number.isFinite(v) && v >= 30 && v <= 130,
  );

  const rawHrvStats = computeStats(validHrv, 5);
  const lnHrvStats = computeStats(
    validHrv.map((v) => Math.log(v)),
    0.12,
  );
  const rhrStats = computeStats(validRhr, 2.5);

  let hrvComponent: number | null = null;
  let hrvDeltaPct: number | null = null;
  let jetLagDamped = false;
  if (
    input.hrvMs != null &&
    Number.isFinite(input.hrvMs) &&
    input.hrvMs >= 5 &&
    input.hrvMs <= 300
  ) {
    if (lnHrvStats && rawHrvStats) {
      // Compare delta against geometric baseline mean exp(mean(ln HRV)) so its sign always
      // matches the ln(HRV) Z-score (avoids Jensen's inequality sign contradiction).
      const geoMean = Math.exp(lnHrvStats.mean);
      hrvDeltaPct = Math.round(((input.hrvMs - geoMean) / geoMean) * 100);
      if (validHrv.length >= 3) {
        const rawZ = (Math.log(input.hrvMs) - lnHrvStats.mean) / lnHrvStats.std;
        const z = input.jetLagProtection && rawZ < 0 ? rawZ * 0.65 : rawZ;
        if (input.jetLagProtection && rawZ < 0) jetLagDamped = true;
        hrvComponent = zScoreToSubScore(z);
      } else {
        // Require >= 3 prior nights before applying full Z-score swings (prevents Day-2 cliff)
        hrvComponent = 70;
      }
    } else {
      // First-day fallback before baseline exists
      hrvComponent = 70;
    }
  } else {
    notes.push('no_hrv');
  }

  let rhrComponent: number | null = null;
  let rhrDeltaBpm: number | null = null;
  if (
    input.restingHrBpm != null &&
    Number.isFinite(input.restingHrBpm) &&
    input.restingHrBpm >= 30 &&
    input.restingHrBpm <= 130
  ) {
    if (rhrStats) {
      rhrDeltaBpm = Math.round((input.restingHrBpm - rhrStats.mean) * 10) / 10;
      if (validRhr.length >= 3) {
        // Lower RHR than baseline = better recovery (inverted Z-score)
        const rawZ = (rhrStats.mean - input.restingHrBpm) / rhrStats.std;
        const z = input.jetLagProtection && rawZ < 0 ? rawZ * 0.65 : rawZ;
        if (input.jetLagProtection && rawZ < 0) jetLagDamped = true;
        rhrComponent = zScoreToSubScore(z);
      } else {
        rhrComponent = 70;
      }
    } else {
      rhrComponent = 70;
    }
  }

  if (jetLagDamped) {
    notes.push('jet_lag_protected');
  }

  const sleepComponent =
    input.sleepScore != null && Number.isFinite(input.sleepScore) ? input.sleepScore : null;

  // Calibrating whenever an active baseline-driven component has < 7 days of personal history.
  const calibrating =
    (hrvComponent != null && validHrv.length < 7) ||
    (rhrComponent != null && validRhr.length < 7);

  // Weighted combination with dynamic renormalization.
  // When one physiological baseline is established (>= 3d) and the other is still unestablished
  // (< 3d, e.g. upgrading from a non-HRV band to an HRV band), omit the placeholder 70 from the
  // weighted average so it cannot dilute an established illness/fatigue signal by 45%.
  const hrvEstablished = hrvComponent != null && validHrv.length >= 3;
  const rhrEstablished = rhrComponent != null && validRhr.length >= 3;
  const includeHrvWeight = hrvComponent != null && (hrvEstablished || !rhrEstablished);
  const includeRhrWeight = rhrComponent != null && (rhrEstablished || !hrvEstablished);
  const weighted: Array<{ score: number; weight: number }> = [];
  if (includeHrvWeight && hrvComponent != null) weighted.push({ score: hrvComponent, weight: 0.45 });
  if (includeRhrWeight && rhrComponent != null) weighted.push({ score: rhrComponent, weight: 0.3 });
  if (sleepComponent != null) weighted.push({ score: sleepComponent, weight: 0.25 });

  if (weighted.length === 0) {
    notes.push('awaiting_sleep');
    return {
      score: null,
      zone: 'pending',
      calibrating,
      hrvComponent,
      rhrComponent,
      sleepComponent,
      hrvBaseline: rawHrvStats && lnHrvStats
        ? {
            mean: Math.round(Math.exp(lnHrvStats.mean) * 10) / 10,
            std: Math.round(rawHrvStats.std * 10) / 10,
            count: rawHrvStats.count,
          }
        : null,
      rhrBaseline: rhrStats
        ? {
            mean: Math.round(rhrStats.mean * 10) / 10,
            std: Math.round(rhrStats.std * 10) / 10,
            count: rhrStats.count,
          }
        : null,
      hrvDeltaPct,
      rhrDeltaBpm,
      spo2Penalty: 0,
      notes,
    };
  }

  const totalWeight = weighted.reduce((acc, w) => acc + w.weight, 0);
  let score = weighted.reduce((acc, w) => acc + w.score * (w.weight / totalWeight), 0);

  // Subtle penalty if overnight SpO2 drops abnormally (< 94%)
  let spo2Penalty = 0;
  if (input.spo2Avg != null && input.spo2Avg > 0 && input.spo2Avg < 94) {
    spo2Penalty = Math.min(15, Math.round((94 - input.spo2Avg) * 5));
    score -= spo2Penalty;
    notes.push('low_spo2');
  }

  const finalScore = Math.round(Math.max(1, Math.min(100, score)));
  const hasBaselineComponent = hrvComponent != null || rhrComponent != null;
  const allBaselineUnestablished =
    hasBaselineComponent &&
    (hrvComponent == null || validHrv.length < 3) &&
    (rhrComponent == null || validRhr.length < 3);
  const zone: RecoveryResult['zone'] = allBaselineUnestablished
    ? 'calibrating'
    : finalScore >= 67
      ? 'green'
      : finalScore >= 34
        ? 'yellow'
        : 'red';

  return {
    score: finalScore,
    zone,
    calibrating,
    hrvComponent,
    rhrComponent,
    sleepComponent,
    hrvBaseline: rawHrvStats && lnHrvStats
      ? {
          mean: Math.round(Math.exp(lnHrvStats.mean) * 10) / 10,
          std: Math.round(rawHrvStats.std * 10) / 10,
          count: rawHrvStats.count,
        }
      : null,
    rhrBaseline: rhrStats
      ? {
          mean: Math.round(rhrStats.mean * 10) / 10,
          std: Math.round(rhrStats.std * 10) / 10,
          count: rhrStats.count,
        }
      : null,
    hrvDeltaPct,
    rhrDeltaBpm,
    spo2Penalty,
    notes,
  };
}

export type HrvTrendStatus =
  | 'balanced'
  | 'unbalanced_low'
  | 'low'
  | 'unbalanced_high'
  | 'calibrating';

export interface HrvStatusResult {
  status: HrvTrendStatus;
  /** 7-day rolling geometric mean of overnight HRV (ms). */
  rolling7dGeoMean: number | null;
  /** 60-day personal geometric baseline mean of overnight HRV (ms, MAD-Winsorized). */
  baselineGeoMean: number | null;
  /** Standardized Z-score of 7d mean ln(HRV) against 60d personal ln(HRV) baseline. */
  zScore: number | null;
  /** Signed percentage difference of 7d geometric mean vs. 60d baseline. */
  deltaPct: number | null;
  recent7dCount: number;
  baselineCount: number;
  /** Lower bound of personal balanced corridor in ms (-0.5 SD SWC in ln space). */
  balancedLowMs: number | null;
  /** Upper bound of personal balanced corridor in ms (+1.0 SD in ln space). */
  balancedHighMs: number | null;
}

/**
 * Computes 7-day rolling overnight HRV adaptation status against the personal 60-day
 * ln(rMSSD) baseline using Plews / Laursen / Buchheit Smallest Worthwhile Change (SWC = 0.5 SD):
 *   - `balanced`:        -0.5 <= z <= +1.0 (absorbs positive fitness gains without false alerts)
 *   - `unbalanced_low`:  -1.0 <= z < -0.5  (mild downward autonomic trend)
 *   - `low`:             z < -1.0          (pronounced autonomic suppression)
 *   - `unbalanced_high`: z > +1.0          (markedly elevated; monitor for parasympathetic saturation)
 *   - `calibrating`:     fewer than 3 valid nights in the 7d window or < 14 nights in 60d baseline.
 */
export function calculateHrvStatus(
  recent7dHrvValues: number[],
  baseline60dHrvValues: number[],
): HrvStatusResult {
  const valid7d = recent7dHrvValues.filter((v) => Number.isFinite(v) && v >= 5 && v <= 300);
  const valid60d = baseline60dHrvValues.filter((v) => Number.isFinite(v) && v >= 5 && v <= 300);

  const ln7dMean =
    valid7d.length > 0
      ? valid7d.reduce((sum, v) => sum + Math.log(v), 0) / valid7d.length
      : null;
  const rolling7dGeoMean = ln7dMean != null ? Math.round(Math.exp(ln7dMean) * 10) / 10 : null;

  const lnBaseStats =
    valid60d.length > 0
      ? computeStats(
          valid60d.map((v) => Math.log(v)),
          0.12,
        )
      : null;
  const baselineGeoMean = lnBaseStats ? Math.round(Math.exp(lnBaseStats.mean) * 10) / 10 : null;

  if (valid7d.length < 3 || valid60d.length < 14 || ln7dMean == null || !lnBaseStats) {
    return {
      status: 'calibrating',
      rolling7dGeoMean,
      baselineGeoMean,
      zScore: null,
      deltaPct: null,
      recent7dCount: valid7d.length,
      baselineCount: valid60d.length,
      balancedLowMs: null,
      balancedHighMs: null,
    };
  }

  const z = (ln7dMean - lnBaseStats.mean) / lnBaseStats.std;
  const exp7d = Math.exp(ln7dMean);
  const expBase = Math.exp(lnBaseStats.mean);
  const deltaPct = Math.round(((exp7d - expBase) / expBase) * 100);
  const balancedLowMs = Math.round(Math.exp(lnBaseStats.mean - 0.5 * lnBaseStats.std) * 10) / 10;
  const balancedHighMs = Math.round(Math.exp(lnBaseStats.mean + 1.0 * lnBaseStats.std) * 10) / 10;

  let status: HrvTrendStatus;
  if (z < -1.0) status = 'low';
  else if (z < -0.5) status = 'unbalanced_low';
  else if (z > 1.0) status = 'unbalanced_high';
  else status = 'balanced';

  return {
    status,
    rolling7dGeoMean,
    baselineGeoMean,
    zScore: Math.round(z * 100) / 100,
    deltaPct,
    recent7dCount: valid7d.length,
    baselineCount: valid60d.length,
    balancedLowMs,
    balancedHighMs,
  };
}
