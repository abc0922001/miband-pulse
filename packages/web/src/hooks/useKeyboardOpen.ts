import { useEffect, useState } from 'react';

/**
 * Tracks whether an on-screen soft keyboard is open so fixed bottom navigation
 * bars can hide cleanly (handles Android `adjustResize` & orientation flips).
 */
export function useKeyboardOpen(): boolean {
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    let focusOutRaf: number | null = null;
    let lastWidth = Math.round(vv.width);
    let baselineHeight = Math.max(window.innerHeight, vv.height);

    const updateKeyboard = () => {
      const curWidth = Math.round(vv.width);
      if (Math.abs(curWidth - lastWidth) > 40) {
        lastWidth = curWidth;
        baselineHeight = Math.max(window.innerHeight, vv.height);
      } else if (vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }
      const active = document.activeElement;
      const isTextInput =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement;
      setKeyboardOpen(isTextInput && vv.height < baselineHeight * 0.78);
    };

    const onFocusOut = () => {
      if (focusOutRaf !== null) window.cancelAnimationFrame(focusOutRaf);
      focusOutRaf = window.requestAnimationFrame(() => {
        focusOutRaf = null;
        updateKeyboard();
      });
    };

    vv.addEventListener('resize', updateKeyboard);
    document.addEventListener('focusin', updateKeyboard);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      if (focusOutRaf !== null) window.cancelAnimationFrame(focusOutRaf);
      vv.removeEventListener('resize', updateKeyboard);
      document.removeEventListener('focusin', updateKeyboard);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  return keyboardOpen;
}
