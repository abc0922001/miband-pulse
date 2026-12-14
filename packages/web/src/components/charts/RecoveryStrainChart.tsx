import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { TrendPoint } from '../../lib/types';
import { recoveryZoneHex, recoveryZoneTextCls } from '../../lib/zones';
import {
  findNearestIndex,
  pointerToSvgX,
  TOOLTIP_PILL_CLS,
  tooltipStyleForRatio,
  useChartWidth,
  useDismissOutside,
} from './chartUtils';

interface RecoveryStrainChartProps {
  points: TrendPoint[];
  recoveryLabel?: string;
  strainLabel?: string;
}

export const RecoveryStrainChart = memo(function RecoveryStrainChart({
  points,
  recoveryLabel = 'Recovery',
  strainLabel = 'Strain',
}: RecoveryStrainChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  useEffect(() => {
    setActiveIdx(null);
  }, [points]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const W = useChartWidth(containerRef, points.length > 0, 460);
  const H = 148;
  const padX = 36;
  const padR = 12;
  const padY = 14;

  const geometry = useMemo(() => {
    if (points.length === 0) return null;
    const barW = Math.max(3, Math.min(16, (W - padX - padR) / points.length - 2));
    const plotLeft = padX + barW / 2;
    const plotRight = W - padR - barW / 2;
    const toX = (idx: number) =>
      points.length <= 1 ? W / 2 : plotLeft + (idx / (points.length - 1)) * (plotRight - plotLeft);
    const toY = (pct: number) => {
      const safe = Number.isFinite(pct) ? pct : 0;
      return H - padY - (Math.max(0, Math.min(100, safe)) / 100) * (H - padY * 2);
    };

    let strainPath = '';
    points.forEach((p, idx) => {
      if (!Number.isFinite(p.strainPct)) return;
      const prev = points[idx - 1];
      const cmd = strainPath === '' || !prev || !Number.isFinite(prev.strainPct) ? 'M' : 'L';
      strainPath += `${cmd} ${toX(idx).toFixed(1)} ${toY(p.strainPct).toFixed(1)} `;
    });
    const allIndices = points.map((_, i) => i);

    return { barW, toX, toY, strainPath, allIndices };
  }, [points, W]);

  if (!geometry) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">—</div>
    );
  }

  const { barW, toX, toY, strainPath, allIndices } = geometry;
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
          <span className={recoveryZoneTextCls(activePoint.recoveryZone)}>
            {recoveryLabel}{' '}
            {activePoint.recoveryScore != null && Number.isFinite(activePoint.recoveryScore)
              ? `${activePoint.recoveryScore}%`
              : '—'}
          </span>
          <span className="mx-1.5 text-zinc-300 dark:text-zinc-600">·</span>
          <span className="text-cyan-600 dark:text-cyan-400">
            {strainLabel} {Number.isFinite(activePoint.strainPct) ? `${activePoint.strainPct}%` : '—'}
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
          if (p.recoveryScore == null || !Number.isFinite(p.recoveryScore)) return null;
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
              fill={recoveryZoneHex(p.recoveryZone)}
              opacity={isActive ? 0.9 : 0.6}
            />
          );
        })}
        {strainPath && (
          <path d={strainPath} fill="none" stroke="#06b6d4" strokeWidth="2.2" strokeLinejoin="round" />
        )}
        {points.length === 1 && Number.isFinite(points[0].strainPct) && (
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
});
