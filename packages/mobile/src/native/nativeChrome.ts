import { App } from '@capacitor/app';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import type { ThemeMode } from '@miband-pulse/core';

export function syncNativeStatusBar(theme: ThemeMode): void {
  if (!Capacitor.isNativePlatform()) return;
  const style = theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light;
  // Capacitor 8 built-in SystemBars updates both status bar and Android navigation bar,
  // persists across Android configuration changes, and avoids StatusBar.swift viewDidAppear resets.
  void SystemBars.setStyle({ style }).catch(() => undefined);
}

export function attachNativeBackButtonHandler(): void {
  if (Capacitor.getPlatform() !== 'android') return;
  void App.addListener('backButton', ({ canGoBack }) => {
    const backEvent = new CustomEvent('miband-pulse:back', { cancelable: true });
    const notPrevented = window.dispatchEvent(backEvent);
    if (!notPrevented) {
      // Handled by React UI (e.g. closed popover or returned to Today tab)
      return;
    }
    if (canGoBack) {
      window.history.back();
    } else {
      // Minimize rather than killing the Activity so active 60d backfills finish cleanly
      void App.minimizeApp().catch(() => App.exitApp());
    }
  });
}

export function hideNativeSplashScreen(): void {
  if (!Capacitor.isNativePlatform()) return;
  void SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => undefined);
}

export async function getNativeAppVersion(): Promise<string> {
  const fallback = import.meta.env.VITE_APP_VERSION || '0.0.0';
  if (!Capacitor.isNativePlatform()) return fallback;
  try {
    const info = await App.getInfo();
    return info.version?.trim() || fallback;
  } catch {
    return fallback;
  }
}
