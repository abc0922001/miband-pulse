import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface DateSwipeContainerProps {
  dateKey: string;
  canGoNext: boolean;
  prevLabel: string;
  nextLabel: string;
  atLatestLabel: string;
  onPrevDay: () => void;
  onNextDay: () => void;
  children: React.ReactNode;
}

const EDGE_GUARD_PX = 24;
const COMMIT_OFFSET_PX = 52;
const MAX_OFFSET_PX = 76;
const MAX_BLOCKED_OFFSET_PX = 24;
const FLICK_MIN_DX = 28;
const FLICK_MIN_VELOCITY = 0.35; // px / ms

function hasHorizontalScrollableAncestor(el: HTMLElement | null, boundary: HTMLElement): boolean {
  let node = el;
  while (node && node !== boundary) {
    const style = window.getComputedStyle(node);
    const overflowX = style.overflowX;
    if (
      (overflowX === 'auto' || overflowX === 'scroll') &&
      node.scrollWidth > node.clientWidth + 2
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

function isExcludedTarget(target: EventTarget | null, boundary: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      '[data-no-swipe="true"], svg, input, textarea, select, [role="dialog"]',
    )
  ) {
    return true;
  }
  if (target instanceof HTMLElement && hasHorizontalScrollableAncestor(target, boundary)) {
    return true;
  }
  return false;
}

export function DateSwipeContainer({
  dateKey,
  canGoNext,
  prevLabel,
  nextLabel,
  atLatestLabel,
  onPrevDay,
  onNextDay,
  children,
}: DateSwipeContainerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [enterDir, setEnterDir] = useState<'prev' | 'next' | null>(null);

  const stateRef = useRef({
    armed: false,
    swiping: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    rawDx: 0,
    offsetX: 0,
    canGoNext,
    onPrevDay,
    onNextDay,
  });

  stateRef.current.canGoNext = canGoNext;
  stateRef.current.onPrevDay = onPrevDay;
  stateRef.current.onNextDay = onNextDay;

  useEffect(() => {
    if (!enterDir) return;
    const timer = window.setTimeout(() => setEnterDir(null), 240);
    return () => window.clearTimeout(timer);
  }, [enterDir, dateKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    function onTouchStart(e: TouchEvent) {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      // Preserve OS edge-back gestures near left/right viewport edges
      if (
        touch.clientX < EDGE_GUARD_PX ||
        touch.clientX > window.innerWidth - EDGE_GUARD_PX
      ) {
        return;
      }
      if (isExcludedTarget(e.target, el!)) return;

      const s = stateRef.current;
      s.armed = true;
      s.swiping = false;
      s.startX = touch.clientX;
      s.startY = touch.clientY;
      s.startTime = performance.now();
      s.rawDx = 0;
      s.offsetX = 0;
    }

    function onTouchMove(e: TouchEvent) {
      const s = stateRef.current;
      if (!s.armed || e.touches.length !== 1) return;
      if (document.documentElement.dataset.gestureLock === 'ptr') {
        s.armed = false;
        return;
      }

      const dx = e.touches[0].clientX - s.startX;
      const dy = e.touches[0].clientY - s.startY;

      if (!s.swiping) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
          s.armed = false;
          return;
        }
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.45) {
          s.swiping = true;
          document.documentElement.dataset.gestureLock = 'swipe';
          setIsDragging(true);
        } else {
          return;
        }
      }

      if (s.swiping) {
        if (e.cancelable) {
          e.preventDefault();
        }
        s.rawDx = dx;
        let damped: number;
        if (dx < 0 && !s.canGoNext) {
          // Gentle boundary resistance when already viewing Today
          damped = -Math.min(
            MAX_BLOCKED_OFFSET_PX,
            Math.round(Math.pow(Math.max(0, Math.abs(dx) - 8), 0.65) * 1.35),
          );
        } else {
          const sign = dx >= 0 ? 1 : -1;
          damped =
            sign *
            Math.min(
              MAX_OFFSET_PX,
              Math.round(Math.pow(Math.max(0, Math.abs(dx) - 8), 0.84) * 1.15),
            );
        }
        s.offsetX = damped;
        setOffsetX(damped);
      }
    }

    function clearLock() {
      if (document.documentElement.dataset.gestureLock === 'swipe') {
        delete document.documentElement.dataset.gestureLock;
      }
    }

    function onTouchCancel() {
      const s = stateRef.current;
      if (!s.armed && !s.swiping) return;
      s.armed = false;
      s.swiping = false;
      s.rawDx = 0;
      s.offsetX = 0;
      clearLock();
      setIsDragging(false);
      setOffsetX(0);
    }

    function onTouchEnd() {
      const s = stateRef.current;
      if (!s.armed && !s.swiping) return;
      const wasSwiping = s.swiping;
      const finalRawDx = s.rawDx;
      const finalOffset = s.offsetX;
      const elapsed = Math.max(1, performance.now() - s.startTime);
      const velocity = Math.abs(finalRawDx) / elapsed;

      s.armed = false;
      s.swiping = false;
      s.rawDx = 0;
      s.offsetX = 0;
      clearLock();
      setIsDragging(false);
      setOffsetX(0);

      if (!wasSwiping) return;

      const committedPrev =
        finalRawDx > 0 &&
        (finalOffset >= COMMIT_OFFSET_PX ||
          (finalRawDx >= FLICK_MIN_DX && velocity >= FLICK_MIN_VELOCITY));

      const committedNext =
        finalRawDx < 0 &&
        s.canGoNext &&
        (Math.abs(finalOffset) >= COMMIT_OFFSET_PX ||
          (Math.abs(finalRawDx) >= FLICK_MIN_DX && velocity >= FLICK_MIN_VELOCITY));

      if (committedPrev) {
        setEnterDir('prev');
        s.onPrevDay();
      } else if (committedNext) {
        setEnterDir('next');
        s.onNextDay();
      }
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });

    return () => {
      clearLock();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, []);

  const draggingPrev = offsetX > 10;
  const draggingNext = offsetX < -10;
  const readyPrev = offsetX >= COMMIT_OFFSET_PX;
  const readyNext = canGoNext && offsetX <= -COMMIT_OFFSET_PX;

  const animClass =
    enterDir === 'prev'
      ? 'animate-day-in-prev'
      : enterDir === 'next'
        ? 'animate-day-in-next'
        : '';

  return (
    <div ref={containerRef} className="relative overflow-x-clip">
      {/* Left floating edge pill when swiping right to previous day (portaled so parent transforms never trap fixed positioning) */}
      {draggingPrev &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed left-3 top-1/2 z-30 -translate-y-1/2"
          >
            <div
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold shadow-md backdrop-blur-md transition-colors ${
                readyPrev
                  ? 'border-emerald-500/40 bg-emerald-500 text-white dark:border-emerald-400/40 dark:bg-emerald-400 dark:text-zinc-950'
                  : 'border-zinc-200/90 bg-white/90 text-zinc-700 dark:border-white/15 dark:bg-zinc-900/90 dark:text-zinc-200'
              }`}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>{prevLabel}</span>
            </div>
          </div>,
          document.body,
        )}

      {/* Right floating edge pill when swiping left to next day (or boundary hint on Today) */}
      {draggingNext &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed right-3 top-1/2 z-30 -translate-y-1/2"
          >
            <div
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold shadow-md backdrop-blur-md transition-colors ${
                !canGoNext
                  ? 'border-zinc-200/90 bg-white/85 text-zinc-400 dark:border-white/10 dark:bg-zinc-900/85 dark:text-zinc-500'
                  : readyNext
                    ? 'border-emerald-500/40 bg-emerald-500 text-white dark:border-emerald-400/40 dark:bg-emerald-400 dark:text-zinc-950'
                    : 'border-zinc-200/90 bg-white/90 text-zinc-700 dark:border-white/15 dark:bg-zinc-900/90 dark:text-zinc-200'
              }`}
            >
              <span>{canGoNext ? nextLabel : atLatestLabel}</span>
              {canGoNext && <ChevronRight className="h-3.5 w-3.5" />}
            </div>
          </div>,
          document.body,
        )}

      <div
        style={
          offsetX !== 0
            ? { transform: `translate3d(${offsetX}px, 0, 0)` }
            : undefined
        }
        className={`${animClass} ${
          isDragging ? 'will-change-transform' : 'transition-transform duration-200 ease-out'
        }`}
      >
        {children}
      </div>
    </div>
  );
}
