import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { TrendPoint } from '../../lib/types';
import {
  findNearestIndex,
  pointerToSvgX,
  TOOLTIP_PILL_CLS,
  tooltipStyleForRatio,
  useChartWidth,
  useDismissOutside,
} from './chartUtils';

interface CaloriesTrendChartProps {
  points: TrendPoint[];
  avgActiveCalories: number | null;
  bmrCalories: number | null;
  activeLabel: string;
  totalLabel: string;
}

export const CaloriesTrendChart = memo(function CaloriesTrendChart({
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

  const maxActive = useMemo(
    () =>
      points.reduce((m, p) => {
        const v = p.activeCalories;
        return v != null && Number.isFinite(v) ? Math.max(m, v) : m;
      }, 0),
    [points],
  );
  const safeAvgActive =
    avgActiveCalories != null && Number.isFinite(avgActiveCalories) && avgActiveCalories > 0
      ? avgActiveCalories
      : null;
  const W = useChartWidth(containerRef, points.length > 0 && maxActive > 0, 460);
  const H = 148;
  const padX = 42;
  const padR = 12;
  const padY = 14;

  const geometry = useMemo(() => {
    if (points.length === 0 || !Number.isFinite(maxActive) || maxActive <= 0) return null;
    const barW = Math.max(3, Math.min(16, (W - padX - padR) / points.length - 2));
    const plotLeft = padX + barW / 2;
    const plotRight = W - padR - barW / 2;
    const maxVal = Math.max(300, Math.ceil((maxActive * 1.15) / 100) * 100);
    const toX = (idx: number) =>
      points.length <= 1 ? W / 2 : plotLeft + (idx / (points.length - 1)) * (plotRight - plotLeft);
    const toY = (v: number) => {
      const safe = Number.isFinite(v) ? v : 0;
      return H - padY - (Math.max(0, Math.min(maxVal, safe)) / maxVal) * (H - padY * 2);
    };
    const allIndices = points.map((_, i) => i);
    const ticks = [0, Math.round(maxVal / 2), maxVal];
    return { barW, toX, toY, allIndices, ticks };
  }, [points, maxActive, W]);

  if (!geometry) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const { barW, toX, toY, allIndices, ticks } = geometry;
  const activePoint = activeIdx != null ? points[activeIdx] : null;
  const rawActiveCal = activePoint?.activeCalories;
  const activeCal = rawActiveCal != null && Number.isFinite(rawActiveCal) ? rawActiveCal : 0;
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

  return (
    <div ref={containerRef} data-no-swipe="true" data-no-ptr="true" className="relative pt-1">
      {activePoint && (
        <div className={TOOLTIP_PILL_CLS} style={tooltipStyleForRatio(ax / W)}>
          <span className="text-zinc-500 dark:text-zinc-400">{activePoint.date.slice(5)}</span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <span className="text-amber-600 dark:text-amber-400">
            {activeLabel} {activeCal.toLocaleString()} kcal
          </span>
          {bmrCalories != null && Number.isFinite(bmrCalories) && activeCal > 0 && (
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

        {safeAvgActive != null && (
          <line
            x1={padX}
            y1={toY(safeAvgActive)}
            x2={W - padR}
            y2={toY(safeAvgActive)}
            stroke="#f59e0b"
            strokeOpacity="0.6"
            strokeDasharray="5 4"
          />
        )}

        {points.map((p, idx) => {
          const cal = p.activeCalories;
          if (cal == null || !Number.isFinite(cal) || cal <= 0) return null;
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
});
