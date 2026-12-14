import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { TrendPoint } from '../../lib/types';
import { stressZoneHex, stressZoneTextCls } from '../../lib/zones';
import {
  findNearestIndex,
  pointerToSvgX,
  TOOLTIP_PILL_CLS,
  tooltipStyleForRatio,
  useChartWidth,
  useDismissOutside,
} from './chartUtils';

interface StressTrendChartProps {
  points: TrendPoint[];
  avgStress: number | null;
  avgLabel: string;
  highTimeLabel: string;
}

export const StressTrendChart = memo(function StressTrendChart({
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

  const validIndices = useMemo(
    () =>
      points.reduce<number[]>((acc, p, idx) => {
        if (p.stressAvg != null && p.stressAvg > 0) acc.push(idx);
        return acc;
      }, []),
    [points],
  );

  const W = useChartWidth(containerRef, points.length > 0 && validIndices.length > 0, 460);
  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 14;

  const geometry = useMemo(() => {
    if (points.length === 0 || validIndices.length === 0) return null;
    const barW = Math.max(3, Math.min(16, (W - padX - padR) / points.length - 2));
    const plotLeft = padX + barW / 2;
    const plotRight = W - padR - barW / 2;
    const toX = (idx: number) =>
      points.length <= 1 ? W / 2 : plotLeft + (idx / (points.length - 1)) * (plotRight - plotLeft);
    const toY = (v: number) => H - padY - (Math.max(0, Math.min(100, v)) / 100) * (H - padY * 2);
    return { barW, toX, toY };
  }, [points.length, validIndices.length, W]);

  if (!geometry) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const { barW, toX, toY } = geometry;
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
});
