import { ChevronRight, Plane, ShieldAlert, ShieldCheck } from 'lucide-react';
import { memo } from 'react';
import { getDemoHealthAlertDate, getDemoTravelDate, IS_DEMO_MODE } from '../../lib/demoMode';
import { formatUtcOffsetShort } from '../../lib/format';
import { copy, type Lang } from '../../lib/i18n';
import type {
  DailyOverview,
  HealthMonitorReasonCode,
  HealthMonitorSignal,
} from '../../lib/types';
import { InfoTip } from '../InfoTip';

interface TravelAndHealthBannersProps {
  lang: Lang;
  data: DailyOverview | null;
  todayDate: string;
  isToday: boolean;
  onSelectDate: (isoDate: string) => void;
  onGoToday: () => void;
}

export const TravelAndHealthBanners = memo(function TravelAndHealthBanners({
  lang,
  data,
  todayDate,
  isToday,
  onSelectDate,
  onGoToday,
}: TravelAndHealthBannersProps) {
  const t = copy[lang];

  const healthReasonMap: Record<HealthMonitorReasonCode, string> = {
    rhr_hrv_strain: t.healthReasonRhrHrv,
    low_spo2: t.healthReasonLowSpo2,
    rhr_spike: t.healthReasonRhrSpike,
    hrv_drop: t.healthReasonHrvDrop,
    breath_rate_elevated: t.healthReasonBreathElevated,
  };

  const formatHealthSignalChip = (sig: HealthMonitorSignal): { label: string; detail: string } => {
    switch (sig.key) {
      case 'rhr': {
        const deltaStr = sig.delta != null ? ` (${sig.delta > 0 ? '+' : ''}${sig.delta})` : '';
        return { label: t.healthSignalRhr, detail: `${sig.value ?? '—'} bpm${deltaStr}` };
      }
      case 'hrv': {
        const deltaStr = sig.delta != null ? ` (${sig.delta > 0 ? '+' : ''}${sig.delta}%)` : '';
        return { label: t.healthSignalHrv, detail: `${sig.value ?? '—'} ms${deltaStr}` };
      }
      case 'spo2':
        return { label: t.healthSignalSpo2, detail: `${sig.value ?? '—'}%` };
      case 'breath_rate': {
        const deltaStr = sig.delta != null ? ` (${sig.delta > 0 ? '+' : ''}${sig.delta})` : '';
        return {
          label: t.healthSignalBreath,
          detail: `${sig.value ?? '—'} ${t.breathUnit}${deltaStr}`,
        };
      }
    }
  };

  return (
    <>
      {data?.travelStatus?.active &&
        data.travelStatus.originOffsetMin != null &&
        data.travelStatus.currentOffsetMin != null &&
        data.travelStatus.circadianShiftHours != null &&
        data.travelStatus.direction != null &&
        data.travelStatus.daysSinceArrival != null &&
        data.travelStatus.estimatedAdaptationDays != null && (
          <div className="rounded-2xl border border-sky-500/30 bg-sky-500/8 p-4 shadow-xs dark:border-sky-400/25 dark:bg-sky-500/10 dark:shadow-none md:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                <Plane className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
                <span>{t.travelTitle}</span>
                <InfoTip text={t.tipTravelProtection} align="left" />
              </h3>
              <div className="flex items-center gap-2">
                <span className="shrink-0 whitespace-nowrap rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                  {`${formatUtcOffsetShort(data.travelStatus.originOffsetMin)} → ${formatUtcOffsetShort(data.travelStatus.currentOffsetMin)}`}
                </span>
                {IS_DEMO_MODE && !isToday && (
                  <button
                    type="button"
                    onClick={onGoToday}
                    className="shrink-0 whitespace-nowrap rounded-full border border-zinc-300/80 bg-white/80 px-2.5 py-0.5 text-[10px] font-semibold text-zinc-700 transition hover:bg-white dark:border-white/15 dark:bg-zinc-900/70 dark:text-zinc-200 dark:hover:bg-zinc-900"
                  >
                    {t.backToToday}
                  </button>
                )}
              </div>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-zinc-700 dark:text-zinc-200">
              {t.travelSummary
                .replace(
                  '{dir}',
                  data.travelStatus.direction === 'eastward'
                    ? t.travelDirectionEast
                    : t.travelDirectionWest,
                )
                .replace('{shift}', String(Math.abs(data.travelStatus.circadianShiftHours)))
                .replace('{day}', String(data.travelStatus.daysSinceArrival + 1))
                .replace('{total}', String(data.travelStatus.estimatedAdaptationDays))}
            </p>
          </div>
        )}

      {data?.healthMonitor &&
        (data.healthMonitor.status === 'alert' || data.healthMonitor.status === 'watch') &&
        (() => {
          const hm = data.healthMonitor;
          const isAlert = hm.status === 'alert';
          const flaggedSignals = hm.signals.filter(
            (s) => s.severity === 'alert' || s.severity === 'elevated',
          );
          const reasons = hm.reasonCodes
            .map((code) => healthReasonMap[code])
            .filter(Boolean)
            .slice(0, 2);

          return (
            <div
              className={`rounded-2xl border p-4 shadow-xs dark:shadow-none md:p-5 ${
                isAlert
                  ? 'border-rose-500/35 bg-rose-500/8 dark:border-rose-400/25 dark:bg-rose-500/10'
                  : 'border-amber-500/35 bg-amber-500/8 dark:border-amber-400/25 dark:bg-amber-500/10'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                  <ShieldAlert
                    className={`h-4 w-4 shrink-0 ${
                      isAlert
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  />
                  <span>{t.healthMonitorTitle}</span>
                  <InfoTip text={t.tipHealthMonitor} align="left" />
                </h3>
                <div className="flex items-center gap-2">
                  <span
                    className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                      isAlert
                        ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                        : 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    {isAlert ? t.healthStatusAlert : t.healthStatusWatch}
                  </span>
                  {IS_DEMO_MODE && !isToday && (
                    <button
                      type="button"
                      onClick={onGoToday}
                      className="shrink-0 whitespace-nowrap rounded-full border border-zinc-300/80 bg-white/80 px-2.5 py-0.5 text-[10px] font-semibold text-zinc-700 transition hover:bg-white dark:border-white/15 dark:bg-zinc-900/70 dark:text-zinc-200 dark:hover:bg-zinc-900"
                    >
                      {t.backToToday}
                    </button>
                  )}
                </div>
              </div>

              {flaggedSignals.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {flaggedSignals.map((sig) => {
                    const chip = formatHealthSignalChip(sig);
                    const sigAlert = sig.severity === 'alert';
                    return (
                      <span
                        key={sig.key}
                        className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-medium tabular-nums ${
                          sigAlert
                            ? 'bg-rose-500/15 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200'
                            : 'bg-amber-500/15 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                        }`}
                      >
                        <span className="opacity-75">{chip.label}</span>
                        <strong className="font-semibold">{chip.detail}</strong>
                      </span>
                    );
                  })}
                </div>
              )}

              {reasons.length > 0 && (
                <p className="mt-2.5 text-xs leading-relaxed text-zinc-700 dark:text-zinc-200">
                  {reasons.join(' ')}
                </p>
              )}
              <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                {t.healthDisclaimer}
              </p>
            </div>
          );
        })()}

      {IS_DEMO_MODE &&
        data?.healthMonitor &&
        data.healthMonitor.status === 'normal' &&
        !data.travelStatus?.active &&
        (() => {
          const baseDate = todayDate || data.date;
          const demoAlertDate = getDemoHealthAlertDate(baseDate);
          const demoTravelDate = getDemoTravelDate(baseDate);
          if (!demoAlertDate && !demoTravelDate) return null;
          return (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200/90 bg-white/90 px-4 py-2.5 shadow-xs dark:border-white/8 dark:bg-zinc-900/60 dark:shadow-none md:px-5">
              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                  {t.healthMonitorTitle}
                </span>
                <InfoTip text={t.tipHealthMonitor} align="left" />
                <span className="truncate text-zinc-500 dark:text-zinc-400">
                  · {t.demoHealthNormalHint}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {demoAlertDate && (
                  <button
                    type="button"
                    onClick={() => onSelectDate(demoAlertDate)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition active:scale-95 hover:bg-rose-500/20 dark:border-rose-400/25 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25"
                  >
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span>{t.demoHealthPreviewBtn}</span>
                    <ChevronRight className="h-3 w-3 shrink-0" />
                  </button>
                )}
                {demoTravelDate && (
                  <button
                    type="button"
                    onClick={() => onSelectDate(demoTravelDate)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-700 transition active:scale-95 hover:bg-sky-500/20 dark:border-sky-400/25 dark:bg-sky-500/15 dark:text-sky-300 dark:hover:bg-sky-500/25"
                  >
                    <Plane className="h-3.5 w-3.5 shrink-0" />
                    <span>{t.demoTravelPreviewBtn}</span>
                    <ChevronRight className="h-3 w-3 shrink-0" />
                  </button>
                )}
              </div>
            </div>
          );
        })()}
    </>
  );
});
