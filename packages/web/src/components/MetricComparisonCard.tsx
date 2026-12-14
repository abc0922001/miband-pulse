import { memo } from 'react';
import {
  Activity,
  BarChart2,
  Brain,
  Flame,
  Footprints,
  Heart,
  HeartPulse,
  Moon,
  Wind,
  Zap,
} from 'lucide-react';
import { copy, formatMinutes, Lang } from '../lib/i18n';
import {
  ComparisonMetricKey,
  ComparisonMetricRow,
  ComparisonSentiment,
  ComparisonWindowStat,
  PeriodComparisonResult,
} from '../lib/types';
import { InfoTip } from './InfoTip';

interface MetricComparisonCardProps {
  lang: Lang;
  comparison: PeriodComparisonResult | null | undefined;
  loading?: boolean;
}

const RECOVERY_GROUP_KEYS = new Set<ComparisonMetricKey>([
  'recovery',
  'hrv',
  'rhr',
  'sleep',
  'spo2',
]);

function formatMetricValue(key: ComparisonMetricKey, val: number): string {
  switch (key) {
    case 'recovery':
    case 'strain':
      return `${Math.round(val)}%`;
    case 'hrv':
      return `${val.toFixed(1)}`;
    case 'rhr':
      return Number.isInteger(val) ? `${val}` : val.toFixed(1);
    case 'sleep':
      return formatMinutes(val);
    case 'spo2':
      return `${val.toFixed(1)}%`;
    case 'steps':
    case 'activeCalories':
      return Math.round(val).toLocaleString();
    case 'stress':
      return `${Math.round(val)}`;
  }
}

function formatMetricDelta(key: ComparisonMetricKey, delta: number): string {
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  const abs = Math.abs(delta);
  switch (key) {
    case 'recovery':
    case 'strain':
      return `${sign}${Math.round(abs)}%`;
    case 'hrv':
    case 'rhr':
      return `${sign}${Number.isInteger(abs) ? abs : abs.toFixed(1)}`;
    case 'sleep': {
      const mins = Math.round(abs);
      if (mins >= 60) {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return m > 0 ? `${sign}${h}h${m}m` : `${sign}${h}h`;
      }
      return `${sign}${mins}m`;
    }
    case 'spo2':
      return `${sign}${abs.toFixed(1)}%`;
    case 'steps':
    case 'activeCalories':
      return `${sign}${Math.round(abs).toLocaleString()}`;
    case 'stress':
      return `${sign}${Math.round(abs)}`;
  }
}

function deltaPillClass(sentiment: ComparisonSentiment): string {
  if (sentiment === 'positive') {
    return 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400';
  }
  if (sentiment === 'negative') {
    return 'bg-amber-500/12 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400';
  }
  return 'bg-zinc-200/75 text-zinc-500 dark:bg-zinc-800/90 dark:text-zinc-400';
}

function metricUnitSuffix(key: ComparisonMetricKey): string {
  switch (key) {
    case 'hrv':
      return 'ms';
    case 'rhr':
      return 'bpm';
    case 'activeCalories':
      return 'kcal';
    default:
      return '';
  }
}

function renderMetricIcon(key: ComparisonMetricKey) {
  switch (key) {
    case 'recovery':
      return <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />;
    case 'hrv':
      return <HeartPulse className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />;
    case 'rhr':
      return <Heart className="h-3.5 w-3.5 shrink-0 text-rose-500 dark:text-rose-400" />;
    case 'sleep':
      return <Moon className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />;
    case 'spo2':
      return <Wind className="h-3.5 w-3.5 shrink-0 text-sky-500 dark:text-sky-400" />;
    case 'steps':
      return <Footprints className="h-3.5 w-3.5 shrink-0 text-amber-500 dark:text-amber-400" />;
    case 'activeCalories':
      return <Flame className="h-3.5 w-3.5 shrink-0 text-amber-500 dark:text-amber-400" />;
    case 'strain':
      return <Zap className="h-3.5 w-3.5 shrink-0 text-cyan-500 dark:text-cyan-400" />;
    case 'stress':
      return <Brain className="h-3.5 w-3.5 shrink-0 text-sky-500 dark:text-sky-400" />;
  }
}

