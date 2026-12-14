export type ThemeMode = 'light' | 'dark';

export type UserRole = 'admin' | 'member';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: number;
  hasPassword: boolean;
}

export interface PingResult {
  ok: boolean;
  service: string;
  authRequired: boolean;
  hasPasswordAuth: boolean;
  authenticated: boolean;
  multiUser: boolean;
  userCount: number;
  user: AuthUser | null;
}

export type MobilePlatform = 'android' | 'ios' | 'web';

export type MobileSyncPhase = 'quick' | 'backfill' | 'manual' | 'auto';

export interface MobileSyncState {
  syncing: boolean;
  phase: MobileSyncPhase | null;
  days: number | null;
}

/**
 * Runtime contract implemented by standalone Capacitor mobile apps so `@miband-pulse/web`
 * can execute all `/api/*` requests locally without coupling mobile native code to the UI package.
 */
export interface LocalApiAdapter {
  mode: 'mobile';
  platform: MobilePlatform;
  ping(): Promise<PingResult>;
  request<T>(path: string, init?: RequestInit): Promise<T>;
  onThemeChange?(theme: ThemeMode): void;
  subscribeDataUpdated?(listener: () => void): () => void;
  getSyncState?(): MobileSyncState;
  getAppVersion?(): Promise<string>;
  clearLocalData?(): Promise<void>;
}
