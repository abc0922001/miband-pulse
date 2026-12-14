import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  findNearestIndex,
  pointerToSvgX,
  TOOLTIP_PILL_CLS,
  tooltipStyleForRatio,
  useChartWidth,
  useDismissOutside,
} from './chartUtils';

interface BaselineLineChartProps {
  points: Array<{ date: string; value: number | null }>;
  mean: number | null;
  std: number | null;
  color: string;
  tooltipValueClassName?: string;
  unit: string;
}

export const BaselineLineChart = memo(function BaselineLineChart({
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

  const validIndices = useMemo(
    () =>
      points.reduce<number[]>((acc, p, i) => {
        if (p.value != null && Number.isFinite(p.value)) acc.push(i);
        return acc;
      }, []),
    [points],
  );
  const safeMean = mean != null && Number.isFinite(mean) ? mean : null;
  const safeStd = std != null && Number.isFinite(std) ? std : null;

  const W = useChartWidth(containerRef, validIndices.length > 0, 440);
  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 16;

  const geometry = useMemo(() => {
    if (validIndices.length === 0) return null;
    const vals = validIndices.map((i) => points[i].value as number);
    if (safeMean != null) {
      vals.push(safeMean);
      if (safeStd != null) {
        vals.push(safeMean - safeStd, safeMean + safeStd);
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
      if (p.value == null || !Number.isFinite(p.value)) return;
      const prevVal = points[idx - 1]?.value;
      const cmd = d === '' || prevVal == null || !Number.isFinite(prevVal) ? 'M' : 'L';
      d += `${cmd} ${toX(idx).toFixed(1)} ${toY(p.value).toFixed(1)} `;
    });

    return {
      minV,
      maxV,
      toX,
      toY,
      d,
      ticks: [minV, Math.round((minV + maxV) / 2), maxV],
    };
  }, [points, validIndices, safeMean, safeStd, W]);

  if (!geometry) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const { toX, toY, d, ticks } = geometry;
  const activePoint = activeIdx != null ? points[activeIdx] : null;
  const ax = activeIdx != null ? toX(activeIdx) : 0;
  const ay =
    activePoint?.value != null && Number.isFinite(activePoint.value) ? toY(activePoint.value) : 0;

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
      {activePoint && activePoint.value != null && Number.isFinite(activePoint.value) && (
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
        {ticks.map((tick) => (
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
        {safeMean != null && safeStd != null && (
          <rect
            x={padX}
            y={toY(safeMean + safeStd)}
            width={W - padX - padR}
            height={Math.max(2, toY(safeMean - safeStd) - toY(safeMean + safeStd))}
            fill={color}
            opacity="0.12"
            rx="4"
          />
        )}
        {safeMean != null && (
          <line
            x1={padX}
            y1={toY(safeMean)}
            x2={W - padR}
            y2={toY(safeMean)}
            stroke={color}
            strokeOpacity="0.45"
            strokeDasharray="4 4"
          />
        )}
        <path d={d} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" />
        {points.map((p, idx) =>
          p.value != null && Number.isFinite(p.value) ? (
            <circle key={p.date} cx={toX(idx)} cy={toY(p.value)} r="3" fill={color} />
          ) : null,
        )}
        {activePoint?.value != null && Number.isFinite(activePoint.value) && (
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
});
