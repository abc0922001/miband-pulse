function shiftIsoDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export type ComparisonMetricKey =
  | 'recovery'
  | 'hrv'
  | 'rhr'
  | 'sleep'
  | 'spo2'
  | 'steps'
  | 'activeCalories'
  | 'strain'
  | 'stress';

export type ComparisonSentiment = 'positive' | 'negative' | 'neutral';

export interface ComparisonWindowStat {
  avg: number | null;
  delta: number | null;
  count: number;
  sentiment: ComparisonSentiment;
}

export interface ComparisonMetricRow {
  key: ComparisonMetricKey;
  todayValue: number;
  w7: ComparisonWindowStat;
  w30: ComparisonWindowStat;
}

export interface PeriodComparisonResult {
  targetDate: string;
  isTargetToday: boolean;
  /** Number of prior calendar days with any metric data in [D-7 .. D-1]. */
  days7d: number;
  /** Number of prior calendar days with any metric data in [D-30 .. D-1]. */
  days30d: number;
  rows: ComparisonMetricRow[];
  excludedMetrics: ComparisonMetricKey[];
}

export interface ComparisonDailyPoint {
  date: string;
  recoveryScore: number | null;
  hrvMs: number | null;
  restingHrBpm: number | null;
  sleepDurationMin: number;
  spo2Avg?: number | null;
  steps: number;
  activeCalories: number;
  strainPct: number;
  rawTrimp?: number;
  stressAvg?: number | null;
}

export interface PeriodComparisonInput {
  targetDate: string;
  isTargetToday: boolean;
  dailyPoints: ComparisonDailyPoint[];
}

type Polarity = 'higher_better' | 'lower_better' | 'cumulative';

interface MetricSpec {
  key: ComparisonMetricKey;
  polarity: Polarity;
  deadband: number;
  decimals: 0 | 1;
  geometric?: boolean;
  optionalUnlessHistorical?: boolean;
  extract: (p: ComparisonDailyPoint) => number | null;
}

const METRIC_SPECS: readonly MetricSpec[] = [
  {
    key: 'recovery',
    polarity: 'higher_better',
    deadband: 2,
    decimals: 0,
    extract: (p) =>
      p.recoveryScore != null && Number.isFinite(p.recoveryScore) ? p.recoveryScore : null,
  },
  {
    key: 'hrv',
    polarity: 'higher_better',
    deadband: 1.0,
    decimals: 1,
    geometric: true,
    extract: (p) =>
      p.hrvMs != null && Number.isFinite(p.hrvMs) && p.hrvMs >= 5 && p.hrvMs <= 300
        ? p.hrvMs
        : null,
  },
  {
    key: 'rhr',
    polarity: 'lower_better',
    deadband: 1.0,
    decimals: 1,
    extract: (p) =>
      p.restingHrBpm != null &&
      Number.isFinite(p.restingHrBpm) &&
      p.restingHrBpm >= 30 &&
      p.restingHrBpm <= 130
        ? p.restingHrBpm
        : null,
  },
  {
    key: 'sleep',
    polarity: 'higher_better',
    deadband: 10,
    decimals: 0,
    extract: (p) =>
      Number.isFinite(p.sleepDurationMin) && p.sleepDurationMin > 0 ? p.sleepDurationMin : null,
  },
  {
    key: 'spo2',
    polarity: 'higher_better',
    deadband: 0.5,
    decimals: 1,
    extract: (p) =>
      p.spo2Avg != null && Number.isFinite(p.spo2Avg) && p.spo2Avg >= 70 && p.spo2Avg <= 100
        ? p.spo2Avg
        : null,
  },
  {
    key: 'steps',
    polarity: 'cumulative',
    deadband: 300,
    decimals: 0,
    extract: (p) => (Number.isFinite(p.steps) && p.steps > 0 ? p.steps : null),
  },
  {
    key: 'activeCalories',
    polarity: 'cumulative',
    deadband: 30,
    decimals: 0,
    extract: (p) =>
      Number.isFinite(p.activeCalories) && p.activeCalories > 0 ? p.activeCalories : null,
  },
  {
    key: 'strain',
    polarity: 'cumulative',
    deadband: 3,
    decimals: 0,
    extract: (p) => {
      if (!Number.isFinite(p.strainPct)) return null;
      if (p.strainPct > 0) return p.strainPct;
      if (p.rawTrimp != null && p.rawTrimp > 0) return p.strainPct;
      return null;
    },
  },
  {
    key: 'stress',
    polarity: 'lower_better',
    deadband: 2,
    decimals: 0,
    optionalUnlessHistorical: true,
    extract: (p) =>
      p.stressAvg != null && Number.isFinite(p.stressAvg) && p.stressAvg >= 1 && p.stressAvg <= 100
        ? p.stressAvg
        : null,
  },
];

