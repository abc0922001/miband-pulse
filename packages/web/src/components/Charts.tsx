import {
  CSSProperties,
  memo,
  PointerEvent as ReactPointerEvent,
  RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { TrendPoint } from '../lib/types';

const HR_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatHrTime(ts: number): string {
  return HR_TIME_FORMATTER.format(new Date(ts * 1000));
}

function findNearestSortedIndex(targetX: number, len: number, getX: (idx: number) => number): number {
  let lo = 0;
  let hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (getX(mid) < targetX) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(getX(lo - 1) - targetX) < Math.abs(getX(lo) - targetX)) {
    return lo - 1;
  }
  return lo;
}

function pointerToSvgX(e: ReactPointerEvent<SVGSVGElement>, viewBoxWidth: number): number {
  const rect = e.currentTarget.getBoundingClientRect();
  if (rect.width <= 0) return viewBoxWidth / 2;
  return ((e.clientX - rect.left) / rect.width) * viewBoxWidth;
}

function findNearestIndex(targetX: number, candidateIndices: number[], getX: (idx: number) => number): number | null {
  if (candidateIndices.length === 0) return null;
  let best = candidateIndices[0];
  let bestDist = Math.abs(getX(best) - targetX);
  for (let i = 1; i < candidateIndices.length; i++) {
    const idx = candidateIndices[i];
    const dist = Math.abs(getX(idx) - targetX);
    if (dist < bestDist) {
      best = idx;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Smoothly interpolates horizontal anchor across [0%, 100%] so even wide labels
 * (e.g. Calorie Burn on a 360px phone) stay 100% inside the container at every ratio.
 */
function tooltipStyleForRatio(ratio: number): CSSProperties {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.5));
  const pct = (clamped * 100).toFixed(1);
  return { left: `${pct}%`, transform: `translateX(-${pct}%)` };
}

function useDismissOutside(
  containerRef: RefObject<HTMLDivElement | null>,
  active: boolean,
  onDismiss: () => void,
) {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  useEffect(() => {
    if (!active) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onDismissRef.current();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [active, containerRef]);
}

function useChartWidth(
  containerRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  fallback = 460,
): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    if (!enabled) return;
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) {
        const clamped = Math.max(420, Math.min(1080, w));
        setWidth((prev) => (Math.abs(prev - clamped) >= 4 ? clamped : prev));
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef, enabled]);
  return width;
}

const TOOLTIP_PILL_CLS =
  'pointer-events-none absolute -top-1 z-20 max-w-full truncate whitespace-nowrap tabular-nums rounded-lg border border-zinc-200/90 bg-white/95 px-2.5 py-1 text-[11px] font-medium text-zinc-800 shadow-md backdrop-blur dark:border-white/15 dark:bg-zinc-900/95 dark:text-zinc-100';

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
      startLabel: formatHrTime(minTs),
      endLabel: formatHrTime(maxTs),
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
          <span className="text-zinc-500 dark:text-zinc-400">{formatHrTime(activePoint.ts)}</span>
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
          <linearGradient id="hrArea" x1="0" y1="0" x2="0" y2="1">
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
        <path d={areaD} fill="url(#hrArea)" />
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

interface BaselineLineChartProps {
  points: Array<{ date: string; value: number | null }>;
  mean: number | null;
  std: number | null;
  color: string;
  tooltipValueClassName?: string;
  unit: string;
}

