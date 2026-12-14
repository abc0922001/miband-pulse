import { Footprints } from 'lucide-react';
import { memo, useState } from 'react';
import { copy, type Lang } from '../../lib/i18n';
import type { DailyOverview } from '../../lib/types';
import { HeartRateLineChart } from '../charts/HeartRateLineChart';
import { InfoTip } from '../InfoTip';
import { Card } from '../ui';

interface HeartRateCardProps {
  lang: Lang;
  data: DailyOverview;
}

export const HeartRateCard = memo(function HeartRateCard({ lang, data }: HeartRateCardProps) {
  const t = copy[lang];
  const [showStepsOverlay, setShowStepsOverlay] = useState(true);

  const totalZoneMin =
    data.strain.zones.zone1 +
    data.strain.zones.zone2 +
    data.strain.zones.zone3 +
    data.strain.zones.zone4 +
    data.strain.zones.zone5;

  return (
    <Card className="flex h-full flex-col justify-between">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
            <span>{t.hrCurve}</span>
            <InfoTip text={t.tipHrCurve} align="left" />
          </h3>
          <div className="flex items-center gap-2.5 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            <span className="hidden md:inline">
              {t.peakHr}:{' '}
              <strong className="text-zinc-800 dark:text-zinc-200">
                {data.strain.peakBpm != null ? `${data.strain.peakBpm} bpm` : '—'}
              </strong>
            </span>
            <span className="hidden md:inline">
              {t.avgHr}:{' '}
              <strong className="text-zinc-800 dark:text-zinc-200">
                {data.strain.avgBpm != null ? `${data.strain.avgBpm} bpm` : '—'}
              </strong>
            </span>
            <span>
              {t.rawTrimp}:{' '}
              <strong className="text-zinc-800 dark:text-zinc-200">{data.strain.rawTrimp}</strong>
            </span>
            {(data.hourlyStepsSeries?.length ?? 0) > 0 && (
              <button
                type="button"
                aria-pressed={showStepsOverlay}
                onClick={() => setShowStepsOverlay((v) => !v)}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                  showStepsOverlay
                    ? 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-500 hover:text-zinc-800 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <Footprints className="h-2.5 w-2.5 shrink-0" />
                <span>{t.stepsOverlayLabel}</span>
              </button>
            )}
          </div>
        </div>
        <div className="mt-2">
          <HeartRateLineChart
            series={data.heartRateSeries}
            hourlySteps={data.hourlyStepsSeries}
            showSteps={showStepsOverlay}
            stepsUnitLabel={t.stepsPerHourUnit}
          />
        </div>
      </div>
      <div>
        <div className="mt-2 flex gap-4 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 md:hidden">
          <span>
            {t.peakHr}:{' '}
            <strong className="text-zinc-800 dark:text-zinc-200">
              {data.strain.peakBpm != null ? `${data.strain.peakBpm} bpm` : '—'}
            </strong>
          </span>
          <span>
            {t.avgHr}:{' '}
            <strong className="text-zinc-800 dark:text-zinc-200">
              {data.strain.avgBpm != null ? `${data.strain.avgBpm} bpm` : '—'}
            </strong>
          </span>
        </div>
        {totalZoneMin > 0 && (
          <div className="mt-3 grid grid-cols-5 gap-1.5 text-center">
            {[
              { z: 'Z1', m: data.strain.zones.zone1, c: 'text-zinc-600 dark:text-zinc-300' },
              { z: 'Z2', m: data.strain.zones.zone2, c: 'text-sky-600 dark:text-sky-400' },
              { z: 'Z3', m: data.strain.zones.zone3, c: 'text-emerald-600 dark:text-emerald-400' },
              { z: 'Z4', m: data.strain.zones.zone4, c: 'text-amber-600 dark:text-amber-400' },
              { z: 'Z5', m: data.strain.zones.zone5, c: 'text-rose-600 dark:text-rose-400' },
            ].map((item) => (
              <div key={item.z} className="rounded-lg bg-zinc-100/90 py-1.5 dark:bg-zinc-950/70">
                <div className={`text-[10px] font-bold ${item.c}`}>{item.z}</div>
                <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  {item.m}m
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
});
