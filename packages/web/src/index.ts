export { App } from './App';
export { ErrorBoundary } from './components/ErrorBoundary';
export {
  collectAnalyticsSnapshot,
  isDailySnapshotReady,
  sanitizeAnalyticsDeviceModel,
  trackHeartbeat,
  trackMiRegionChanged,
  UMAMI_ENDPOINT,
  UMAMI_HOSTNAME,
  UMAMI_WEBSITE_ID,
  type AnalyticsApiSource,
  type HeartbeatSnapshot,
} from './lib/analytics';
export {
  getLocalApiAdapter,
  isStandaloneMobile,
  registerLocalApiAdapter,
  type LocalApiAdapter,
  type MobilePlatform,
  type MobileSyncPhase,
  type MobileSyncState,
} from './lib/localAdapter';
export type { PingResult } from './lib/api';
export type { Theme } from './lib/theme';
export { ensureLocaleLoaded } from './lib/i18n';
export { resolveInitialLang } from './lib/connection';
