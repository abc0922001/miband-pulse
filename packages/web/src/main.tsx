import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { resolveInitialLang } from './lib/connection';
import { ensureLocaleLoaded } from './lib/i18n';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .catch(() => undefined);
  });
}

// Recover once from stale Vite lazy-chunk URLs after a server upgrade (guarded against reload loops).
window.addEventListener('vite:preloadError', (event) => {
  try {
    const key = 'mp_preload_reload_ts';
    const last = Number(sessionStorage.getItem(key) || '0');
    if (Date.now() - last > 30_000) {
      sessionStorage.setItem(key, String(Date.now()));
      event.preventDefault();
      window.location.reload();
    }
  } catch {
    // ignore storage errors in private mode
  }
});

// Disable pinch-to-zoom on iOS Safari / standalone PWA via gesture events;
// Android & modern browsers respect CSS `touch-action: pan-x pan-y` without blocking every scroll frame.
const preventZoom = (event: Event) => {
  event.preventDefault();
};
document.addEventListener('gesturestart', preventZoom, { passive: false });
document.addEventListener('gesturechange', preventZoom, { passive: false });
document.addEventListener('gestureend', preventZoom, { passive: false });

async function mountApp(): Promise<void> {
  try {
    await ensureLocaleLoaded(resolveInitialLang());
  } catch {
    // Fall back to bundled English dictionary if chunk fails to load offline
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}

void mountApp();
