import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { formatClockHm } from '../../lib/format';

export const TOOLTIP_PILL_CLS =
  'pointer-events-none absolute -top-1 z-20 max-w-full truncate whitespace-nowrap tabular-nums rounded-lg border border-zinc-200/90 bg-white/95 px-2.5 py-1 text-[11px] font-medium text-zinc-800 shadow-md backdrop-blur dark:border-white/15 dark:bg-zinc-900/95 dark:text-zinc-100';

export function formatChartTime(ts: number): string {
  return formatClockHm(ts);
}

export function findNearestSortedIndex(
  targetX: number,
  len: number,
  getX: (idx: number) => number,
): number {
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

export function pointerToSvgX(e: ReactPointerEvent<SVGSVGElement>, viewBoxWidth: number): number {
  const rect = e.currentTarget.getBoundingClientRect();
  if (rect.width <= 0) return viewBoxWidth / 2;
  return ((e.clientX - rect.left) / rect.width) * viewBoxWidth;
}

export function findNearestIndex(
  targetX: number,
  candidateIndices: number[],
  getX: (idx: number) => number,
): number | null {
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
export function tooltipStyleForRatio(ratio: number): CSSProperties {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.5));
  const pct = (clamped * 100).toFixed(1);
  return { left: `${pct}%`, transform: `translateX(-${pct}%)` };
}

export function useDismissOutside(
  containerRef: RefObject<HTMLDivElement | null>,
  active: boolean,
  onDismiss: () => void,
): void {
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

export function useChartWidth(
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
