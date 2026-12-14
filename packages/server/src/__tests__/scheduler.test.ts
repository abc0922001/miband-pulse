import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

describe('SyncScheduler & stale sync status recovery', () => {
  it('recovers stale syncing status to ok when lastSyncAt exists, and idle when never synced', () => {
    const db = new PulseDatabase(':memory:', crypto.randomBytes(32));
    try {
      db.saveSyncStatus({
        lastSyncAt: 1_760_000_000,
        lastSyncStatus: 'syncing',
        lastSyncError: null,
        consecutiveFailures: 0,
        authExpired: false,
      });
      const u2 = db.createUser({ username: 'member2', displayName: 'Member 2', role: 'member' });
      db.saveSyncStatus(
        {
          lastSyncAt: null,
          lastSyncStatus: 'syncing',
          lastSyncError: null,
          consecutiveFailures: 0,
          authExpired: false,
        },
        u2.id,
      );

      db.resetStaleSyncingStatuses();

      expect(db.getSyncStatus('default').lastSyncStatus).toBe('ok');
      expect(db.getSyncStatus(u2.id).lastSyncStatus).toBe('idle');
    } finally {
      db.close();
    }
  });

  it('clears authExpired and consecutiveFailures on resetAuthStatus after re-login', () => {
    const db = new PulseDatabase(':memory:', crypto.randomBytes(32));
    try {
      db.saveSyncStatus({
        lastSyncAt: 1_760_000_000,
        lastSyncStatus: 'error',
        lastSyncError: 'Xiaomi session expired',
        consecutiveFailures: 3,
        authExpired: true,
      });
      const scheduler = new SyncScheduler(db, 'Asia/Taipei', 60);
      scheduler.resetAuthStatus('default');

      const after = db.getSyncStatus('default');
      expect(after.authExpired).toBe(false);
      expect(after.consecutiveFailures).toBe(0);
      expect(after.lastSyncError).toBeNull();
      expect(after.lastSyncStatus).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('aborts queued syncNow cleanly if scheduler shuts down or credential epoch advances', async () => {
    const db = new PulseDatabase(':memory:', crypto.randomBytes(32));
    try {
      const scheduler = new SyncScheduler(db, 'Asia/Taipei', 60);
      scheduler.invalidateAllSyncs();
      const res = await scheduler.syncNow(7, 'default', { incremental: true });
      expect(res.heartRate).toBe(0);
      expect(res.sleep).toBe(0);
    } finally {
      db.close();
    }
  });
});
