import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { stressZoneHex, stressZoneTextCls } from '../../lib/zones';
import {
  findNearestSortedIndex,
  formatChartTime,
  pointerToSvgX,
  TOOLTIP_PILL_CLS,
  tooltipStyleForRatio,
  useChartWidth,
  useDismissOutside,
} from './chartUtils';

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
  const idBase = useId();
  const strokeGradId = `${idBase}-stroke`;
  const areaGradId = `${idBase}-area`;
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
      startLabel: formatChartTime(minTs),
      endLabel: formatChartTime(maxTs),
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
          <span className="text-zinc-500 dark:text-zinc-400">{formatChartTime(activePoint.ts)}</span>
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
            id={strokeGradId}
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
            id={areaGradId}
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
        {areaD && <path d={areaD} fill={`url(#${areaGradId})`} />}
        {pathD && (
          <path
            d={pathD}
            fill="none"
            stroke={`url(#${strokeGradId})`}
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
