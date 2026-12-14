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
    });
    this.onMutate(userId);
  }

  /** Used inside an existing outer transaction (e.g. `commitSyncBatch`). */
  saveMiCredentialsInTx(creds: MiCredentials, userId: string): void {
    const encrypted = encryptString(JSON.stringify(creds), this.masterKey);
    this.kv.setUserKv(userId, 'mi_credentials', encrypted);
    this.kv.setUserKv(userId, 'mi_device_id', creds.deviceId);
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
    this.kv.deleteUserKv(userId, 'mi_credentials');
    this.onMutate(userId);
  }

  getStableDeviceId(userId = DEFAULT_USER_ID): string | null {
    return this.kv.getUserKv(userId, 'mi_device_id');
  }
}