function roundTo(val: number, decimals: 0 | 1): number {
  return decimals === 1 ? Math.round(val * 10) / 10 : Math.round(val);
}

function averageValues(values: number[], geometric?: boolean): number | null {
  if (values.length === 0) return null;
  if (geometric) {
    const pos = values.filter((v) => v > 0);
    if (pos.length === 0) return null;
    const lnMean = pos.reduce((sum, v) => sum + Math.log(v), 0) / pos.length;
    return Math.exp(lnMean);
  }
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function classifySentiment(
  delta: number,
  polarity: Polarity,
  deadband: number,
  isTargetToday: boolean,
): ComparisonSentiment {
  if (Math.abs(delta) < deadband) return 'neutral';
  if (polarity === 'higher_better') {
    return delta > 0 ? 'positive' : 'negative';
  }
  if (polarity === 'lower_better') {
    return delta < 0 ? 'positive' : 'negative';
  }
  // Cumulative daily metrics (Steps, Active Burn, Strain):
  // Never penalize an in-progress day (e.g., 9 AM) for being below full-day historical averages.
  if (delta > 0) return 'positive';
  return isTargetToday ? 'neutral' : 'negative';
}

function buildWindowStat(
  todayVal: number,
  priorValues: number[],
  spec: MetricSpec,
  isTargetToday: boolean,
): ComparisonWindowStat {
  const rawAvg = averageValues(priorValues, spec.geometric);
  if (rawAvg == null) {
    return { avg: null, delta: null, count: 0, sentiment: 'neutral' };
  }
  const avg = roundTo(rawAvg, spec.decimals);
  const delta = roundTo(todayVal - avg, spec.decimals);
  const sentiment = classifySentiment(delta, spec.polarity, spec.deadband, isTargetToday);
  return {
    avg,
    delta,
    count: priorValues.length,
    sentiment,
  };
}

/**
 * Computes a leakage-free "Target Day vs. Prior 7D Avg vs. Prior 30D Avg" comparison table.
 *
 * Baseline windows strictly exclude `targetDate` itself:
 *  - 7D window: `[targetDate - 7 .. targetDate - 1]`
 *  - 30D window: `[targetDate - 30 .. targetDate - 1]`
 */
export function computePeriodComparison(input: PeriodComparisonInput): PeriodComparisonResult {
  const { targetDate, isTargetToday, dailyPoints } = input;
  const byDate = new Map<string, ComparisonDailyPoint>();
  for (const pt of dailyPoints) {
    if (pt.date) byDate.set(pt.date, pt);
  }

  const targetPoint = byDate.get(targetDate) ?? null;
  const start7d = shiftIsoDate(targetDate, -7);
  const start30d = shiftIsoDate(targetDate, -30);
  const endPrior = shiftIsoDate(targetDate, -1);

  const prior7dPoints: ComparisonDailyPoint[] = [];
  const prior30dPoints: ComparisonDailyPoint[] = [];

  for (const pt of byDate.values()) {
    if (pt.date >= start30d && pt.date <= endPrior) {
      prior30dPoints.push(pt);
      if (pt.date >= start7d) {
        prior7dPoints.push(pt);
      }
    }
  }

  const rows: ComparisonMetricRow[] = [];
  const excludedMetrics: ComparisonMetricKey[] = [];
  const activeDates7d = new Set<string>();
  const activeDates30d = new Set<string>();

  for (const spec of METRIC_SPECS) {
    const vals7d: number[] = [];
    const vals30d: number[] = [];

    for (const pt of prior7dPoints) {
      const v = spec.extract(pt);
      if (v != null) {
        vals7d.push(v);
        activeDates7d.add(pt.date);
      }
    }
    for (const pt of prior30dPoints) {
      const v = spec.extract(pt);
      if (v != null) {
        vals30d.push(v);
        activeDates30d.add(pt.date);
      }
    }

    const rawToday = targetPoint ? spec.extract(targetPoint) : null;
    if (rawToday == null) {
      if (!spec.optionalUnlessHistorical || vals30d.length > 0) {
        excludedMetrics.push(spec.key);
      }
      continue;
    }

    const todayValue = roundTo(rawToday, spec.decimals);
    rows.push({
      key: spec.key,
      todayValue,
      w7: buildWindowStat(todayValue, vals7d, spec, isTargetToday),
      w30: buildWindowStat(todayValue, vals30d, spec, isTargetToday),
    });
  }

  return {
    targetDate,
    isTargetToday,
    days7d: activeDates7d.size,
    days30d: activeDates30d.size,
    rows,
    excludedMetrics,
  };
}
