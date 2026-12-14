import { Moon } from 'lucide-react';
import { memo } from 'react';
import { copy, formatMinutes, type Lang } from '../../lib/i18n';
import type { SleepAnalysisResult } from '../../lib/types';
import { InfoTip } from '../InfoTip';
import { Card } from '../ui';

interface SleepStagesCardProps {
  lang: Lang;
  sleep: SleepAnalysisResult;
  onGoSettings: () => void;
}

type DepthTile = {
  key: string;
  label: string;
  value: string;
  sub: string | null;
  tip?: string;
  tone: 'neutral' | 'emerald' | 'amber' | 'rose';
};

const TONE_CLS: Record<DepthTile['tone'], string> = {
  neutral: 'text-zinc-900 dark:text-zinc-100',
  emerald: 'text-emerald-600 dark:text-emerald-400',
  amber: 'text-amber-600 dark:text-amber-400',
  rose: 'text-rose-600 dark:text-rose-400',
};

export const SleepStagesCard = memo(function SleepStagesCard({
  lang,
  sleep,
  onGoSettings,
}: SleepStagesCardProps) {
  const t = copy[lang];

  const totalStageMin = sleep.deepMin + sleep.remMin + sleep.lightMin + sleep.awakeMin;

  const tiles: DepthTile[] = [];
  if (sleep.sleepLatencyMin != null) {
    tiles.push({
      key: 'sol',
      label: t.sleepLatencyLabel,
      value: formatMinutes(sleep.sleepLatencyMin),
      sub: null,
      tone: sleep.sleepLatencyMin > 30 ? 'amber' : 'neutral',
    });
  }
  if (sleep.awakeningsCount != null) {
    tiles.push({
      key: 'waso',
      label: t.awakeningsLabel,
      value: t.awakeningsValue.replace('{n}', String(sleep.awakeningsCount)),
      sub: null,
      tone: sleep.awakeningsCount >= 4 ? 'amber' : 'neutral',
    });
  }
  if (sleep.regularity != null) {
    const reg = sleep.regularity;
    const statusLabel =
      reg.status === 'consistent'
        ? t.regularityConsistent
        : reg.status === 'moderate'
          ? t.regularityModerate
          : t.regularityIrregular;
    tiles.push({
      key: 'reg',
      label: t.sleepRegularityLabel,
      value: `±${reg.avgStdMin}m`,
      sub:
        reg.socialJetlagMin != null && reg.socialJetlagMin >= 30
          ? t.socialJetlagShort.replace('{m}', String(reg.socialJetlagMin))
          : statusLabel,
      tip: t.tipSleepRegularityDetail
        .replace('{days}', String(reg.sampleDays))
        .replace('{score}', String(reg.score))
        .replace('{bed}', String(reg.bedtimeStdMin))
        .replace('{wake}', String(reg.wakeTimeStdMin)),
      tone: reg.status === 'consistent' ? 'emerald' : reg.status === 'moderate' ? 'amber' : 'rose',
    });
  }
  if (sleep.breathRate != null || sleep.breathQuality != null) {
    const br = sleep.breathRate;
    const bq = sleep.breathQuality;
    const bs = sleep.breathStatus;
    const statusWord =
      bs === 'elevated'
        ? t.breathStatusElevated
        : bs === 'low'
          ? t.breathStatusLow
          : bs === 'watch'
            ? t.breathStatusWatch
            : null;
    tiles.push({
      key: 'breath',
      label: t.breathRateLabel,
      value: br != null ? `${br} ${t.breathUnit}` : `${bq}/100`,
      sub:
        statusWord ??
        (br != null && bq != null ? t.breathQualityShort.replace('{q}', String(bq)) : null),
      tip: t.tipBreathDetail,
      tone: bs === 'elevated' || bs === 'low' ? 'rose' : bs === 'watch' ? 'amber' : 'neutral',
    });
  }
  if (sleep.hrDip != null) {
    const dip = sleep.hrDip;
    const dipSub =
      dip.status === 'early'
        ? t.hrDipEarly
        : dip.status === 'mid'
          ? t.hrDipMid
          : t.hrDipLate;
    tiles.push({
      key: 'hr_dip',
      label: t.hrDipLabel,
      value: `${dip.nadirBpm} bpm`,
      sub: dipSub,
      tip: t.tipHrDipDetail
        .replace('{pct}', String(dip.nadirPct))
        .replace('{bpm}', String(dip.nadirBpm)),
      tone: dip.status === 'early' ? 'emerald' : dip.status === 'late' ? 'amber' : 'neutral',
    });
  }

  const gridCls =
    tiles.length === 1
      ? 'grid-cols-1'
      : tiles.length === 3 || tiles.length === 5
        ? 'grid-cols-2 sm:grid-cols-3'
        : 'grid-cols-2';

  return (
    <Card className="flex h-full flex-col justify-between">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <Moon className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
          {t.sleepStages}
        </h3>
        <div className="flex items-center gap-2 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
          <span>
            {t.sleepNeed}: {formatMinutes(sleep.sleepNeedMin)}
          </span>
          {sleep.baseSleepNeedMin != null && sleep.baseSleepNeedMin !== sleep.sleepNeedMin && (
            <button
              type="button"
              onClick={onGoSettings}
              className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-600 transition hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
            >
              {t.sleepGoalTag} {formatMinutes(sleep.baseSleepNeedMin)}
            </button>
          )}
        </div>
      </div>

      {sleep.durationMin > 0 ? (
        <>
          <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            {[
              { min: sleep.deepMin, cls: 'bg-indigo-500' },
              { min: sleep.remMin, cls: 'bg-purple-500 dark:bg-purple-400' },
              { min: sleep.lightMin, cls: 'bg-sky-500/80 dark:bg-sky-400/80' },
              { min: sleep.awakeMin, cls: 'bg-amber-500/80 dark:bg-amber-400/80' },
            ].map((seg, i) => {
              const pct = totalStageMin > 0 ? (seg.min / totalStageMin) * 100 : 0;
              return pct > 0 ? (
                <div key={i} className={seg.cls} style={{ width: `${pct}%` }} />
              ) : null;
            })}
          </div>
          <div className="mt-3 grid grid-cols-4 gap-2 text-center">
            {[
              { label: t.deep, min: sleep.deepMin, dot: 'bg-indigo-500' },
              { label: t.rem, min: sleep.remMin, dot: 'bg-purple-500 dark:bg-purple-400' },
              { label: t.light, min: sleep.lightMin, dot: 'bg-sky-500 dark:bg-sky-400' },
              { label: t.awake, min: sleep.awakeMin, dot: 'bg-amber-500 dark:bg-amber-400' },
            ].map((item) => (
              <div key={item.label} className="rounded-xl bg-zinc-100/90 py-2 dark:bg-zinc-950/70">
                <div className="flex items-center justify-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span className={`h-1.5 w-1.5 rounded-full ${item.dot}`} />
                  {item.label}
                </div>
                <div className="mt-0.5 text-xs font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {formatMinutes(item.min)}
                </div>
              </div>
            ))}
          </div>
          <div className="mt-2.5 flex justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            <span>
              {t.efficiency}: {sleep.efficiency}%
            </span>
            <span>
              {t.deepRemLabel}: {sleep.restorativePct}%
            </span>
          </div>
          {tiles.length > 0 && (
            <div
              className={`mt-3 grid gap-2 border-t border-zinc-200/70 pt-3 dark:border-white/8 ${gridCls}`}
            >
              {tiles.map((tile, idx) => (
                <div
                  key={tile.key}
                  className={`min-w-0 rounded-xl bg-zinc-100/80 px-2.5 py-2 dark:bg-zinc-950/65 ${
                    tiles.length % 2 === 1 && tiles.length > 1 && idx === tiles.length - 1
                      ? 'col-span-2 sm:col-span-1'
                      : ''
                  }`}
                >
                  <div className="flex items-center gap-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                    <span className="truncate">{tile.label}</span>
                    {tile.tip && <InfoTip text={tile.tip} align="right" />}
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 tabular-nums">
                    <span
                      className={`shrink-0 whitespace-nowrap text-xs font-semibold ${TONE_CLS[tile.tone]}`}
                    >
                      {tile.value}
                    </span>
                    {tile.sub && (
                      <span className="whitespace-nowrap text-[10px] text-zinc-500 dark:text-zinc-400">
                        {tile.sub}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="mt-3 text-xs text-zinc-500">{t.noDataDay}</p>
      )}
    </Card>
  );
});
