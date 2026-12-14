import { Brain } from 'lucide-react';
import { memo } from 'react';
import { copy, formatMinutes, type Lang } from '../../lib/i18n';
import type { StressAnalysisResult } from '../../lib/types';
import { StressLineChart } from '../charts/StressLineChart';
import { InfoTip } from '../InfoTip';
import { Card } from '../ui';

interface DaytimeStressCardProps {
  lang: Lang;
  stress: StressAnalysisResult;
  stressSeries?: Array<{ ts: number; value: number }>;
}

export const DaytimeStressCard = memo(function DaytimeStressCard({
  lang,
  stress: st,
  stressSeries,
}: DaytimeStressCardProps) {
  const t = copy[lang];

  const balanceCls =
    st.balanceStatus === 'restorative'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
      : st.balanceStatus === 'strained'
        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
        : 'bg-sky-500/15 text-sky-700 dark:text-sky-300';
  const balanceText =
    st.balanceStatus === 'restorative'
      ? t.stressBalanceRestorative
      : st.balanceStatus === 'strained'
        ? t.stressBalanceStrained
        : t.stressBalanceBalanced;

  const zoneSegs = [
    {
      key: 'relaxed',
      label: t.stressRelaxed,
      pct: st.zonesPct.relaxed,
      min: st.zonesMin.relaxed,
      barCls: 'bg-emerald-500 dark:bg-emerald-400',
      dotCls: 'bg-emerald-500 dark:bg-emerald-400',
    },
    {
      key: 'normal',
      label: t.stressNormal,
      pct: st.zonesPct.normal,
      min: st.zonesMin.normal,
      barCls: 'bg-sky-500 dark:bg-sky-400',
      dotCls: 'bg-sky-500 dark:bg-sky-400',
    },
    {
      key: 'moderate',
      label: t.stressModerate,
      pct: st.zonesPct.moderate,
      min: st.zonesMin.moderate,
      barCls: 'bg-amber-500 dark:bg-amber-400',
      dotCls: 'bg-amber-500 dark:bg-amber-400',
    },
    {
      key: 'high',
      label: t.stressHigh,
      pct: st.zonesPct.high,
      min: st.zonesMin.high,
      barCls: 'bg-rose-500 dark:bg-rose-400',
      dotCls: 'bg-rose-500 dark:bg-rose-400',
    },
  ];

  return (
    <Card className="flex h-full flex-col justify-between">
      <div>
        <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              <Brain className="h-3.5 w-3.5 shrink-0 text-sky-500 dark:text-sky-400" />
              <span>{t.daytimeStressTitle}</span>
              <InfoTip text={t.tipDaytimeStress} align="left" />
            </h3>
            {st.balanceStatus && (
              <span
                className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${balanceCls}`}
              >
                {balanceText}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            <span>
              {t.stressAvgLabel}:{' '}
              <strong className="text-zinc-800 dark:text-zinc-200">
                {st.avg != null ? st.avg : '—'}
              </strong>
            </span>
            <span className="hidden sm:inline">
              {t.stressPeakLabel}:{' '}
              <strong className="text-zinc-800 dark:text-zinc-200">
                {st.max != null ? st.max : '—'}
              </strong>
            </span>
            {st.balanceScore != null && (
              <span>
                {t.stressBalanceLabel}:{' '}
                <strong className="text-sky-600 dark:text-sky-400">{st.balanceScore}</strong>
              </span>
            )}
          </div>
        </div>

        {(stressSeries?.length ?? 0) > 0 && (
          <div className="mt-2">
            <StressLineChart
              series={stressSeries ?? []}
              levelLabels={{
                relaxed: t.stressRelaxed,
                normal: t.stressNormal,
                moderate: t.stressModerate,
                high: t.stressHigh,
              }}
            />
          </div>
        )}
      </div>

      <div>
        <div className="mt-2.5 flex h-2.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          {zoneSegs.map((seg) =>
            seg.pct > 0 ? (
              <div key={seg.key} className={seg.barCls} style={{ width: `${seg.pct}%` }} />
            ) : null,
          )}
        </div>

        <div className="mt-2.5 grid grid-cols-4 gap-2 text-center">
          {zoneSegs.map((seg) => (
            <div key={seg.key} className="rounded-xl bg-zinc-100/90 px-1 py-2 dark:bg-zinc-950/70">
              <div className="flex items-center justify-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${seg.dotCls}`} />
                <span className="truncate">{seg.label}</span>
              </div>
              <div className="mt-0.5 text-xs font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {seg.pct}%
              </div>
              <div className="text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {formatMinutes(seg.min)}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 sm:hidden">
          <span>
            {t.stressPeakLabel}:{' '}
            <strong className="text-zinc-800 dark:text-zinc-200">
              {st.max != null ? st.max : '—'}
            </strong>
          </span>
          <span>
            {t.stressHighTimeLabel}:{' '}
            <strong className="text-zinc-800 dark:text-zinc-200">
              {formatMinutes(st.highStressMin)}
            </strong>
          </span>
        </div>
      </div>
    </Card>
  );
});
