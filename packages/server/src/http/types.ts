import type { AuthChallengeStore } from '@miband-pulse/core';
import type { AuthMethod, BearerAuthManager } from '../auth/bearer.js';
import type { AppConfig } from '../config.js';
import type { PulseDatabase, UserRole } from '../storage/db.js';
import type { SyncScheduler } from '../sync/scheduler.js';
import type { ResponseCache } from './cache.js';

export type AppEnv = {
  Variables: {
    userId: string;
    userRole: UserRole;
    authMethod: AuthMethod;
  };
};

export interface CreateAppContext {
  config: AppConfig;
  db: PulseDatabase;
  auth: BearerAuthManager;
  scheduler: SyncScheduler;
  staticWebDir?: string;
}

export interface RouteDeps {
  config: AppConfig;
  db: PulseDatabase;
  auth: BearerAuthManager;
  scheduler: SyncScheduler;
  cache: ResponseCache;
  challengeStore: AuthChallengeStore;
  bootNonce: string;
  serviceVersion: string;
}
