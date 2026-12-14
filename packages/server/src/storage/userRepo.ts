import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_USER_ID,
  DEFAULT_USER_PROFILE,
  EMPTY_SYNC_STATUS,
  normalizeUserProfilePatch,
  recoverStaleSyncStatus,
  type SyncStatusInfo,
  type UserProfileSettings,
  type UserRole,
} from '@miband-pulse/core';
import type { KvRepository } from './kvRepo.js';
import { decryptString, encryptString } from './secret.js';

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: number;
  hasPassword: boolean;
}

export interface StoredUserRow extends UserRecord {
  passwordHash: string | null;
}

export interface UserSyncMetaRow extends UserRecord {
  miConnected: boolean;
  syncStatus: SyncStatusInfo;
  hasCustomSyncInterval: boolean;
  syncIntervalMinutes: number;
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/i;

export class UserRepository {
  private hasAnyPasswordCache: boolean | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly kv: KvRepository,
    private readonly masterKey: Buffer,
    private readonly onMutate: (userId: string) => void,
    private readonly onDelete: (userId: string) => void,
  ) {}

  private mapStoredUser(row: {
    id: string;
    username: string;
    display_name: string;
    password_hash: string | null;
    role: string;
    created_at: number;
  }): StoredUserRow {
    const role: UserRole = row.role === 'admin' ? 'admin' : 'member';
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role,
      createdAt: row.created_at,
      hasPassword: Boolean(row.password_hash),
      passwordHash: row.password_hash,
    };
  }

  listUsers(): UserRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, username, display_name, password_hash, role, created_at
         FROM users
         ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, created_at ASC`,
      )
      .all() as Array<{
      id: string;
      username: string;
      display_name: string;
      password_hash: string | null;
      role: string;
      created_at: number;
    }>;
    return rows.map((r) => {
      const mapped = this.mapStoredUser(r);
      const { passwordHash: _omit, ...pub } = mapped;
      return pub;
    });
  }

  /**
   * Single-query JOIN returning every user with their Mi connection flag, sync status,
   * and effective sync interval (eliminates N+1 queries in `/api/users` and `SyncScheduler`).
   */
  listUsersWithSyncMeta(defaultSyncIntervalMinutes = DEFAULT_USER_PROFILE.syncIntervalMinutes): UserSyncMetaRow[] {
    const rows = this.db
      .prepare(
        `SELECT
           u.id, u.username, u.display_name, u.password_hash, u.role, u.created_at,
           CASE WHEN cred.value IS NOT NULL THEN 1 ELSE 0 END AS mi_connected,
           st.value AS sync_status_json,
           prof.value AS user_profile_json
         FROM users u
         LEFT JOIN user_kv cred ON cred.user_id = u.id AND cred.key = 'mi_credentials'
         LEFT JOIN user_kv st   ON st.user_id = u.id   AND st.key = 'sync_status'
         LEFT JOIN user_kv prof ON prof.user_id = u.id AND prof.key = 'user_profile'
         ORDER BY CASE WHEN u.id = 'default' THEN 0 ELSE 1 END, u.created_at ASC`,
      )
      .all() as Array<{
      id: string;
      username: string;
      display_name: string;
      password_hash: string | null;
      role: string;
      created_at: number;
      mi_connected: number;
      sync_status_json: string | null;
      user_profile_json: string | null;
    }>;

    return rows.map((r) => {
      const mapped = this.mapStoredUser(r);
      const { passwordHash: _omit, ...pub } = mapped;

      let syncStatus: SyncStatusInfo = { ...EMPTY_SYNC_STATUS };
      if (r.sync_status_json) {
        try {
          syncStatus = JSON.parse(r.sync_status_json) as SyncStatusInfo;
        } catch {
          syncStatus = { ...EMPTY_SYNC_STATUS };
        }
      }

      let hasCustomSyncInterval = false;
      let syncIntervalMinutes = defaultSyncIntervalMinutes;
      if (r.user_profile_json) {
        try {
          const parsed = JSON.parse(r.user_profile_json) as Partial<UserProfileSettings>;
          if (typeof parsed.syncIntervalMinutes === 'number') {
            hasCustomSyncInterval = true;
            syncIntervalMinutes = parsed.syncIntervalMinutes;
          }
        } catch {
          // ignore malformed JSON
        }
      }

      return {
        ...pub,
        miConnected: Boolean(r.mi_connected),
        syncStatus,
        hasCustomSyncInterval,
        syncIntervalMinutes,
      };
    });
  }

  getUserById(id: string): StoredUserRow | null {
    const row = this.db
      .prepare(
        'SELECT id, username, display_name, password_hash, role, created_at FROM users WHERE id = ?',
      )
      .get(id) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string | null;
          role: string;
          created_at: number;
        }
      | undefined;
    return row ? this.mapStoredUser(row) : null;
  }

  getUserByUsername(username: string): StoredUserRow | null {
    const normalized = username.trim();
    if (!normalized) return null;
    const row = this.db
      .prepare(
        'SELECT id, username, display_name, password_hash, role, created_at FROM users WHERE username = ?',
      )
      .get(normalized) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string | null;
          role: string;
          created_at: number;
        }
      | undefined;
    return row ? this.mapStoredUser(row) : null;
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  hasAnyUserPassword(): boolean {
    if (this.hasAnyPasswordCache !== null) return this.hasAnyPasswordCache;
    const row = this.db
      .prepare("SELECT 1 as found FROM users WHERE password_hash IS NOT NULL AND password_hash != '' LIMIT 1")
      .get() as { found: number } | undefined;
    this.hasAnyPasswordCache = Boolean(row?.found);
    return this.hasAnyPasswordCache;
  }

  private countAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'")
      .get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  createUser(input: {
    username: string;
    displayName: string;
    passwordHash?: string | null;
    role?: UserRole;
  }): UserRecord {
    const username = input.username.trim().toLowerCase();
    const displayName = input.displayName.trim();
    if (!USERNAME_RE.test(username)) {
      throw new Error('Username must be 2–32 characters (letters, digits, _ or -).');
    }
    if (!displayName) {
      throw new Error('Display name is required.');
    }
    if (displayName.length > 64) {
      throw new Error('Display name must be 64 characters or fewer.');
    }
    if (this.getUserByUsername(username)) {
      throw new Error(`Username "${username}" is already taken.`);
    }

    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const role: UserRole = input.role === 'admin' ? 'admin' : 'member';
    const createdAt = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, username, displayName, input.passwordHash ?? null, role, createdAt);
    this.hasAnyPasswordCache = null;

    const created = this.getUserById(id)!;
    const { passwordHash: _omit, ...pub } = created;
    return pub;
  }

  updateUser(
    id: string,
    patch: {
      username?: string;
      displayName?: string;
      passwordHash?: string | null;
      role?: UserRole;
      expectedPasswordHash?: string | null;
    },
  ): UserRecord {
    const existing = this.getUserById(id);
    if (!existing) {
      throw new Error('User not found.');
    }

    let nextUsername = existing.username;
    if (patch.username !== undefined) {
      const normalized = patch.username.trim().toLowerCase();
      if (!USERNAME_RE.test(normalized)) {
        throw new Error('Username must be 2–32 characters (letters, digits, _ or -).');
      }
      const conflict = this.getUserByUsername(normalized);
      if (conflict && conflict.id !== id) {
        throw new Error(`Username "${normalized}" is already taken.`);
      }
      nextUsername = normalized;
    }

    let nextDisplayName = existing.displayName;
    if (patch.displayName !== undefined) {
      const trimmed = patch.displayName.trim();
      if (!trimmed) {
        throw new Error('Display name cannot be empty.');
      }
      if (trimmed.length > 64) {
        throw new Error('Display name must be 64 characters or fewer.');
      }
      nextDisplayName = trimmed;
    }

    let nextRole = existing.role;
    if (patch.role !== undefined) {
      if (patch.role !== 'admin' && patch.role !== 'member') {
        throw new Error('Role must be either "admin" or "member".');
      }
      const candidate: UserRole = patch.role;
      if (existing.role === 'admin' && candidate !== 'admin' && this.countAdmins() <= 1) {
        throw new Error('Cannot demote the last admin account.');
      }
      nextRole = candidate;
    }

    const nextPasswordHash =
      patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash;

    if (patch.expectedPasswordHash !== undefined) {
      const res = this.db
        .prepare(
          `UPDATE users
           SET username = ?, display_name = ?, password_hash = ?, role = ?
           WHERE id = ? AND password_hash IS ?`,
        )
        .run(
          nextUsername,
          nextDisplayName,
          nextPasswordHash,
          nextRole,
          id,
          patch.expectedPasswordHash,
        );
      if (Number(res.changes) === 0) {
        const err = new Error('Account password was modified concurrently. Please sign in again.');
        err.name = 'PasswordConflictError';
        throw err;
      }
    } else {
      this.db
        .prepare(
          `UPDATE users
           SET username = ?, display_name = ?, password_hash = ?, role = ?
           WHERE id = ?`,
        )
        .run(nextUsername, nextDisplayName, nextPasswordHash, nextRole, id);
    }
    this.hasAnyPasswordCache = null;

    const updated = this.getUserById(id)!;
    const { passwordHash: _omit, ...pub } = updated;
    return pub;
  }

  deleteUser(id: string): boolean {
    if (id === DEFAULT_USER_ID) {
      throw new Error('Cannot delete the primary default admin account.');
    }
    const existing = this.getUserById(id);
    if (!existing) return false;
    if (existing.role === 'admin' && this.countAdmins() <= 1) {
      throw new Error('Cannot delete the last admin account.');
    }
    const result = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    this.hasAnyPasswordCache = null;
    this.onDelete(id);
    return Number(result.changes ?? 0) > 0;
  }

  // --- Per-User Personal API Token (for iOS Shortcuts export) ---

  getOrCreatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    const encrypted = this.kv.getUserKv(userId, 'personal_api_token');
    if (encrypted) {
      try {
        const token = decryptString(encrypted, this.masterKey);
        if (token) return token;
      } catch {
        // Rotate if unreadable
      }
    }
    return this.rotatePersonalApiToken(userId);
  }

  rotatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    const token = `mpk_${crypto.randomBytes(16).toString('hex')}`;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const encrypted = encryptString(token, this.masterKey);
    this.kv.runInTransaction(() => {
      this.kv.setUserKv(userId, 'personal_api_token', encrypted);
      this.kv.setUserKv(userId, 'personal_api_token_hash', tokenHash);
    });
    return token;
  }

  findUserIdByPersonalApiToken(token: string): string | null {
    const trimmed = token.trim();
    if (!trimmed) return null;
    const tokenHash = crypto.createHash('sha256').update(trimmed).digest('hex');
    const row = this.db
      .prepare("SELECT user_id FROM user_kv WHERE key = 'personal_api_token_hash' AND value = ?")
      .get(tokenHash) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  // --- User Profile & Sync Status ---

  getUserProfile(
    userId = DEFAULT_USER_ID,
    defaultSyncIntervalMinutes?: number,
  ): UserProfileSettings {
    const base: UserProfileSettings =
      defaultSyncIntervalMinutes !== undefined
        ? { ...DEFAULT_USER_PROFILE, syncIntervalMinutes: defaultSyncIntervalMinutes }
        : { ...DEFAULT_USER_PROFILE };
    const raw = this.kv.getUserKv(userId, 'user_profile');
    if (!raw) return base;
    try {
      return { ...base, ...(JSON.parse(raw) as Partial<UserProfileSettings>) };
    } catch {
      return base;
    }
  }

  saveUserProfile(
    partial: Partial<UserProfileSettings>,
    userId = DEFAULT_USER_ID,
    defaultSyncIntervalMinutes?: number,
  ): UserProfileSettings {
    const hadCustomInterval = this.hasCustomSyncInterval(userId);
    const current = this.getUserProfile(userId, defaultSyncIntervalMinutes);
    const next = normalizeUserProfilePatch(current, partial);

    // Keep env SYNC_INTERVAL_MINUTES active unless the user explicitly overrides it to a distinct value.
    const explicitInterval =
      Object.prototype.hasOwnProperty.call(partial, 'syncIntervalMinutes') &&
      partial.syncIntervalMinutes !== undefined;
    const shouldPersistInterval =
      hadCustomInterval ||
      (explicitInterval &&
        (defaultSyncIntervalMinutes === undefined ||
          next.syncIntervalMinutes !== defaultSyncIntervalMinutes));

    if (shouldPersistInterval) {
      this.kv.setUserKv(userId, 'user_profile', JSON.stringify(next));
    } else {
      const { syncIntervalMinutes: _omit, ...withoutInterval } = next;
      this.kv.setUserKv(userId, 'user_profile', JSON.stringify(withoutInterval));
    }
    this.onMutate(userId);
    return next;
  }

  hasCustomSyncInterval(userId = DEFAULT_USER_ID): boolean {
    const raw = this.kv.getUserKv(userId, 'user_profile');
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as Partial<UserProfileSettings>;
      return typeof parsed.syncIntervalMinutes === 'number';
    } catch {
      return false;
    }
  }

  getSyncStatus(userId = DEFAULT_USER_ID): SyncStatusInfo {
    const raw = this.kv.getUserKv(userId, 'sync_status');
    if (!raw) return { ...EMPTY_SYNC_STATUS };
    try {
      return JSON.parse(raw) as SyncStatusInfo;
    } catch {
      return { ...EMPTY_SYNC_STATUS };
    }
  }

  saveSyncStatus(status: SyncStatusInfo, userId = DEFAULT_USER_ID): void {
    this.kv.setUserKv(userId, 'sync_status', JSON.stringify(status));
    this.onMutate(userId);
  }

  resetStaleSyncingStatuses(): void {
    for (const user of this.listUsersWithSyncMeta()) {
      if (user.syncStatus.lastSyncStatus === 'syncing') {
        this.saveSyncStatus(recoverStaleSyncStatus(user.syncStatus), user.id);
      }
    }
  }
}