export function BaselineLineChart({
  points,
  mean,
  std,
  color,
  tooltipValueClassName,
  unit,
}: BaselineLineChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  useEffect(() => {
    setActiveIdx(null);
  }, [points]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const validIndices = points.reduce<number[]>((acc, p, i) => {
    if (p.value != null) acc.push(i);
    return acc;
  }, []);

  const W = useChartWidth(containerRef, validIndices.length > 0, 440);

  if (validIndices.length === 0) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 16;

  const vals = validIndices.map((i) => points[i].value as number);
  if (mean != null) {
    vals.push(mean);
    if (std != null) {
      vals.push(mean - std, mean + std);
    }
  }
  const minV = Math.max(0, Math.floor(Math.min(...vals) - 4));
  const maxV = Math.max(minV + 10, Math.ceil(Math.max(...vals) + 4));
  const spanV = Math.max(10, maxV - minV);

  const toX = (idx: number) =>
    points.length <= 1 ? W / 2 : padX + (idx / (points.length - 1)) * (W - padX - padR);
  const toY = (v: number) => {
    const clampedV = Math.max(minV, Math.min(maxV, v));
    return H - padY - ((clampedV - minV) / spanV) * (H - padY * 2);
  };

  let d = '';
  points.forEach((p, idx) => {
    if (p.value == null) return;
    const cmd = d === '' || points[idx - 1]?.value == null ? 'M' : 'L';
    d += `${cmd} ${toX(idx).toFixed(1)} ${toY(p.value).toFixed(1)} `;
  });

  const activePoint = activeIdx != null ? points[activeIdx] : null;
  const ax = activeIdx != null ? toX(activeIdx) : 0;
  const ay = activePoint?.value != null ? toY(activePoint.value) : 0;

  function handlePointer(e: ReactPointerEvent<SVGSVGElement>, isTap = false) {
    const x = pointerToSvgX(e, W);
    const nextIdx = findNearestIndex(x, validIndices, toX);
    if (isTap && e.pointerType !== 'mouse' && activeIdx === nextIdx) {
      setActiveIdx(null);
      return;
    }
    setActiveIdx(nextIdx);
  }

  return (
    <div ref={containerRef} data-no-swipe="true" data-no-ptr="true" className="relative pt-1">
      {activePoint && activePoint.value != null && (
        <div className={TOOLTIP_PILL_CLS} style={tooltipStyleForRatio(ax / W)}>
          <span className="text-zinc-500 dark:text-zinc-400">{activePoint.date.slice(5)}</span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          {tooltipValueClassName ? (
            <strong className={tooltipValueClassName}>
              {activePoint.value} {unit}
            </strong>
          ) : (
            <strong style={{ color }}>
              {activePoint.value} {unit}
            </strong>
          )}
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H + 18}`}
        onPointerMove={(e) => handlePointer(e, false)}
        onPointerDown={(e) => handlePointer(e, true)}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setActiveIdx(null);
        }}
        onPointerCancel={() => setActiveIdx(null)}
        className="block w-full cursor-crosshair touch-pan-y overflow-visible select-none"
      >
        {[minV, Math.round((minV + maxV) / 2), maxV].map((tick) => (
          <g key={`grid-${tick}`}>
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
        {mean != null && std != null && (
          <rect
            x={padX}
            y={toY(mean + std)}
            width={W - padX - padR}
            height={Math.max(2, toY(mean - std) - toY(mean + std))}
            fill={color}
            opacity="0.12"
            rx="4"
          />
        )}
        {mean != null && (
          <line
            x1={padX}
            y1={toY(mean)}
            x2={W - padR}
            y2={toY(mean)}
            stroke={color}
            strokeOpacity="0.45"
            strokeDasharray="4 4"
          />
        )}
        <path d={d} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" />
        {points.map((p, idx) =>
          p.value != null ? (
            <circle key={p.date} cx={toX(idx)} cy={toY(p.value)} r="3" fill={color} />
          ) : null,
        )}
        {activePoint?.value != null && (
          <g className="pointer-events-none">
            <line
              x1={ax}
              y1={padY}
              x2={ax}
              y2={H - padY}
              stroke={color}
              strokeOpacity="0.4"
              strokeDasharray="3 3"
            />
            <circle cx={ax} cy={ay} r="8" fill={color} fillOpacity="0.22" />
            <circle cx={ax} cy={ay} r="4.5" fill={color} stroke="var(--app-bar-bg)" strokeWidth="2" />
          </g>
        )}
        <text x={padX} y={H + 14} fill="var(--chart-axis)" fontSize="11">
          {points[0]?.date.slice(5)}
        </text>
        <text x={W - padR} y={H + 14} fill="var(--chart-axis)" fontSize="11" textAnchor="end">
          {points[points.length - 1]?.date.slice(5)}
        </text>
      </svg>
    </div>
  );
}

export function RecoveryStrainChart({
  points,
  recoveryLabel = 'Recovery',
  strainLabel = 'Strain',
}: {
  points: TrendPoint[];
  recoveryLabel?: string;
  strainLabel?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  useEffect(() => {
    setActiveIdx(null);
  }, [points]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const W = useChartWidth(containerRef, points.length > 0, 460);

  if (points.length === 0) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }
  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 14;
  const barW = Math.max(3, Math.min(16, (W - padX - padR) / points.length - 2));
  const plotLeft = padX + barW / 2;
  const plotRight = W - padR - barW / 2;
  const toX = (idx: number) =>
    points.length <= 1 ? W / 2 : plotLeft + (idx / (points.length - 1)) * (plotRight - plotLeft);
  const toY = (pct: number) => H - padY - (Math.max(0, Math.min(100, pct)) / 100) * (H - padY * 2);

  let strainPath = '';
  points.forEach((p, idx) => {
    strainPath += `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(p.strainPct).toFixed(1)} `;
  });

  const zoneFill = (zone: TrendPoint['recoveryZone']) =>
    zone === 'green'
      ? '#10b981'
      : zone === 'yellow'
        ? '#f59e0b'
        : zone === 'red'
          ? '#f43f5e'
          : '#52525b';

  const zoneTextCls = (zone: TrendPoint['recoveryZone']) =>
    zone === 'green'
      ? 'text-emerald-600 dark:text-emerald-400'
      : zone === 'yellow'
        ? 'text-amber-600 dark:text-amber-400'
        : zone === 'red'
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-zinc-500 dark:text-zinc-400';

  const allIndices = points.map((_, i) => i);
  const activePoint = activeIdx != null ? points[activeIdx] : null;
  const ax = activeIdx != null ? toX(activeIdx) : 0;
  const ay = activePoint ? toY(activePoint.strainPct) : 0;

  function handlePointer(e: ReactPointerEvent<SVGSVGElement>, isTap = false) {
    const x = pointerToSvgX(e, W);
    const nextIdx = findNearestIndex(x, allIndices, toX);
    if (isTap && e.pointerType !== 'mouse' && activeIdx === nextIdx) {
      setActiveIdx(null);
      return;
    }
    setActiveIdx(nextIdx);
  }

  return (
    <div ref={containerRef} data-no-swipe="true" data-no-ptr="true" className="relative pt-1">
      {activePoint && (
        <div className={TOOLTIP_PILL_CLS} style={tooltipStyleForRatio(ax / W)}>
          <span className="text-zinc-500 dark:text-zinc-400">{activePoint.date.slice(5)}</span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <span className={zoneTextCls(activePoint.recoveryZone)}>
            {recoveryLabel} {activePoint.recoveryScore != null ? `${activePoint.recoveryScore}%` : '—'}
          </span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <span className="text-cyan-600 dark:text-cyan-400">
            {strainLabel} {activePoint.strainPct}%
          </span>
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H + 18}`}
        onPointerMove={(e) => handlePointer(e, false)}
        onPointerDown={(e) => handlePointer(e, true)}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setActiveIdx(null);
        }}
        onPointerCancel={() => setActiveIdx(null)}
        className="block w-full cursor-crosshair touch-pan-y overflow-visible select-none"
      >
        {[0, 50, 100].map((tick) => (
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
        {points.map((p, idx) => {
          if (p.recoveryScore == null) return null;
          const y = toY(p.recoveryScore);
          const isActive = idx === activeIdx;
          return (
            <rect
              key={p.date}
              x={toX(idx) - barW / 2}
              y={y}
              width={barW}
              height={Math.max(2, H - padY - y)}
              rx="2.5"
              fill={zoneFill(p.recoveryZone)}
              opacity={isActive ? 0.9 : 0.6}
            />
          );
        })}
        <path d={strainPath} fill="none" stroke="#06b6d4" strokeWidth="2.2" strokeLinejoin="round" />
        {points.length === 1 && (
          <circle cx={toX(0)} cy={toY(points[0].strainPct)} r="3.5" fill="#06b6d4" />
        )}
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
        <text x={padX} y={H + 14} fill="var(--chart-axis)" fontSize="11">
          {points[0]?.date.slice(5)}
        </text>
        <text x={W - padR} y={H + 14} fill="var(--chart-axis)" fontSize="11" textAnchor="end">
          {points[points.length - 1]?.date.slice(5)}
        </text>
      </svg>
    </div>
  );
}

interface CaloriesTrendChartProps {
  points: TrendPoint[];
  avgActiveCalories: number | null;
  bmrCalories: number | null;
  activeLabel: string;
  totalLabel: string;
}

export function CaloriesTrendChart({
  points,
  avgActiveCalories,
  bmrCalories,
  activeLabel,
  totalLabel,
}: CaloriesTrendChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  useEffect(() => {
    setActiveIdx(null);
  }, [points]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const values = points.map((p) => p.activeCalories ?? 0);
  const maxActive = Math.max(0, ...values);
  const W = useChartWidth(containerRef, points.length > 0 && maxActive > 0, 460);
  if (points.length === 0 || maxActive <= 0) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const H = 148;
  const padX = 42;
  const padR = 12;
  const padY = 14;
  const barW = Math.max(3, Math.min(16, (W - padX - padR) / points.length - 2));
  const plotLeft = padX + barW / 2;
  const plotRight = W - padR - barW / 2;
  const maxVal = Math.max(300, Math.ceil((maxActive * 1.15) / 100) * 100);
  const toX = (idx: number) =>
    points.length <= 1 ? W / 2 : plotLeft + (idx / (points.length - 1)) * (plotRight - plotLeft);
  const toY = (v: number) => H - padY - (Math.max(0, Math.min(maxVal, v)) / maxVal) * (H - padY * 2);

  const allIndices = points.map((_, i) => i);
  const activePoint = activeIdx != null ? points[activeIdx] : null;
  const activeCal = activePoint?.activeCalories ?? 0;
  const ax = activeIdx != null ? toX(activeIdx) : 0;
  const ay = activePoint ? toY(activeCal) : 0;

  function handlePointer(e: ReactPointerEvent<SVGSVGElement>, isTap = false) {
    const x = pointerToSvgX(e, W);
    const nextIdx = findNearestIndex(x, allIndices, toX);
    if (isTap && e.pointerType !== 'mouse' && activeIdx === nextIdx) {
      setActiveIdx(null);
      return;
    }
    setActiveIdx(nextIdx);
  }

  const ticks = [0, Math.round(maxVal / 2), maxVal];

  return (
    <div ref={containerRef} data-no-swipe="true" data-no-ptr="true" className="relative pt-1">
      {activePoint && (
        <div className={TOOLTIP_PILL_CLS} style={tooltipStyleForRatio(ax / W)}>
          <span className="text-zinc-500 dark:text-zinc-400">{activePoint.date.slice(5)}</span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <span className="text-amber-600 dark:text-amber-400">
            {activeLabel} {activeCal.toLocaleString()} kcal
          </span>
          {bmrCalories != null && activeCal > 0 && (
            <>
              <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
              <span className="text-emerald-600 dark:text-emerald-400">
                {totalLabel} {(activeCal + bmrCalories).toLocaleString()}
              </span>
            </>
          )}
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H + 18}`}
        onPointerMove={(e) => handlePointer(e, false)}
        onPointerDown={(e) => handlePointer(e, true)}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setActiveIdx(null);
        }}
        onPointerCancel={() => setActiveIdx(null)}
        className="block w-full cursor-crosshair touch-pan-y overflow-visible select-none"
      >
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

        {avgActiveCalories != null && avgActiveCalories > 0 && (
          <line
            x1={padX}
            y1={toY(avgActiveCalories)}
            x2={W - padR}
            y2={toY(avgActiveCalories)}
            stroke="#f59e0b"
            strokeOpacity="0.6"
            strokeDasharray="5 4"
          />
        )}

        {points.map((p, idx) => {
          const cal = p.activeCalories ?? 0;
          if (cal <= 0) return null;
          const y = toY(cal);
          const isActive = idx === activeIdx;
          return (
            <rect
              key={p.date}
              x={toX(idx) - barW / 2}
              y={y}
              width={barW}
              height={Math.max(2, H - padY - y)}
              rx="2.5"
              fill="#f59e0b"
              opacity={isActive ? 0.95 : 0.65}
            />
          );
        })}

        {activePoint && (
          <g className="pointer-events-none">
            <line
              x1={ax}
              y1={padY}
              x2={ax}
              y2={H - padY}
              stroke="#f59e0b"
              strokeOpacity="0.45"
              strokeDasharray="3 3"
            />
            <circle cx={ax} cy={ay} r="6" fill="#f59e0b" fillOpacity="0.22" />
            <circle cx={ax} cy={ay} r="3.5" fill="#f59e0b" stroke="var(--app-bar-bg)" strokeWidth="2" />
          </g>
        )}

        <text x={padX} y={H + 14} fill="var(--chart-axis)" fontSize="11">
          {points[0]?.date.slice(5)}
        </text>
        <text x={W - padR} y={H + 14} fill="var(--chart-axis)" fontSize="11" textAnchor="end">
          {points[points.length - 1]?.date.slice(5)}
        </text>
      </svg>
    </div>
  );
}

function stressZoneHex(value: number): string {
  if (value < 30) return '#10b981';
  if (value < 60) return '#0ea5e9';
  if (value < 80) return '#f59e0b';
  return '#f43f5e';
}

function stressZoneTextCls(value: number): string {
  if (value < 30) return 'text-emerald-600 dark:text-emerald-400';
  if (value < 60) return 'text-sky-600 dark:text-sky-400';
  if (value < 80) return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

interface StressLineChartProps {
  series: Array<{ ts: number; value: number }>;
  levelLabels: {
    relaxed: string;
    normal: string;
    moderate: string;
    high: string;
  };
}

export const StressLineChart = memo(function StressLineChart({
  series,
  levelLabels,
}: StressLineChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const suppressedTouchRef = useRef<{ x: number; y: number } | null>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const safeSeries = useMemo(
    () =>
      series.filter(
        (p) => Number.isFinite(p.ts) && Number.isFinite(p.value) && p.value >= 1 && p.value <= 100,
      ),
    [series],
  );

  useEffect(() => {
    setActiveIdx(null);
  }, [safeSeries]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const W = useChartWidth(containerRef, safeSeries.length > 0, 460);
  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 16;

  const geometry = useMemo(() => {
    if (safeSeries.length === 0) return null;
    const minTs = safeSeries[0].ts;
    const maxTs = Math.max(minTs + 60, safeSeries[safeSeries.length - 1].ts);
    const toX = (ts: number) =>
      safeSeries.length === 1
        ? W / 2
        : padX + ((ts - minTs) / (maxTs - minTs)) * (W - padX - padR);
    const toY = (val: number) => {
      const clamped = Math.max(0, Math.min(100, val));
      return H - padY - (clamped / 100) * (H - padY * 2);
    };

    const pathD =
      safeSeries.length >= 2
        ? safeSeries
            .map(
              (p, idx) =>
                `${idx === 0 ? 'M' : 'L'} ${toX(p.ts).toFixed(1)} ${toY(p.value).toFixed(1)}`,
            )
            .join(' ')
        : '';
    const areaD =
      safeSeries.length >= 2
        ? `${pathD} L ${toX(safeSeries[safeSeries.length - 1].ts).toFixed(1)} ${H - padY} L ${toX(safeSeries[0].ts).toFixed(1)} ${H - padY} Z`
        : '';
    return {
      toX,
      toY,
      pathD,
      areaD,
      startLabel: formatHrTime(minTs),
      endLabel: formatHrTime(maxTs),
    };
  }, [safeSeries, W]);

  if (!geometry) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const { toX, toY, pathD, areaD, startLabel, endLabel } = geometry;
  const activePoint = activeIdx != null ? safeSeries[activeIdx] : null;
  const ax = activePoint ? toX(activePoint.ts) : 0;
  const ay = activePoint ? toY(activePoint.value) : 0;
  const activeColor = activePoint ? stressZoneHex(activePoint.value) : '#0ea5e9';

  const labelForVal = (v: number) =>
    v < 30
      ? levelLabels.relaxed
      : v < 60
        ? levelLabels.normal
        : v < 80
          ? levelLabels.moderate
          : levelLabels.high;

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
          <span className="text-zinc-500 dark:text-zinc-400">{formatHrTime(activePoint.ts)}</span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <strong className={stressZoneTextCls(activePoint.value)}>
            {activePoint.value} ({labelForVal(activePoint.value)})
          </strong>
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
          <linearGradient
            id="stressStrokeGrad"
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1={toY(100)}
            x2="0"
            y2={toY(0)}
          >
            <stop offset="0%" stopColor="#f43f5e" />
            <stop offset="22%" stopColor="#f43f5e" />
            <stop offset="40%" stopColor="#f59e0b" />
            <stop offset="68%" stopColor="#0ea5e9" />
            <stop offset="100%" stopColor="#10b981" />
          </linearGradient>
          <linearGradient
            id="stressAreaGrad"
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1={toY(100)}
            x2="0"
            y2={toY(0)}
          >
            <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.28" />
            <stop offset="40%" stopColor="#f59e0b" stopOpacity="0.22" />
            <stop offset="70%" stopColor="#0ea5e9" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0, 30, 60, 100].map((tick) => (
          <g key={tick}>
            <line
              x1={padX}
              y1={toY(tick)}
              x2={W - padR}
              y2={toY(tick)}
              stroke={tick === 60 ? '#f59e0b' : 'var(--chart-grid)'}
              strokeOpacity={tick === 60 ? 0.35 : 1}
              strokeDasharray="3 4"
            />
            <text x={2} y={toY(tick) + 4} fill="var(--chart-axis)" fontSize="11">
              {tick}
            </text>
          </g>
        ))}
        <line
          x1={padX}
          y1={toY(80)}
          x2={W - padR}
          y2={toY(80)}
          stroke="#f43f5e"
          strokeOpacity="0.28"
          strokeDasharray="2 4"
        />
        {areaD && <path d={areaD} fill="url(#stressAreaGrad)" />}
        {pathD && (
          <path
            d={pathD}
            fill="none"
            stroke="url(#stressStrokeGrad)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        )}
        {safeSeries.length === 1 && (
          <circle
            cx={toX(safeSeries[0].ts)}
            cy={toY(safeSeries[0].value)}
            r="4.5"
            fill={stressZoneHex(safeSeries[0].value)}
          />
        )}
        {activePoint && (
          <g className="pointer-events-none">
            <line
              x1={ax}
              y1={padY}
              x2={ax}
              y2={H - padY}
              stroke={activeColor}
              strokeOpacity="0.45"
              strokeDasharray="3 3"
            />
            <circle cx={ax} cy={ay} r="8" fill={activeColor} fillOpacity="0.22" />
            <circle cx={ax} cy={ay} r="4" fill={activeColor} stroke="var(--app-bar-bg)" strokeWidth="2" />
          </g>
        )}
        <text x={padX} y={H + 12} fill="var(--chart-axis)" fontSize="11">
          {startLabel}
        </text>
        {safeSeries.length >= 2 && (
          <text x={W - padR} y={H + 12} fill="var(--chart-axis)" fontSize="11" textAnchor="end">
            {endLabel}
          </text>
        )}
      </svg>
    </div>
  );
});

interface StressTrendChartProps {
  points: TrendPoint[];
  avgStress: number | null;
  avgLabel: string;
  highTimeLabel: string;
}

export function StressTrendChart({
  points,
  avgStress,
  avgLabel,
  highTimeLabel,
}: StressTrendChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  useEffect(() => {
    setActiveIdx(null);
  }, [points]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const validIndices = points.reduce<number[]>((acc, p, idx) => {
    if (p.stressAvg != null && p.stressAvg > 0) acc.push(idx);
    return acc;
  }, []);

  const W = useChartWidth(containerRef, points.length > 0 && validIndices.length > 0, 460);

  if (points.length === 0 || validIndices.length === 0) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 14;
  const barW = Math.max(3, Math.min(16, (W - padX - padR) / points.length - 2));
  const plotLeft = padX + barW / 2;
  const plotRight = W - padR - barW / 2;
  const toX = (idx: number) =>
    points.length <= 1 ? W / 2 : plotLeft + (idx / (points.length - 1)) * (plotRight - plotLeft);
  const toY = (v: number) => H - padY - (Math.max(0, Math.min(100, v)) / 100) * (H - padY * 2);

  const activePoint = activeIdx != null ? points[activeIdx] : null;
  const activeVal = activePoint?.stressAvg ?? null;
  const ax = activeIdx != null ? toX(activeIdx) : 0;
  const ay = activeVal != null ? toY(activeVal) : 0;
  const activeColor = activeVal != null ? stressZoneHex(activeVal) : '#0ea5e9';

  function handlePointer(e: ReactPointerEvent<SVGSVGElement>, isTap = false) {
    const x = pointerToSvgX(e, W);
    const nextIdx = findNearestIndex(x, validIndices, toX);
    if (isTap && e.pointerType !== 'mouse' && activeIdx === nextIdx) {
      setActiveIdx(null);
      return;
    }
    setActiveIdx(nextIdx);
  }

  return (
    <div ref={containerRef} data-no-swipe="true" data-no-ptr="true" className="relative pt-1">
      {activePoint && activeVal != null && (
        <div className={TOOLTIP_PILL_CLS} style={tooltipStyleForRatio(ax / W)}>
          <span className="text-zinc-500 dark:text-zinc-400">{activePoint.date.slice(5)}</span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <strong className={stressZoneTextCls(activeVal)}>
            {avgLabel} {activeVal}
          </strong>
          {(activePoint.highStressMin ?? 0) > 0 && (
            <>
              <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
              <span className="text-amber-600 dark:text-amber-400">
                {highTimeLabel} {activePoint.highStressMin}m
              </span>
            </>
          )}
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H + 18}`}
        onPointerMove={(e) => handlePointer(e, false)}
        onPointerDown={(e) => handlePointer(e, true)}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setActiveIdx(null);
        }}
        onPointerCancel={() => setActiveIdx(null)}
        className="block w-full cursor-crosshair touch-pan-y overflow-visible select-none"
      >
        {[0, 30, 60, 100].map((tick) => (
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

        {avgStress != null && avgStress > 0 && (
          <line
            x1={padX}
            y1={toY(avgStress)}
            x2={W - padR}
            y2={toY(avgStress)}
            stroke="#0ea5e9"
            strokeOpacity="0.6"
            strokeDasharray="5 4"
          />
        )}

        {points.map((p, idx) => {
          const val = p.stressAvg;
          if (val == null || val <= 0) return null;
          const y = toY(val);
          const isActive = idx === activeIdx;
          return (
            <rect
              key={p.date}
              x={toX(idx) - barW / 2}
              y={y}
              width={barW}
              height={Math.max(2, H - padY - y)}
              rx="2.5"
              fill={stressZoneHex(val)}
              opacity={isActive ? 0.95 : 0.68}
            />
          );
        })}

        {activePoint && activeVal != null && (
          <g className="pointer-events-none">
            <line
              x1={ax}
              y1={padY}
              x2={ax}
              y2={H - padY}
              stroke={activeColor}
              strokeOpacity="0.45"
              strokeDasharray="3 3"
            />
            <circle cx={ax} cy={ay} r="6" fill={activeColor} fillOpacity="0.22" />
            <circle cx={ax} cy={ay} r="3.5" fill={activeColor} stroke="var(--app-bar-bg)" strokeWidth="2" />
          </g>
        )}

        <text x={padX} y={H + 14} fill="var(--chart-axis)" fontSize="11">
          {points[0]?.date.slice(5)}
        </text>
        <text x={W - padR} y={H + 14} fill="var(--chart-axis)" fontSize="11" textAnchor="end">
          {points[points.length - 1]?.date.slice(5)}
        </text>
      </svg>
    </div>
  );
}
