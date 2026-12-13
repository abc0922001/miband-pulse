import { useEffect, useState } from 'react';
import {
  Activity,
  Brain,
  ChevronLeft,
  ChevronRight,
  Flame,
  Footprints,
  Heart,
  Moon,
  Plane,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wind,
} from 'lucide-react';
import { getDemoHealthAlertDate, getDemoTravelDate, IS_DEMO_MODE } from '../lib/demoMode';
import { copy, formatMinutes, Lang } from '../lib/i18n';
import {
  DailyOverview,
  HealthMonitorReasonCode,
  HealthMonitorSignal,
  RecoveryResult,
  TargetAdviceCode,
} from '../lib/types';
import { HeartRateLineChart, StressLineChart } from './Charts';
import { DatePickerPopover } from './DatePickerPopover';
import { DateSwipeContainer } from './DateSwipeContainer';
import { GaugeRing } from './GaugeRing';
import { InfoTip } from './InfoTip';
import { WorkoutsCard } from './WorkoutsCard';

function shiftIsoDate(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function formatUtcOffsetShort(offsetMin: number): string {
  const rounded = Math.round(offsetMin);
  if (rounded === 0) return 'UTC+0';
  const sign = rounded > 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

interface TodayViewProps {
  lang: Lang;
  data: DailyOverview | null;
  loading: boolean;
  syncing: boolean;
  selectedDate: string;
  todayDate: string;
  dayZones?: Record<string, RecoveryResult['zone']>;
  isToday: boolean;
  onShiftDate: (delta: number) => void;
  onSelectDate: (isoDate: string) => void;
  onGoToday: () => void;
  onSyncNow: () => void;
  onGoSettings: () => void;
}

export function TodayView({
  lang,
  data,
  loading,
  syncing,
  selectedDate,
  todayDate,
  dayZones,
  isToday,
  onShiftDate,
  onSelectDate,
  onGoToday,
  onSyncNow,
  onGoSettings,
}: TodayViewProps) {
  const t = copy[lang];
  const [showStepsOverlay, setShowStepsOverlay] = useState(true);
  const activeDate = selectedDate || data?.date || todayDate;
  const prevDate = activeDate ? shiftIsoDate(activeDate, -1) : '';
  const nextDate = activeDate ? shiftIsoDate(activeDate, 1) : '';
  const prevSwipeLabel = prevDate ? prevDate.slice(5) : t.swipePrevDay;
  const nextSwipeLabel =
    nextDate && todayDate && nextDate === todayDate
      ? t.today
      : nextDate
        ? nextDate.slice(5)
        : t.swipeNextDay;

  const recoveryColor =
    data?.recovery.zone === 'green'
      ? '#10b981'
      : data?.recovery.zone === 'yellow'
        ? '#f59e0b'
        : data?.recovery.zone === 'red'
          ? '#f43f5e'
          : '#71717a';

  const recoveryPillCls =
    data?.recovery.zone === 'green'
      ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400'
      : data?.recovery.zone === 'yellow'
        ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400'
        : data?.recovery.zone === 'red'
          ? 'bg-rose-500/15 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400'
          : 'bg-zinc-500/15 text-zinc-600 dark:bg-zinc-500/15 dark:text-zinc-400';

  const zoneText = !data
    ? '—'
    : data.recovery.zone === 'green'
      ? t.zoneGreen
      : data.recovery.zone === 'yellow'
        ? t.zoneYellow
        : data.recovery.zone === 'red'
          ? t.zoneRed
          : data.recovery.zone === 'pending'
            ? t.zonePending
            : t.zoneCalibrating;

  const totalZoneMin = data
    ? data.strain.zones.zone1 +
      data.strain.zones.zone2 +
      data.strain.zones.zone3 +
      data.strain.zones.zone4 +
      data.strain.zones.zone5
    : 0;

  const target = data?.targetStrain;
  const stepGoal = data?.stepGoal && data.stepGoal > 0 ? data.stepGoal : 8000;
  const adviceMap: Record<TargetAdviceCode, string> = {
    green_push: t.adviceGreenPush,
    green_boost: t.adviceGreenBoost,
    yellow_steady: t.adviceYellowSteady,
    red_recover: t.adviceRedRecover,
    health_alert_rest: t.adviceHealthAlertRest,
    capped_overreach: t.adviceCappedOverreach,
    in_zone_done: t.adviceInZoneDone,
    above_target: t.adviceAboveTarget,
    calibrating_moderate: t.adviceCalibratingModerate,
    awaiting_sleep: t.adviceAwaitingSleep,
  };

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
        const deltaStr =
          sig.delta != null ? ` (${sig.delta > 0 ? '+' : ''}${sig.delta})` : '';
        return {
          label: t.healthSignalRhr,
          detail: `${sig.value ?? '—'} bpm${deltaStr}`,
        };
      }
      case 'hrv': {
        const deltaStr =
          sig.delta != null ? ` (${sig.delta > 0 ? '+' : ''}${sig.delta}%)` : '';
        return {
          label: t.healthSignalHrv,
          detail: `${sig.value ?? '—'} ms${deltaStr}`,
        };
      }
      case 'spo2':
        return {
          label: t.healthSignalSpo2,
          detail: `${sig.value ?? '—'}%`,
        };
      case 'breath_rate': {
        const deltaStr =
          sig.delta != null ? ` (${sig.delta > 0 ? '+' : ''}${sig.delta})` : '';
        return {
          label: t.healthSignalBreath,
          detail: `${sig.value ?? '—'} ${t.breathUnit}${deltaStr}`,
        };
      }
    }
  };

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        (target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable ||
            target.closest('[role="dialog"]'))) ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onShiftDate(-1);
      } else if (e.key === 'ArrowRight' && !isToday) {
        e.preventDefault();
        onShiftDate(1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isToday, onShiftDate]);

  return (
    <div className="space-y-4">
      {/* Date header & sync button */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            aria-label={t.swipePrevDay}
            onClick={() => onShiftDate(-1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-700 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <DatePickerPopover
            lang={lang}
            selectedDate={selectedDate}
            todayDate={todayDate}
            isToday={isToday}
            label={(() => {
              const datePart = (selectedDate || data?.date || '').slice(5);
              if (isToday) return datePart ? `${t.today} · ${datePart}` : t.today;
              return selectedDate || data?.date || '—';
            })()}
            dayZones={dayZones}
            onSelectDate={onSelectDate}
            onGoToday={onGoToday}
          />
          <button
            type="button"
            aria-label={t.swipeNextDay}
            disabled={isToday}
            onClick={() => onShiftDate(1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-700 shadow-xs hover:bg-zinc-100 disabled:opacity-30 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          {!isToday && (
            <button
              type="button"
              onClick={onGoToday}
              className="flex h-9 shrink-0 items-center whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:border-emerald-400/25 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
            >
              {t.backToToday}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onSyncNow}
          disabled={syncing}
          aria-label={syncing ? t.syncing : t.syncNow}
          className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:shadow-none dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${syncing ? 'animate-spin text-emerald-600 dark:text-emerald-400' : ''}`}
          />
          <span className={!isToday ? 'hidden sm:inline' : ''}>
            {syncing ? t.syncing : t.syncNow}
          </span>
        </button>
      </div>

      {data && data.miConnected === false && (
        <div className="rounded-3xl border border-amber-500/30 bg-amber-500/10 p-5 text-center sm:flex sm:items-center sm:justify-between sm:gap-4 sm:text-left">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-amber-900 dark:text-amber-200">
              {t.miDisconnected}
            </div>
            <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200/90">
              {t.notConnectedBanner}
            </p>
          </div>
          <button
            type="button"
            onClick={onGoSettings}
            className="mt-3 shrink-0 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 dark:bg-amber-400 sm:mt-0"
          >
            {t.goToSettings}
          </button>
        </div>
      )}

      {!(data && data.miConnected === false && data.steps === 0 && data.sleep.durationMin === 0 && data.heartRateSeries.length === 0) && (
      <DateSwipeContainer
        dateKey={activeDate}
        canGoNext={!isToday}
        prevLabel={prevSwipeLabel}
        nextLabel={nextSwipeLabel}
        atLatestLabel={t.alreadyLatestDay}
        onPrevDay={() => onShiftDate(-1)}
        onNextDay={() => onShiftDate(1)}
      >
        <div className={`space-y-4 transition-opacity duration-200 ${loading && data ? 'opacity-65' : ''}`}>
      {/* Hero Row: Signature Gauges + 2x2 / 4-across Vitals */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="flex flex-col justify-between rounded-3xl border border-zinc-200/90 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-zinc-900/75 dark:shadow-lg md:p-6 lg:col-span-7">
          <div className="grid grid-cols-3 gap-2 sm:gap-4">
            <GaugeRing
              value={data?.recovery.score ?? null}
              label={t.recovery}
              sublabel={data?.recovery.score != null && data.recovery.calibrating ? t.calibratingShort : undefined}
              color={recoveryColor}
            />
            <GaugeRing
              value={data ? data.strain.strainPct : null}
              label={t.strain}
              sublabel={data ? `${data.strain.strainIndex.toFixed(1)} / 21` : undefined}
              color="#06b6d4"
            />
            <GaugeRing
              value={data?.sleep.score ?? null}
              label={t.sleep}
              sublabel={
                data && data.sleep.durationMin > 0 ? formatMinutes(data.sleep.durationMin) : undefined
              }
              color="#6366f1"
            />
          </div>
          <div className="mt-4 flex items-center justify-center">
            <span className={`rounded-full px-3 py-1 text-xs font-medium ${recoveryPillCls}`}>
              {loading && !data ? '...' : zoneText}
            </span>
          </div>
        </div>

        {/* Vitals Grid: 2x2 on phones & desktop sidebar, 4-across on foldable/tablet (equal height cards) */}
        <div
          data-vitals-grid="true"
          className="grid grid-cols-2 auto-rows-fr gap-3 md:grid-cols-4 lg:col-span-5 lg:grid-cols-2"
        >
          <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span className="flex items-center gap-1">
                  {t.hrv}
                  <InfoTip text={t.tipHrv} align="left" />
                </span>
                <Activity className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
                <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                  {data?.hrvMs != null ? data.hrvMs : '—'}
                </span>
                {data?.hrvMs != null && (
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">ms</span>
                )}
              </div>
            </div>
            <div className="mt-2 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
              {data?.recovery.hrvDeltaPct != null ? (
                <span
                  className={
                    data.recovery.hrvDeltaPct >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }
                >
                  {data.recovery.hrvDeltaPct >= 0 ? '+' : ''}
                  {data.recovery.hrvDeltaPct}% · {t.baseline}{' '}
                  <span className="whitespace-nowrap">{data.recovery.hrvBaseline?.mean} ms</span>
                </span>
              ) : (
                <span>—</span>
              )}
            </div>
          </div>

          <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span className="flex items-center gap-1">
                  {t.rhr}
                  <InfoTip text={t.tipRhr} align="right" />
                </span>
                <Heart className="h-4 w-4 text-rose-500 dark:text-rose-400" />
              </div>
              <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
                <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                  {data?.restingHrBpm != null ? data.restingHrBpm : '—'}
                </span>
                {data?.restingHrBpm != null && (
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">bpm</span>
                )}
              </div>
            </div>
            <div className="mt-2 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
              {data?.recovery.rhrDeltaBpm != null ? (
                <span
                  className={
                    data.recovery.rhrDeltaBpm <= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }
                >
                  {data.recovery.rhrDeltaBpm > 0 ? '+' : ''}
                  {data.recovery.rhrDeltaBpm} bpm · {t.baseline}{' '}
                  <span className="whitespace-nowrap">{data.recovery.rhrBaseline?.mean} bpm</span>
                </span>
              ) : (
                <span>—</span>
              )}
            </div>
          </div>

          <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{t.spo2}</span>
                <Wind className="h-4 w-4 text-sky-500 dark:text-sky-400" />
              </div>
              <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
                <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                  {data?.spo2Avg != null ? data.spo2Avg : '—'}
                </span>
                {data?.spo2Avg != null && (
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">%</span>
                )}
              </div>
            </div>
            <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              {data?.spo2Avg == null ? (
                <span>—</span>
              ) : data.spo2Avg >= 95 ? (
                <span className="text-sky-600 dark:text-sky-400">{t.spo2NormalNote}</span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">{t.spo2LowNote}</span>
              )}
            </div>
          </div>

          <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{t.steps}</span>
                <Footprints className="h-4 w-4 text-amber-500 dark:text-amber-400" />
              </div>
              <div className="mt-2.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums">
                <span className="text-2xl font-bold leading-none text-zinc-900 dark:text-zinc-50">
                  {data ? data.steps.toLocaleString() : '—'}
                </span>
                {data && (
                  <span className="whitespace-nowrap text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    / {stepGoal.toLocaleString()}
                  </span>
                )}
              </div>
            </div>
            <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              {data ? (
                <>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full ${
                        data.steps >= stepGoal ? 'bg-emerald-500' : 'bg-amber-500 dark:bg-amber-400'
                      }`}
                      style={{ width: `${Math.min(100, (data.steps / stepGoal) * 100)}%` }}
                    />
                  </div>
                  <div className="mt-1.5">
                    {data.steps >= stepGoal ? (
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {t.stepGoalReached} · {Math.round((data.steps / stepGoal) * 100)}%
                      </span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">
                        {Math.round((data.steps / stepGoal) * 100)}% ·{' '}
                        {t.stepGoalRemaining.replace(
                          '{n}',
                          (stepGoal - data.steps).toLocaleString(),
                        )}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <span>—</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Conditional Cross-Timezone Travel Protection Banner */}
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

      {/* Conditional Health Monitor / Illness Radar */}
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

      {/* Demo-only quick-jump bar so visitors can preview Health Monitor & Travel Protection in 1 click */}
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

      {/* Target Strain & Fat-Burn Run Coach */}
      {target && (() => {
        const isAwaitingSleep = target.adviceCode === 'awaiting_sleep';
        return (
        <div className="rounded-2xl border border-cyan-500/25 bg-white p-4 shadow-xs dark:border-cyan-400/15 dark:bg-zinc-900/75 dark:shadow-none md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <Flame className="h-3.5 w-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                <span>{t.targetStrainTitle}</span>
                <InfoTip text={t.tipTargetStrain} align="left" />
              </h3>
              {!isAwaitingSleep && (
                <span
                  className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                    target.progressStatus === 'in_zone'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      : target.progressStatus === 'above'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                  }`}
                >
                  {target.progressStatus === 'in_zone'
                    ? t.targetInZoneBadge
                    : target.progressStatus === 'above'
                      ? t.targetAboveBadge
                      : t.targetBelowBadge}
                </span>
              )}
            </div>
            {!isAwaitingSleep && (
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                {t.targetRangeLabel}:{' '}
                <strong className="text-zinc-900 dark:text-zinc-100">
                  {target.minPct}–{target.maxPct}%
                </strong>{' '}
                <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                  ({target.minIndex.toFixed(1)}–{target.maxIndex.toFixed(1)} / 21)
                </span>
                <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
                {t.targetCurrentLabel}:{' '}
                <strong className="text-cyan-600 dark:text-cyan-400">{target.currentPct}%</strong>
              </div>
            )}
          </div>

          {!isAwaitingSleep && (
            <div className="relative mt-3.5 h-2.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800">
              <div
                className="absolute inset-y-0 rounded-full bg-emerald-500/25 ring-1 ring-emerald-500/45 dark:bg-emerald-400/25 dark:ring-emerald-400/40"
                style={{
                  left: `${target.minPct}%`,
                  width: `${Math.max(4, target.maxPct - target.minPct)}%`,
                }}
              />
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  target.progressStatus === 'in_zone'
                    ? 'bg-emerald-500 dark:bg-emerald-400'
                    : target.progressStatus === 'above'
                      ? 'bg-amber-500 dark:bg-amber-400'
                      : 'bg-cyan-500 dark:bg-cyan-400'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, target.currentPct))}%` }}
              />
              <div
                className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-zinc-900 shadow dark:border-zinc-950 dark:bg-white"
                style={{ left: `${Math.min(100, Math.max(0, target.currentPct))}%` }}
              />
            </div>
          )}

          <p className="mt-3 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
            {adviceMap[target.adviceCode]}
          </p>
        </div>
        );
      })()}

      {/* Detail Row: Recovery Breakdown & Sleep Architecture */}
      {data && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
            <div>
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <span>{t.recoveryBreakdown}</span>
                <InfoTip text={t.tipRecoveryBreakdown} align="left" />
              </h3>
              <div className="mt-3.5 space-y-3.5">
                {(() => {
                  const rawRows = [
                    {
                      key: 'hrv',
                      label: t.hrvContrib,
                      value: data.recovery.hrvComponent,
                      rawWeight: 0.45,
                      color: 'bg-emerald-500 dark:bg-emerald-400',
                      detail:
                        data.hrvMs != null ? (
                          <>
                            <span className="font-medium text-zinc-700 dark:text-zinc-200">
                              {data.hrvMs} ms
                            </span>
                            {data.recovery.hrvBaseline ? (
                              <>
                                {' '}
                                vs {t.baselineShort} {data.recovery.hrvBaseline.mean} ms
                                {data.recovery.hrvDeltaPct != null && (
                                  <span
                                    className={`ml-1 font-medium ${
                                      data.recovery.hrvDeltaPct >= 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-amber-600 dark:text-amber-400'
                                    }`}
                                  >
                                    ({data.recovery.hrvDeltaPct >= 0 ? '+' : ''}
                                    {data.recovery.hrvDeltaPct}%)
                                  </span>
                                )}
                              </>
                            ) : null}
                          </>
                        ) : null,
                    },
                    {
                      key: 'rhr',
                      label: t.rhrContrib,
                      value: data.recovery.rhrComponent,
                      rawWeight: 0.3,
                      color: 'bg-rose-500 dark:bg-rose-400',
                      detail:
                        data.restingHrBpm != null ? (
                          <>
                            <span className="font-medium text-zinc-700 dark:text-zinc-200">
                              {data.restingHrBpm} bpm
                            </span>
                            {data.recovery.rhrBaseline ? (
                              <>
                                {' '}
                                vs {t.baselineShort} {data.recovery.rhrBaseline.mean} bpm
                                {data.recovery.rhrDeltaBpm != null && (
                                  <span
                                    className={`ml-1 font-medium ${
                                      data.recovery.rhrDeltaBpm <= 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-amber-600 dark:text-amber-400'
                                    }`}
                                  >
                                    ({data.recovery.rhrDeltaBpm > 0 ? '+' : ''}
                                    {data.recovery.rhrDeltaBpm} bpm)
                                  </span>
                                )}
                              </>
                            ) : null}
                          </>
                        ) : null,
                    },
                    {
                      key: 'sleep',
                      label: t.sleepContrib,
                      value: data.recovery.sleepComponent,
                      rawWeight: 0.25,
                      color: 'bg-indigo-500 dark:bg-indigo-400',
                      detail:
                        data.sleep.durationMin > 0 ? (
                          <>
                            <span className="font-medium text-zinc-700 dark:text-zinc-200">
                              {formatMinutes(data.sleep.durationMin)}
                            </span>
                            {' / '}
                            {t.sleepNeedShort} {formatMinutes(data.sleep.sleepNeedMin)}
                            {' · '}
                            {t.deepRemLabel} {data.sleep.restorativePct}%
                          </>
                        ) : null,
                    },
                  ];
                  const activeWeightSum = rawRows.reduce(
                    (sum, r) => sum + (r.value != null ? r.rawWeight : 0),
                    0,
                  );

                  return rawRows.map((row) => {
                    const weightPct =
                      row.value != null && activeWeightSum > 0
                        ? Math.round((row.rawWeight / activeWeightSum) * 100)
                        : null;
                    return (
                      <div key={row.key} className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="flex min-w-0 items-baseline gap-1.5 text-zinc-700 dark:text-zinc-300">
                            <span className="truncate">{row.label}</span>
                            {weightPct != null && (
                              <span className="shrink-0 text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
                                {t.weightShort}
                                {weightPct}%
                              </span>
                            )}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                            {row.value != null ? `${row.value}%` : '—'}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                          <div
                            className={`h-full rounded-full ${row.color}`}
                            style={{ width: `${row.value ?? 0}%` }}
                          />
                        </div>
                        {row.detail && (
                          <div className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                            {row.detail}
                          </div>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
            {(data.recovery.spo2Penalty > 0 ||
              (data.recovery.score != null &&
                (data.recovery.notes.includes('no_hrv') ||
                  data.recovery.notes.includes('jet_lag_protected')))) && (
              <div className="mt-3 space-y-1.5">
                {data.recovery.spo2Penalty > 0 && (
                  <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                    {t.spo2PenaltyNote
                      .replace('{val}', String(data.spo2Avg ?? '—'))
                      .replace('{pts}', String(data.recovery.spo2Penalty))}
                  </p>
                )}
                {data.recovery.score != null && data.recovery.notes.includes('no_hrv') && (
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t.noHrvNote}</p>
                )}
                {data.recovery.score != null &&
                  data.recovery.notes.includes('jet_lag_protected') && (
                    <p className="text-[11px] font-medium text-sky-700 dark:text-sky-400">
                      {t.jetLagRecoveryNote}
                    </p>
                  )}
              </div>
            )}
          </div>

          <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
                <Moon className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
                {t.sleepStages}
              </h3>
              <div className="flex items-center gap-2 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                <span>
                  {t.sleepNeed}: {formatMinutes(data.sleep.sleepNeedMin)}
                </span>
                {data.sleep.baseSleepNeedMin != null &&
                  data.sleep.baseSleepNeedMin !== data.sleep.sleepNeedMin && (
                    <button
                      type="button"
                      onClick={onGoSettings}
                      className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-600 transition hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                    >
                      {t.sleepGoalTag} {formatMinutes(data.sleep.baseSleepNeedMin)}
                    </button>
                  )}
              </div>
            </div>

            {data.sleep.durationMin > 0 ? (
              <>
                <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  {[
                    { min: data.sleep.deepMin, cls: 'bg-indigo-500' },
                    { min: data.sleep.remMin, cls: 'bg-purple-500 dark:bg-purple-400' },
                    { min: data.sleep.lightMin, cls: 'bg-sky-500/80 dark:bg-sky-400/80' },
                    { min: data.sleep.awakeMin, cls: 'bg-amber-500/80 dark:bg-amber-400/80' },
                  ].map((seg, i) => {
                    const total =
                      data.sleep.deepMin +
                      data.sleep.remMin +
                      data.sleep.lightMin +
                      data.sleep.awakeMin;
                    const pct = total > 0 ? (seg.min / total) * 100 : 0;
                    return pct > 0 ? (
                      <div key={i} className={seg.cls} style={{ width: `${pct}%` }} />
                    ) : null;
                  })}
                </div>
                <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                  {[
                    { label: t.deep, min: data.sleep.deepMin, dot: 'bg-indigo-500' },
                    { label: t.rem, min: data.sleep.remMin, dot: 'bg-purple-500 dark:bg-purple-400' },
                    { label: t.light, min: data.sleep.lightMin, dot: 'bg-sky-500 dark:bg-sky-400' },
                    { label: t.awake, min: data.sleep.awakeMin, dot: 'bg-amber-500 dark:bg-amber-400' },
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
                    {t.efficiency}: {data.sleep.efficiency}%
                  </span>
                  <span>
                    {t.deepRemLabel}: {data.sleep.restorativePct}%
                  </span>
                </div>
                {(() => {
                  type DepthTile = {
                    key: string;
                    label: string;
                    value: string;
                    sub: string | null;
                    tip?: string;
                    tone: 'neutral' | 'emerald' | 'amber' | 'rose';
                  };
                  const tiles: DepthTile[] = [];
                  if (data.sleep.sleepLatencyMin != null) {
                    tiles.push({
                      key: 'sol',
                      label: t.sleepLatencyLabel,
                      value: formatMinutes(data.sleep.sleepLatencyMin),
                      sub: null,
                      tone: data.sleep.sleepLatencyMin > 30 ? 'amber' : 'neutral',
                    });
                  }
                  if (data.sleep.awakeningsCount != null) {
                    tiles.push({
                      key: 'waso',
                      label: t.awakeningsLabel,
                      value: t.awakeningsValue.replace('{n}', String(data.sleep.awakeningsCount)),
                      sub: null,
                      tone: data.sleep.awakeningsCount >= 4 ? 'amber' : 'neutral',
                    });
                  }
                  if (data.sleep.regularity != null) {
                    const reg = data.sleep.regularity;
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
                      tone:
                        reg.status === 'consistent'
                          ? 'emerald'
                          : reg.status === 'moderate'
                            ? 'amber'
                            : 'rose',
                    });
                  }
                  if (data.sleep.breathRate != null || data.sleep.breathQuality != null) {
                    const br = data.sleep.breathRate;
                    const bq = data.sleep.breathQuality;
                    const bs = data.sleep.breathStatus;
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
                        (br != null && bq != null
                          ? t.breathQualityShort.replace('{q}', String(bq))
                          : null),
                      tip: t.tipBreathDetail,
                      tone:
                        bs === 'elevated' || bs === 'low'
                          ? 'rose'
                          : bs === 'watch'
                            ? 'amber'
                            : 'neutral',
                    });
                  }
                  if (data.sleep.hrDip != null) {
                    const dip = data.sleep.hrDip;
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
                      tone:
                        dip.status === 'early'
                          ? 'emerald'
                          : dip.status === 'late'
                            ? 'amber'
                            : 'neutral',
                    });
                  }
                  if (tiles.length === 0) return null;
                  const gridCls =
                    tiles.length === 1
                      ? 'grid-cols-1'
                      : tiles.length === 3 || tiles.length === 5
                        ? 'grid-cols-2 sm:grid-cols-3'
                        : 'grid-cols-2';
                  const toneCls: Record<DepthTile['tone'], string> = {
                    neutral: 'text-zinc-900 dark:text-zinc-100',
                    emerald: 'text-emerald-600 dark:text-emerald-400',
                    amber: 'text-amber-600 dark:text-amber-400',
                    rose: 'text-rose-600 dark:text-rose-400',
                  };
                  return (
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
                              className={`shrink-0 whitespace-nowrap text-xs font-semibold ${toneCls[tile.tone]}`}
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
                  );
                })()}
              </>
            ) : (
              <p className="mt-3 text-xs text-zinc-500">{t.noDataDay}</p>
            )}
          </div>
        </div>
      )}

      {/* Heart rate curve + Daytime Stress (2 columns on desktop when stress is present) */}
      {data &&
        (() => {
          const st = data.stress && data.stress.sampleCount > 0 ? data.stress : null;
          const balanceCls =
            st?.balanceStatus === 'restorative'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
              : st?.balanceStatus === 'strained'
                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                : 'bg-sky-500/15 text-sky-700 dark:text-sky-300';
          const balanceText =
            st?.balanceStatus === 'restorative'
              ? t.stressBalanceRestorative
              : st?.balanceStatus === 'strained'
                ? t.stressBalanceStrained
                : t.stressBalanceBalanced;
          const zoneSegs = st
            ? [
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
              ]
            : [];

          return (
            <div
              className={
                st
                  ? 'grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-stretch'
                  : 'grid grid-cols-1 gap-4'
              }
            >
              {/* Heart rate curve + Banister TRIMP zones */}
              <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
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
                        <strong className="text-zinc-800 dark:text-zinc-200">
                          {data.strain.rawTrimp}
                        </strong>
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
              </div>

              {/* Daytime Stress & Stress-Recovery Balance */}
              {st && (
                <div className="flex h-full flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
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
                            <strong className="text-sky-600 dark:text-sky-400">
                              {st.balanceScore}
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>

                    {(data.stressSeries?.length ?? 0) > 0 && (
                      <div className="mt-2">
                        <StressLineChart
                          series={data.stressSeries ?? []}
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
                        <div
                          key={seg.key}
                          className="rounded-xl bg-zinc-100/90 px-1 py-2 dark:bg-zinc-950/70"
                        >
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
                </div>
              )}
            </div>
          );
        })()}

      {/* Daily Calorie Burn (Active + optional BMR / TDEE) */}
      {data && (
        <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
              <Flame className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
              <span>{t.dailyBurnTitle}</span>
              <InfoTip text={t.tipDailyBurn} align="left" />
            </h3>
            <div className="flex items-center gap-2">
              {(data.caloriesSource === 'heart_rate' || data.caloriesSource === 'device') && (
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                  {data.caloriesSource === 'heart_rate' ? t.caloriesFromHr : t.caloriesFromDevice}
                </span>
              )}
              {data.bmrCalories == null && (
                <button
                  type="button"
                  onClick={onGoSettings}
                  className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  {data.caloriesSource === 'heart_rate'
                    ? t.addHeightForBmr
                    : t.setBodyMetricsHint}{' '}
                  →
                </button>
              )}
            </div>
          </div>

          {data.bmrCalories != null && data.totalCalories != null ? (
            <div className="mt-3 grid grid-cols-3 gap-2 sm:gap-3">
              <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
                <div className="text-[11px] font-medium leading-tight text-zinc-500 dark:text-zinc-400">
                  {t.activeCaloriesLabel}
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-1 tabular-nums">
                  <span className="text-base font-bold leading-none text-amber-600 dark:text-amber-400 sm:text-xl">
                    {(data.activeCalories ?? 0).toLocaleString()}
                  </span>
                  <span className="text-[10px] font-medium text-zinc-500">kcal</span>
                </div>
              </div>
              <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
                <div className="text-[11px] font-medium leading-tight text-zinc-500 dark:text-zinc-400">
                  {t.bmrLabel}
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-1 tabular-nums">
                  <span className="text-base font-bold leading-none text-zinc-800 dark:text-zinc-200 sm:text-xl">
                    {data.bmrCalories.toLocaleString()}
                  </span>
                  <span className="text-[10px] font-medium text-zinc-500">kcal</span>
                </div>
              </div>
              <div className="min-w-0 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
                <div className="text-[11px] font-medium leading-tight text-zinc-500 dark:text-zinc-400">
                  {t.totalBurnLabel}
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-1 tabular-nums">
                  <span className="text-base font-bold leading-none text-emerald-600 dark:text-emerald-400 sm:text-xl">
                    {data.totalCalories.toLocaleString()}
                  </span>
                  <span className="text-[10px] font-medium text-zinc-500">kcal</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                {t.activeCaloriesLabel}:
              </span>
              <span className="text-2xl font-bold leading-none text-amber-600 dark:text-amber-400">
                {(data.activeCalories ?? 0).toLocaleString()}
              </span>
              <span className="text-xs font-medium text-zinc-500">kcal</span>
            </div>
          )}
        </div>
      )}

      {(data?.workouts?.length ?? 0) > 0 && (
        <WorkoutsCard lang={lang} workouts={data?.workouts ?? []} compact />
      )}
        </div>
      </DateSwipeContainer>
      )}
    </div>
  );
}
