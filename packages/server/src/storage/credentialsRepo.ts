import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_USER_ID, type MiCredentials } from '@miband-pulse/core';
import type { KvRepository } from './kvRepo.js';
import { decryptString, encryptString } from './secret.js';

export class CredentialsRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly kv: KvRepository,
    private readonly masterKey: Buffer,
    private readonly onMutate: (userId: string) => void,
  ) {}

  saveMiCredentials(creds: MiCredentials, userId = DEFAULT_USER_ID): void {
    const encrypted = encryptString(JSON.stringify(creds), this.masterKey);
    this.kv.runInTransaction(() => {
      this.kv.setUserKv(userId, 'mi_credentials', encrypted);
      this.kv.setUserKv(userId, 'mi_device_id', creds.deviceId);
      if (creds.userId) {
        this.kv.setUserKv(userId, 'last_mi_user_id', creds.userId);
      }
    });
    this.onMutate(userId);
  }

  /** Used inside an existing outer transaction (e.g. `commitSyncBatch`). */
  saveMiCredentialsInTx(creds: MiCredentials, userId: string): void {
    const encrypted = encryptString(JSON.stringify(creds), this.masterKey);
    this.kv.setUserKv(userId, 'mi_credentials', encrypted);
    this.kv.setUserKv(userId, 'mi_device_id', creds.deviceId);
    if (creds.userId) {
      this.kv.setUserKv(userId, 'last_mi_user_id', creds.userId);
    }
  }

  hasMiCredentials(userId = DEFAULT_USER_ID): boolean {
    const row = this.db
      .prepare("SELECT 1 as found FROM user_kv WHERE user_id = ? AND key = 'mi_credentials' LIMIT 1")
      .get(userId) as { found: number } | undefined;
    return Boolean(row?.found);
  }

  loadMiCredentials(userId = DEFAULT_USER_ID): MiCredentials | null {
    const encrypted = this.kv.getUserKv(userId, 'mi_credentials');
    if (!encrypted) return null;
    try {
      return JSON.parse(decryptString(encrypted, this.masterKey)) as MiCredentials;
    } catch {
      return null;
    }
  }

  clearMiCredentials(userId = DEFAULT_USER_ID): void {
    // Backfill `last_mi_user_id` from existing encrypted credentials (for databases upgraded
    // from <= v0.2.6) before deleting `mi_credentials`, so re-binding a different Xiaomi
    // account after logout still clears the prior Xiaomi account's health telemetry.
    const existingLast = this.kv.getUserKv(userId, 'last_mi_user_id');
    const existingUid = !existingLast ? this.loadMiCredentials(userId)?.userId : null;
    this.kv.runInTransaction(() => {
      if (existingUid) {
        this.kv.setUserKv(userId, 'last_mi_user_id', existingUid);
      }
      this.kv.deleteUserKv(userId, 'mi_credentials');
    });
    this.onMutate(userId);
  }

  getLastMiUserId(userId = DEFAULT_USER_ID): string | null {
    const stored = this.kv.getUserKv(userId, 'last_mi_user_id');
    if (stored) return stored;
    return this.loadMiCredentials(userId)?.userId ?? null;
  }

  getStableDeviceId(userId = DEFAULT_USER_ID): string | null {
    return this.kv.getUserKv(userId, 'mi_device_id');
  }

  clearStableDeviceId(userId = DEFAULT_USER_ID): void {
    this.kv.deleteUserKv(userId, 'mi_device_id');
  }
}
