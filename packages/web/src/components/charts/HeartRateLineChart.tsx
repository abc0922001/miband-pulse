import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  findNearestSortedIndex,
  formatChartTime,
  pointerToSvgX,
  TOOLTIP_PILL_CLS,
  tooltipStyleForRatio,
  useChartWidth,
  useDismissOutside,
} from './chartUtils';

interface HrChartProps {
  series: Array<{ ts: number; bpm: number }>;
  hourlySteps?: Array<{ ts: number; steps: number }>;
  showSteps?: boolean;
  stepsUnitLabel?: string;
}

export const HeartRateLineChart = memo(function HeartRateLineChart({
  series,
  hourlySteps,
  showSteps = true,
  stepsUnitLabel = 'steps/h',
}: HrChartProps) {
  const gradId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const suppressedTouchRef = useRef<{ x: number; y: number } | null>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const safeSeries = useMemo(
    () => series.filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.bpm)),
    [series],
  );

  useEffect(() => {
    setActiveIdx(null);
  }, [safeSeries]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const W = useChartWidth(containerRef, safeSeries.length >= 2, 460);
  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 16;

  const geometry = useMemo(() => {
    if (safeSeries.length < 2) return null;
    const minTs = safeSeries[0].ts;
    const maxTs = Math.max(minTs + 60, safeSeries[safeSeries.length - 1].ts);
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const p of safeSeries) {
      if (p.bpm < minVal) minVal = p.bpm;
      if (p.bpm > maxVal) maxVal = p.bpm;
    }
    const minBpm = Math.max(30, Math.min(200, Math.floor(minVal - 8)));
    const maxBpm = Math.min(230, Math.max(minBpm + 20, Math.ceil(maxVal + 8)));
    const spanBpm = Math.max(20, maxBpm - minBpm);

    const toX = (ts: number) => padX + ((ts - minTs) / (maxTs - minTs)) * (W - padX - padR);
    const toY = (bpm: number) => {
      const clampedBpm = Math.max(minBpm, Math.min(maxBpm, bpm));
      return H - padY - ((clampedBpm - minBpm) / spanBpm) * (H - padY * 2);
    };

    const pathD = safeSeries
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(p.ts).toFixed(1)} ${toY(p.bpm).toFixed(1)}`)
      .join(' ');
    const areaD = `${pathD} L ${toX(safeSeries[safeSeries.length - 1].ts).toFixed(1)} ${H - padY} L ${toX(safeSeries[0].ts).toFixed(1)} ${H - padY} Z`;
    const ticks = [minBpm, Math.round((minBpm + maxBpm) / 2), maxBpm];

    const validSteps = (hourlySteps ?? []).filter(
      (b) =>
        Number.isFinite(b.ts) &&
        Number.isFinite(b.steps) &&
        b.steps > 0 &&
        b.ts + 3600 >= minTs &&
        b.ts <= maxTs,
    );
    const maxStepBucket = validSteps.reduce((m, b) => Math.max(m, b.steps), 0);
    const plotH = H - padY * 2;
    const spanSec = Math.max(3600, maxTs - minTs);
    const rawSlotW = (3600 / spanSec) * (W - padX - padR);
    const stepBarW = Math.max(4, Math.min(22, rawSlotW * 0.68));
    const stepBars =
      maxStepBucket > 0
        ? validSteps.map((b) => {
            const centerTs = Math.max(minTs, Math.min(maxTs, b.ts + 1800));
            const bh = Math.max(3, (b.steps / maxStepBucket) * (plotH * 0.36));
            const cx = toX(centerTs);
            const x = Math.max(padX, Math.min(W - padR - stepBarW, cx - stepBarW / 2));
            return {
              ts: b.ts,
              steps: b.steps,
              x,
              y: H - padY - bh,
              w: stepBarW,
              h: bh,
            };
          })
        : [];

    return {
      minTs,
      maxTs,
      toX,
      toY,
      pathD,
      areaD,
      ticks,
      stepBars,
      startLabel: formatChartTime(minTs),
      endLabel: formatChartTime(maxTs),
    };
  }, [safeSeries, hourlySteps, W]);

  if (!geometry) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const { toX, toY, pathD, areaD, ticks, stepBars, startLabel, endLabel } = geometry;
  const activePoint = activeIdx != null ? safeSeries[activeIdx] : null;
  const ax = activePoint ? toX(activePoint.ts) : 0;
  const ay = activePoint ? toY(activePoint.bpm) : 0;
  const activeStepBucket =
    showSteps && activePoint && stepBars.length > 0
      ? stepBars.find((b) => activePoint.ts >= b.ts && activePoint.ts < b.ts + 3600) ?? null
      : null;

  function handlePointer(e: ReactPointerEvent<SVGSVGElement>, isTap = false) {
    if (!isTap && suppressedTouchRef.current) {
      const dx = Math.abs(e.clientX - suppressedTouchRef.current.x);
      const dy = Math.abs(e.clientY - suppressedTouchRef.current.y);
      if (dx < 6 && dy < 6) return;
      suppressedTouchRef.current = null;
    }
    const x = pointerToSvgX(e, W);
    const nextIdx = findNearestSortedIndex(x, safeSeries.length, (i) => toX(safeSeries[i].ts));
    if (isTap && e.pointerType !== 'mouse' && activeIdx === nextIdx) {
      suppressedTouchRef.current = { x: e.clientX, y: e.clientY };
      setActiveIdx(null);
      return;
    }
    suppressedTouchRef.current = null;
    setActiveIdx(nextIdx);
  }

  return (
    <div ref={containerRef} data-no-swipe="true" data-no-ptr="true" className="relative pt-1">
      {activePoint && (
        <div className={TOOLTIP_PILL_CLS} style={tooltipStyleForRatio(ax / W)}>
          <span className="text-zinc-500 dark:text-zinc-400">{formatChartTime(activePoint.ts)}</span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <strong className="text-cyan-600 dark:text-cyan-400">{activePoint.bpm} bpm</strong>
          {activeStepBucket && (
            <>
              <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
              <strong className="text-amber-600 dark:text-amber-400">
                {activeStepBucket.steps.toLocaleString()} {stepsUnitLabel}
              </strong>
            </>
          )}
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H + 18}`}
        onPointerMove={(e) => handlePointer(e, false)}
        onPointerDown={(e) => handlePointer(e, true)}
        onPointerUp={() => {
          suppressedTouchRef.current = null;
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setActiveIdx(null);
        }}
        onPointerCancel={() => {
          suppressedTouchRef.current = null;
          setActiveIdx(null);
        }}
        className="block w-full cursor-crosshair touch-pan-y overflow-visible select-none"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#06b6d4" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={padX}
              y1={toY(tick)}
              x2={W - padR}
              y2={toY(tick)}
              stroke="var(--chart-grid)"
              strokeDasharray="3 4"
            />
            <text x={2} y={toY(tick) + 4} fill="var(--chart-axis)" fontSize="11">
              {tick}
            </text>
          </g>
        ))}
        {showSteps &&
          stepBars.map((bar) => {
            const isActiveBar = activeStepBucket?.ts === bar.ts;
            return (
              <rect
                key={`steps-${bar.ts}`}
                x={bar.x}
                y={bar.y}
                width={bar.w}
                height={bar.h}
                rx="2.5"
                fill="#f59e0b"
                opacity={isActiveBar ? 0.38 : 0.16}
              />
            );
          })}
        <path d={areaD} fill={`url(#${gradId})`} />
        <path d={pathD} fill="none" stroke="#06b6d4" strokeWidth="2.2" strokeLinejoin="round" />
        {activePoint && (
          <g className="pointer-events-none">
            <line
              x1={ax}
              y1={padY}
              x2={ax}
              y2={H - padY}
              stroke="#06b6d4"
              strokeOpacity="0.45"
              strokeDasharray="3 3"
            />
            <circle cx={ax} cy={ay} r="8" fill="#06b6d4" fillOpacity="0.22" />
            <circle cx={ax} cy={ay} r="4" fill="#06b6d4" stroke="var(--app-bar-bg)" strokeWidth="2" />
          </g>
        )}
        <text x={padX} y={H + 12} fill="var(--chart-axis)" fontSize="11">
          {startLabel}
        </text>
        <text x={W - padR} y={H + 12} fill="var(--chart-axis)" fontSize="11" textAnchor="end">
          {endLabel}
        </text>
      </svg>
    </div>
  );
});
