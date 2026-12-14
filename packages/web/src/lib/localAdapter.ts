import type { LocalApiAdapter } from '@miband-pulse/core/contracts';

export type {
  LocalApiAdapter,
  MobilePlatform,
  MobileSyncPhase,
  MobileSyncState,
} from '@miband-pulse/core/contracts';

export const IS_MOBILE_BUILD: boolean = import.meta.env.VITE_MOBILE_BUILD === 'true';

let activeAdapter: LocalApiAdapter | null = null;

export function registerLocalApiAdapter(adapter: LocalApiAdapter | null): void {
  activeAdapter = adapter;
}

export function getLocalApiAdapter(): LocalApiAdapter | null {
  return activeAdapter;
}

export function isStandaloneMobile(): boolean {
  return IS_MOBILE_BUILD || activeAdapter !== null;
}
