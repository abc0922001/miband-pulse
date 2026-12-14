import { useEffect, useRef, useState } from 'react';
import { ArrowDown, RefreshCw } from 'lucide-react';

interface PullToRefreshProps {
  enabled: boolean;
  refreshing: boolean;
  pullLabel: string;
  releaseLabel: string;
  refreshingLabel: string;
  onRefresh: () => Promise<void>;
  children: React.ReactNode;
}

const TRIGGER_THRESHOLD = 62;
const MAX_PULL = 96;
const HOLDING_HEIGHT = 48;

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, [data-no-ptr="true"]'));
}

export function PullToRefresh({
  enabled,
  refreshing,
  pullLabel,
  releaseLabel,
  refreshingLabel,
  onRefresh,
  children,
}: PullToRefreshProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [localRefreshing, setLocalRefreshing] = useState(false);

  const stateRef = useRef({
    armed: false,
    pulling: false,
    startX: 0,
    startY: 0,
    pullDistance: 0,
    ready: false,
    enabled,
    busy: false,
    onRefresh,
  });

  stateRef.current.enabled = enabled;
  stateRef.current.busy = refreshing || localRefreshing;
  stateRef.current.onRefresh = onRefresh;

  const applyVisualOffset = (offsetPx: number, animate: boolean) => {
    const contentEl = contentRef.current;
    const indicatorEl = indicatorRef.current;
    const transition = animate ? 'transform 200ms ease-out, opacity 200ms ease-out' : 'none';
    if (contentEl) {
      contentEl.style.willChange = offsetPx > 0 || animate ? 'transform' : 'auto';
      contentEl.style.transition = animate ? 'transform 200ms ease-out' : 'none';
      contentEl.style.transform = offsetPx > 0 ? `translate3d(0, ${offsetPx}px, 0)` : '';
      if (offsetPx <= 0 && animate) {
        window.setTimeout(() => {
          if (contentRef.current && !contentRef.current.style.transform) {
            contentRef.current.style.willChange = 'auto';
          }
        }, 220);
      }
    }
    if (indicatorEl) {
      const opacity = offsetPx <= 0 ? 0 : Math.min(1, offsetPx / 34);
      indicatorEl.style.transition = transition;
      indicatorEl.style.opacity = String(opacity);
      indicatorEl.style.transform = `translate3d(0, ${Math.max(0, offsetPx - HOLDING_HEIGHT)}px, 0)`;
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    function clearLock() {
      if (document.documentElement.dataset.gestureLock === 'ptr') {
        delete document.documentElement.dataset.gestureLock;
      }
    }

    function onTouchStart(e: TouchEvent) {
      const s = stateRef.current;
      if (!s.enabled || s.busy || e.touches.length !== 1) return;
      if (window.scrollY > 2) return;
      if (isInteractiveTarget(e.target)) return;

      s.armed = true;
      s.pulling = false;
      s.startX = e.touches[0].clientX;
      s.startY = e.touches[0].clientY;
      s.pullDistance = 0;
    }

    function onTouchMove(e: TouchEvent) {
      const s = stateRef.current;
      if (!s.armed || e.touches.length !== 1) return;
      if (document.documentElement.dataset.gestureLock === 'swipe') {
        s.armed = false;
        return;
      }

      const dx = e.touches[0].clientX - s.startX;
      const dy = e.touches[0].clientY - s.startY;

      if (!s.pulling) {
        if (dy <= 0 || Math.abs(dx) * 1.15 > dy) {
          s.armed = false;
          return;
        }
        if (dy > 8 && window.scrollY <= 2) {
          s.pulling = true;
          document.documentElement.dataset.gestureLock = 'ptr';
        } else {
          return;
        }
      }

      if (s.pulling) {
        if (dy <= 0) {
          s.pulling = false;
          s.pullDistance = 0;
          if (s.ready) {
            s.ready = false;
            setReady(false);
          }
          clearLock();
          applyVisualOffset(0, false);
          return;
        }
        if (e.cancelable) {
          e.preventDefault();
        }
        // Gentle rubber-band resistance driven purely via GPU transform (zero layout reflows)
        const damped = Math.min(MAX_PULL, Math.round(Math.pow(Math.max(0, dy - 8), 0.86) * 1.12));
        s.pullDistance = damped;
        const nextReady = damped >= TRIGGER_THRESHOLD;
        if (nextReady !== s.ready) {
          s.ready = nextReady;
          setReady(nextReady);
        }
        applyVisualOffset(damped, false);
      }
    }

    function onTouchCancel() {
      const s = stateRef.current;
      if (!s.armed && !s.pulling) return;
      s.armed = false;
      s.pulling = false;
      s.pullDistance = 0;
      if (s.ready) {
        s.ready = false;
        setReady(false);
      }
      clearLock();
      applyVisualOffset(0, true);
    }

    function onTouchEnd() {
      const s = stateRef.current;
      if (!s.armed && !s.pulling) return;
      const wasPulling = s.pulling;
      const finalDist = s.pullDistance;
      s.armed = false;
      s.pulling = false;
      s.pullDistance = 0;
      if (s.ready) {
        s.ready = false;
        setReady(false);
      }
      clearLock();

      if (wasPulling && finalDist >= TRIGGER_THRESHOLD && !s.busy) {
        setLocalRefreshing(true);
        applyVisualOffset(HOLDING_HEIGHT, true);
        void Promise.resolve(s.onRefresh()).finally(() => {
          setLocalRefreshing(false);
          applyVisualOffset(0, true);
        });
      } else {
        applyVisualOffset(0, true);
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

  const isActiveRefresh = localRefreshing;

  return (
    <div ref={containerRef} className="relative overflow-x-clip">
      <div
        ref={indicatorRef}
        aria-live="polite"
        style={{
          height: `${HOLDING_HEIGHT}px`,
          opacity: isActiveRefresh ? 1 : 0,
          transform: `translate3d(0, ${isActiveRefresh ? 0 : -HOLDING_HEIGHT}px, 0)`,
        }}
        className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-center will-change-transform"
      >
        <div
          className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-medium shadow-xs ${
            isActiveRefresh || ready
              ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300'
              : 'border-zinc-200/90 bg-white/90 text-zinc-600 dark:border-white/10 dark:bg-zinc-900/90 dark:text-zinc-300'
          }`}
        >
          {isActiveRefresh ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ArrowDown
              className={`h-3.5 w-3.5 transition-transform duration-150 ${
                ready ? 'rotate-180' : ''
              }`}
            />
          )}
          <span>
            {isActiveRefresh ? refreshingLabel : ready ? releaseLabel : pullLabel}
          </span>
        </div>
      </div>
      <div ref={contentRef}>
        {children}
      </div>
    </div>
  );
}
