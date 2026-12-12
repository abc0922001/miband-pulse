import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

interface InfoTipProps {
  text: string;
  align?: 'left' | 'center' | 'right';
}

interface TipPosition {
  top: number;
  left: number;
  width: number;
}

const EDGE_MARGIN = 12;
const TOP_SAFE = 60;
const BOTTOM_SAFE = 72;

export function InfoTip({ text, align = 'center' }: InfoTipProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<TipPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tipWidth = Math.min(264, vw - EDGE_MARGIN * 2);

    let left: number;
    if (align === 'left') {
      left = rect.left;
    } else if (align === 'right') {
      left = rect.right - tipWidth;
    } else {
      left = rect.left + rect.width / 2 - tipWidth / 2;
    }
    left = Math.max(EDGE_MARGIN, Math.min(vw - tipWidth - EDGE_MARGIN, left));

    const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom;
    const topSafe =
      headerBottom != null && Number.isFinite(headerBottom) && headerBottom > 0
        ? Math.max(TOP_SAFE, Math.ceil(headerBottom) + 6)
        : TOP_SAFE;
    const estimatedHeight = Math.min(tipRef.current?.offsetHeight ?? 96, vh * 0.55);
    const spaceBelow = vh - BOTTOM_SAFE - rect.bottom;
    const spaceAbove = rect.top - topSafe;
    let top: number;
    if (spaceBelow >= estimatedHeight + 10 || spaceBelow >= spaceAbove) {
      top = Math.min(rect.bottom + 8, vh - BOTTOM_SAFE - estimatedHeight);
    } else {
      top = rect.top - estimatedHeight - 8;
    }
    top = Math.max(topSafe, top);

    setPos({ top, left, width: tipWidth });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (buttonRef.current?.contains(target) || tipRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    function handleScroll(e: Event) {
      if (tipRef.current && e.target instanceof Node && tipRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    }
    function handleNativeBack(e: Event) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
    }
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('miband-pulse:back', handleNativeBack, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('miband-pulse:back', handleNativeBack, true);
    };
  }, [open, updatePosition]);

  return (
    <span
      className="inline-flex items-center align-middle"
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setOpen(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-label={text}
        aria-expanded={open}
        className="relative inline-flex h-4 w-4 items-center justify-center rounded-full text-zinc-400 transition before:absolute before:-inset-2.5 before:content-[''] hover:text-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-500 dark:hover:text-zinc-200"
      >
        <Info className="h-3.5 w-3.5" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            style={
              pos
                ? { top: pos.top, left: pos.left, width: pos.width }
                : { top: -9999, left: -9999, width: 256 }
            }
            className="fixed z-50 max-h-[55vh] overflow-y-auto whitespace-normal break-words rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-left text-xs font-normal normal-case tracking-normal leading-relaxed text-zinc-700 shadow-xl dark:border-white/15 dark:bg-zinc-900 dark:text-zinc-200"
          >
            {text}
          </div>,
          document.body,
        )}
    </span>
  );
}
