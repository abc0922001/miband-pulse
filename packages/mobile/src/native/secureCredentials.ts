import { Capacitor, registerPlugin } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import type { MiCredentials } from '@miband-pulse/core';

const CREDENTIALS_KEY = 'miband_pulse_mi_credentials_v1';
const DEVICE_ID_KEY = 'miband_pulse_mi_device_id_v1';

interface MiSecureStorageNativePlugin {
  get(options: { key: string }): Promise<{ value: string }>;
  set(options: { key: string; value: string }): Promise<{ value: boolean }>;
  remove(options: { key: string }): Promise<{ value: boolean }>;
}

const MiSecureStorage = registerPlugin<MiSecureStorageNativePlugin>('MiSecureStorage');

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  if (e.code === 'NOT_FOUND') return true;
  const msg = String(e.message ?? '').toLowerCase();
  return msg.includes('does not exist') || msg.includes('not found');
}

export interface MobileCredentialStore {
  loadCredentials(): Promise<MiCredentials | null>;
  saveCredentials(creds: MiCredentials): Promise<void>;
  clearCredentials(): Promise<void>;
  getStableDeviceId(): Promise<string | null>;
}

/**
 * Hardware-backed credential store using our fail-closed native `MiSecureStorage`
 * plugin (AndroidKeyStore AES-256-GCM / iOS Keychain `AfterFirstUnlockThisDeviceOnly`
 * with reinstall cleanup), transparently migrating any legacy `capacitor-secure-storage-plugin`
 * entries on first read.
 */
export class NativeSecureCredentialStore implements MobileCredentialStore {
  private readonly isNative = Capacitor.isNativePlatform();
  private cachedCreds: MiCredentials | null | undefined = undefined;
  private cachedDeviceId: string | null | undefined = undefined;
  private readonly legacyMigrationChecked = new Set<string>();

  private useNativePlugin(): boolean {
    return this.isNative && Capacitor.isPluginAvailable('MiSecureStorage');
  }

  private async getItem(
    key: string,
  ): Promise<{ status: 'ok'; value: string } | { status: 'not_found' } | { status: 'error' }> {
    if (!this.isNative) {
      try {
        const val = localStorage.getItem(key);
        return val != null ? { status: 'ok', value: val } : { status: 'not_found' };
      } catch {
        return { status: 'error' };
      }
    }

    if (this.useNativePlugin()) {
      try {
        const { value } = await MiSecureStorage.get({ key });
        return value != null ? { status: 'ok', value } : { status: 'not_found' };
      } catch (err) {
        if (!isNotFoundError(err)) {
          console.error(`[MiSecureStorage] Read failed for ${key}:`, err);
          return { status: 'error' };
        }
      }
      // One-time transparent migration from legacy capacitor-secure-storage-plugin
      if (!this.legacyMigrationChecked.has(key)) {
        try {
          const { value } = await SecureStoragePlugin.get({ key });
          if (value) {
            await MiSecureStorage.set({ key, value });
            this.legacyMigrationChecked.add(key);
            await SecureStoragePlugin.remove({ key }).catch(() => undefined);
            return { status: 'ok', value };
          }
          this.legacyMigrationChecked.add(key);
        } catch (err) {
          if (isNotFoundError(err)) {
            this.legacyMigrationChecked.add(key);
          } else {
            console.error(`[MiSecureStorage] Legacy migration failed for ${key}:`, err);
            return { status: 'error' };
          }
        }
      }
      return { status: 'not_found' };
    }

    try {
      const { value } = await SecureStoragePlugin.get({ key });
      return value != null ? { status: 'ok', value } : { status: 'not_found' };
    } catch (err) {
      if (!isNotFoundError(err)) {
        console.error(`[SecureStorage] Read failed for ${key}:`, err);
        return { status: 'error' };
      }
      return { status: 'not_found' };
    }
  }

  private async setItem(key: string, value: string): Promise<void> {
    if (!this.isNative) {
      try {
        localStorage.setItem(key, value);
      } catch {
        // ignore storage quota / private mode error in browser preview
      }
      return;
    }
    if (this.useNativePlugin()) {
      await MiSecureStorage.set({ key, value });
      await SecureStoragePlugin.remove({ key }).catch(() => undefined);
      return;
    }
    await SecureStoragePlugin.set({ key, value });
  }

  private async removeItem(key: string): Promise<void> {
    if (!this.isNative) {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
      return;
    }
    if (this.useNativePlugin()) {
      await MiSecureStorage.remove({ key }).catch(() => undefined);
    }
    await SecureStoragePlugin.remove({ key }).catch(() => undefined);
  }

  async loadCredentials(): Promise<MiCredentials | null> {
    if (this.cachedCreds !== undefined) {
      return this.cachedCreds ? { ...this.cachedCreds } : null;
    }
    const res = await this.getItem(CREDENTIALS_KEY);
    if (res.status === 'error') {
      // Transient Keychain/Keystore error (e.g. pre-unlock wake): do NOT cache logged-out state.
      return null;
    }
    if (res.status === 'not_found' || !res.value) {
      this.cachedCreds = null;
      return null;
    }
    const raw = res.value;
    try {
      const parsed = JSON.parse(raw) as Partial<MiCredentials>;
      if (!parsed.userId || !parsed.ssecurity || !parsed.serviceToken) {
        this.cachedCreds = null;
        return null;
      }
      const creds: MiCredentials = {
        userId: String(parsed.userId),
        ssecurity: String(parsed.ssecurity),
        serviceToken: String(parsed.serviceToken),
        passToken: String(parsed.passToken ?? ''),
        deviceId: String(parsed.deviceId ?? ''),
        region: String(parsed.region ?? 'sg'),
        cUserId: parsed.cUserId ? String(parsed.cUserId) : undefined,
      };
      this.cachedCreds = creds;
      return { ...creds };
    } catch {
      this.cachedCreds = null;
      return null;
    }
  }

  async saveCredentials(creds: MiCredentials): Promise<void> {
    await this.setItem(CREDENTIALS_KEY, JSON.stringify(creds));
    this.cachedCreds = { ...creds };
    if (creds.deviceId) {
      await this.setItem(DEVICE_ID_KEY, creds.deviceId);
      this.cachedDeviceId = creds.deviceId;
    }
  }

  async clearCredentials(): Promise<void> {
    this.cachedCreds = null;
    await this.removeItem(CREDENTIALS_KEY);
  }

  async getStableDeviceId(): Promise<string | null> {
    if (this.cachedDeviceId !== undefined) {
      return this.cachedDeviceId;
    }
    const res = await this.getItem(DEVICE_ID_KEY);
    if (res.status === 'error') {
      return null;
    }
    const id = res.status === 'ok' ? res.value : null;
    this.cachedDeviceId = id;
    return id;
  }
}

export class InMemoryCredentialStore implements MobileCredentialStore {
  private creds: MiCredentials | null = null;
  private deviceId: string | null = null;

  async loadCredentials(): Promise<MiCredentials | null> {
    return this.creds ? { ...this.creds } : null;
  }

  async saveCredentials(creds: MiCredentials): Promise<void> {
    this.creds = { ...creds };
    if (creds.deviceId) this.deviceId = creds.deviceId;
  }

  async clearCredentials(): Promise<void> {
    this.creds = null;
  }

  async getStableDeviceId(): Promise<string | null> {
    return this.deviceId;
  }
}