function renderWindowCell(key: ComparisonMetricKey, stat: ComparisonWindowStat) {
  if (stat.count === 0 || stat.avg == null) {
    return <span className="text-zinc-400 dark:text-zinc-600">—</span>;
  }
  return (
    <div className="inline-flex flex-col items-end gap-0.5 leading-none">
      <span className="text-[11px] text-zinc-600 dark:text-zinc-400">
        {formatMetricValue(key, stat.avg)}
      </span>
      {stat.delta != null && (
        <span
          className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${deltaPillClass(stat.sentiment)}`}
        >
          {formatMetricDelta(key, stat.delta)}
        </span>
      )}
    </div>
  );
}

export const MetricComparisonCard = memo(function MetricComparisonCard({
  lang,
  comparison,
  loading = false,
}: MetricComparisonCardProps) {
  const t = copy[lang];

  const metricLabelMap: Record<ComparisonMetricKey, string> = {
    recovery: t.comparisonMetricRecovery,
    hrv: t.comparisonMetricHrv,
    rhr: t.comparisonMetricRhr,
    sleep: t.comparisonMetricSleep,
    spo2: t.comparisonMetricSpo2,
    steps: t.comparisonMetricSteps,
    activeCalories: t.comparisonMetricActiveBurn,
    strain: t.comparisonMetricStrain,
    stress: t.comparisonMetricStress,
  };

  if (loading && !comparison) {
    return (
      <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5 lg:col-span-2">
        <div className="h-44 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800/50" />
      </div>
    );
  }

  if (!comparison || (comparison.rows.length === 0 && comparison.excludedMetrics.length === 0)) {
    return null;
  }

  const recoveryRows = comparison.rows.filter((r) => RECOVERY_GROUP_KEYS.has(r.key));
  const activityRows = comparison.rows.filter((r) => !RECOVERY_GROUP_KEYS.has(r.key));
  const groups: Array<{ id: string; title: string; rows: ComparisonMetricRow[] }> = [];
  if (recoveryRows.length > 0) {
    groups.push({ id: 'recovery', title: t.comparisonGroupRecovery, rows: recoveryRows });
  }
  if (activityRows.length > 0) {
    groups.push({ id: 'activity', title: t.comparisonGroupActivity, rows: activityRows });
  }

  const excludedNames = comparison.excludedMetrics.map((k) => metricLabelMap[k]).join(
    lang === 'en' ? ', ' : '、',
  );

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <BarChart2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{t.comparisonTitle}</span>
          <InfoTip text={t.tipComparison} align="left" />
        </h3>
        <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
          {comparison.targetDate}
        </span>
      </div>

      {groups.length > 0 && (
        <div
          className={`mt-3 grid grid-cols-1 gap-3 ${groups.length > 1 ? 'lg:grid-cols-2' : ''}`}
        >
          {groups.map((group) => (
            <div
              key={group.id}
              className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2.5 dark:border-white/8 dark:bg-zinc-950/55 sm:px-3.5"
            >
              <table className="w-full border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-zinc-200/80 text-[11px] text-zinc-500 dark:border-white/10 dark:text-zinc-400">
                    <th className="pb-2 pr-2 text-left font-semibold whitespace-nowrap text-zinc-700 dark:text-zinc-300">
                      {group.title}
                    </th>
                    <th className="px-1.5 pb-2 text-right font-medium whitespace-nowrap">
                      {t.comparisonColToday}
                    </th>
                    <th className="px-1.5 pb-2 text-right font-medium whitespace-nowrap">
                      <span>{t.comparisonCol7d}</span>
                      {comparison.days7d > 0 && (
                        <span className="ml-0.5 hidden text-[10px] font-normal text-zinc-400 dark:text-zinc-500 sm:inline">
                          ({comparison.days7d}d)
                        </span>
                      )}
                    </th>
                    <th className="pb-2 pl-1.5 text-right font-medium whitespace-nowrap">
                      <span>{t.comparisonCol30d}</span>
                      {comparison.days30d > 0 && (
                        <span className="ml-0.5 hidden text-[10px] font-normal text-zinc-400 dark:text-zinc-500 sm:inline">
                          ({comparison.days30d}d)
                        </span>
                      )}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/60 dark:divide-white/6">
                  {group.rows.map((row) => {
                    const unit = metricUnitSuffix(row.key);
                    return (
                      <tr key={row.key}>
                        <td className="py-2 pr-2 font-medium whitespace-nowrap text-zinc-700 dark:text-zinc-200">
                          <div className="flex items-center gap-1.5">
                            {renderMetricIcon(row.key)}
                            <span>{metricLabelMap[row.key]}</span>
                            {unit && (
                              <span className="hidden text-[10px] font-normal text-zinc-400 dark:text-zinc-500 sm:inline">
                                ({unit})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-1.5 py-2 text-right font-semibold whitespace-nowrap text-zinc-900 dark:text-zinc-50">
                          {formatMetricValue(row.key, row.todayValue)}
                        </td>
                        <td className="px-1.5 py-2 text-right whitespace-nowrap">
                          {renderWindowCell(row.key, row.w7)}
                        </td>
                        <td className="py-2 pl-1.5 text-right whitespace-nowrap">
                          {renderWindowCell(row.key, row.w30)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {comparison.excludedMetrics.length > 0 && (
        <p className="mt-2.5 border-t border-zinc-200/70 pt-2 text-[11px] leading-relaxed text-zinc-500 dark:border-white/8 dark:text-zinc-400">
          {t.comparisonExcludedFooter.replace('{metrics}', excludedNames)}
        </p>
      )}
    </div>
  );
});
