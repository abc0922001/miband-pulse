import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  App,
  ensureLocaleLoaded,
  ErrorBoundary,
  registerLocalApiAdapter,
  resolveInitialLang,
} from '@miband-pulse/web';
import './mobile.css';
import { createCapacitorHttpTransport } from './native/capacitorHttpTransport';
import { createMobileBackendAdapter } from './native/mobileBackend';
import {
  attachNativeBackButtonHandler,
  getNativeAppVersion,
  hideNativeSplashScreen,
  syncNativeStatusBar,
} from './native/nativeChrome';
import { NativeSecureCredentialStore } from './native/secureCredentials';
import { createDefaultHealthStore } from './native/sqliteStore';

// Disable iOS WKWebView pinch gesture while keeping CSS touch-action smooth (no non-passive touchmove overhead).
const preventZoom = (event: Event) => {
  event.preventDefault();
};
document.addEventListener('gesturestart', preventZoom, { passive: false });
document.addEventListener('gesturechange', preventZoom, { passive: false });
document.addEventListener('gestureend', preventZoom, { passive: false });

function renderStorageErrorScreen(errorMessage: string): void {
  const rootEl = document.getElementById('root');
  if (!rootEl) return;
  createRoot(rootEl).render(
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-100 p-6 text-center text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <div className="max-w-sm rounded-2xl border border-rose-500/30 bg-white p-6 shadow-sm dark:bg-zinc-900">
        <h1 className="text-base font-semibold">Unable to Open Local Storage</h1>
        <p className="mt-2 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          {errorMessage || 'On-device SQLite storage failed to initialize.'}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950"
        >
          Retry
        </button>
      </div>
    </div>,
  );
}

async function bootstrapMobileApp(): Promise<void> {
  try {
    const localeReady = ensureLocaleLoaded(resolveInitialLang()).catch(() => undefined);
    const store = createDefaultHealthStore();
    const credentials = new NativeSecureCredentialStore();
    const transport = createCapacitorHttpTransport();

    const { adapter, syncManager } = createMobileBackendAdapter({
      store,
      credentials,
      transport,
      onThemeChange: syncNativeStatusBar,
      getAppVersion: getNativeAppVersion,
    });

    registerLocalApiAdapter(adapter);
    attachNativeBackButtonHandler();

    // Sync initial status bar style right away
    const isDark = document.documentElement.classList.contains('dark');
    syncNativeStatusBar(isDark ? 'dark' : 'light');

    try {
      await Promise.all([store.init(), localeReady]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[MiBand Pulse Mobile] Failed to initialize on-device SQLite:', msg);
      renderStorageErrorScreen(msg);
      return;
    }

    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>,
    );

    // Defer lifecycle auto-sync slightly so the initial Today render paints immediately
    window.requestAnimationFrame(() => {
      window.setTimeout(() => syncManager.attachLifecycleHooks(), 150);
    });
  } finally {
    hideNativeSplashScreen();
  }
}

void bootstrapMobileApp();
