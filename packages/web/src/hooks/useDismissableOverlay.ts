import { type RefObject, useEffect, useRef } from 'react';

export interface UseDismissableOverlayOptions {
  /** Whether the overlay is currently open. */
  open: boolean;
  /** Callback invoked when the overlay should dismiss. */
  onDismiss: () => void;
  /** Refs considered "inside" the overlay (outside pointer events trigger dismiss). */
  refs: ReadonlyArray<RefObject<HTMLElement | null>>;
  /** Stop Escape key propagation to outer listeners. */
  stopEscapePropagation?: boolean;
  /** Stop immediate propagation on Android/Capacitor `miband-pulse:back` events. */
  stopBackImmediatePropagation?: boolean;
  /** Optional scroll dismissal handler (e.g. for floating tooltips). */
  dismissOnOutsideScroll?: boolean;
  /** Ref whose internal scrolling should NOT dismiss when `dismissOnOutsideScroll` is true. */
  scrollableRef?: RefObject<HTMLElement | null>;
}

/**
 * Shared dismiss hook for popovers, dropdowns, and tooltips:
 * handles outside pointerdown, Escape key, and Capacitor hardware back (`miband-pulse:back`).
 */
export function useDismissableOverlay({
  open,
  onDismiss,
  refs,
  stopEscapePropagation = false,
  stopBackImmediatePropagation = true,
  dismissOnOutsideScroll = false,
  scrollableRef,
}: UseDismissableOverlayOptions): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const refsRef = useRef(refs);
  refsRef.current = refs;

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      for (const ref of refsRef.current) {
        if (ref.current?.contains(target)) return;
      }
      onDismissRef.current();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (stopEscapePropagation) e.stopPropagation();
        onDismissRef.current();
      }
    };

    const handleNativeBack = (e: Event) => {
      e.preventDefault();
      if (stopBackImmediatePropagation) {
        e.stopImmediatePropagation();
      }
      onDismissRef.current();
    };

    const handleScroll = (e: Event) => {
      if (
        scrollableRef?.current &&
        e.target instanceof Node &&
        scrollableRef.current.contains(e.target)
      ) {
        return;
      }
      onDismissRef.current();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('miband-pulse:back', handleNativeBack, true);
    if (dismissOnOutsideScroll) {
      window.addEventListener('scroll', handleScroll, true);
    }

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('miband-pulse:back', handleNativeBack, true);
      if (dismissOnOutsideScroll) {
        window.removeEventListener('scroll', handleScroll, true);
      }
    };
  }, [open, stopEscapePropagation, stopBackImmediatePropagation, dismissOnOutsideScroll, scrollableRef]);
}
