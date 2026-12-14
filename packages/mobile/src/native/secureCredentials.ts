import { Capacitor, registerPlugin } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { normalizeMiRegion, type MiCredentials } from '@miband-pulse/core';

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
  private credVersion = 0;
  private loadCredsInFlight: Promise<MiCredentials | null> | null = null;
  private loadDeviceIdInFlight: Promise<string | null> | null = null;
  private writeChain: Promise<unknown> = Promise.resolve();
  private readonly legacyMigrationChecked = new Set<string>();

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private useNativePlugin(): boolean {
    return this.isNative && Capacitor.isPluginAvailable('MiSecureStorage');
  }

  private async getItem(
    key: string,
    expectedCredVersion?: number,
  ): Promise<
    | { status: 'ok'; value: string }
    | { status: 'not_found' }
    | { status: 'stale' }
    | { status: 'error' }
  > {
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
      // One-time transparent migration from legacy capacitor-secure-storage-plugin,
      // serialized through enqueueWrite() so concurrent login/logout can never be clobbered.
      if (!this.legacyMigrationChecked.has(key)) {
        try {
          const { value } = await SecureStoragePlugin.get({ key });
          if (value) {
            return await this.enqueueWrite(async () => {
              if (expectedCredVersion !== undefined && this.credVersion !== expectedCredVersion) {
                return { status: 'stale' as const };
              }
              try {
                const existing = await MiSecureStorage.get({ key });
                if (existing.value != null) {
                  this.legacyMigrationChecked.add(key);
                  await SecureStoragePlugin.remove({ key }).catch(() => undefined);
                  return { status: 'ok' as const, value: existing.value };
                }
              } catch (checkErr) {
                if (!isNotFoundError(checkErr)) {
                  console.error(`[MiSecureStorage] Migration recheck failed for ${key}:`, checkErr);
                  return { status: 'error' as const };
                }
              }
              await MiSecureStorage.set({ key, value });
              this.legacyMigrationChecked.add(key);
              await SecureStoragePlugin.remove({ key }).catch(() => undefined);
              return { status: 'ok' as const, value };
            });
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

    // Fail closed on native platforms: never silently degrade to legacy SecureStoragePlugin
    // (which falls back to plaintext Base64 on Android Keystore errors and backs up items on iOS).
    console.error(`[MiSecureStorage] Native plugin unavailable; refusing insecure read for ${key}.`);
    return { status: 'error' };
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
      this.legacyMigrationChecked.add(key);
      await SecureStoragePlugin.remove({ key }).catch(() => undefined);
      return;
    }
    throw new Error(
      'Secure credential storage plugin (MiSecureStorage) is unavailable; refusing insecure fallback.',
    );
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
      try {
        await MiSecureStorage.remove({ key });
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw err;
        }
      }
      this.legacyMigrationChecked.add(key);
      await SecureStoragePlugin.remove({ key }).catch(() => undefined);
      return;
    }
    try {
      await SecureStoragePlugin.remove({ key });
    } catch (err) {
      if (!isNotFoundError(err)) {
        throw err;
      }
    }
  }

  async loadCredentials(): Promise<MiCredentials | null> {
    if (this.cachedCreds !== undefined) {
      return this.cachedCreds ? { ...this.cachedCreds } : null;
    }
    if (this.loadCredsInFlight) {
      const result = await this.loadCredsInFlight;
      return result ? { ...result } : null;
    }
    const startVersion = this.credVersion;
    const run = (async (): Promise<MiCredentials | null> => {
      const res = await this.getItem(CREDENTIALS_KEY, startVersion);
      if (res.status === 'stale' || this.credVersion !== startVersion) {
        return this.cachedCreds ? { ...this.cachedCreds } : null;
      }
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
          region: normalizeMiRegion(parsed.region),
          cUserId: parsed.cUserId ? String(parsed.cUserId) : undefined,
        };
        if (this.credVersion === startVersion) {
          this.cachedCreds = creds;
        }
        return { ...creds };
      } catch {
        if (this.credVersion === startVersion) {
          this.cachedCreds = null;
        }
        return null;
      }
    })();
    const tracked = run.finally(() => {
      if (this.loadCredsInFlight === tracked) {
        this.loadCredsInFlight = null;
      }
    });
    this.loadCredsInFlight = tracked;
    const result = await tracked;
    return result ? { ...result } : null;
  }

  async saveCredentials(creds: MiCredentials): Promise<void> {
    return this.enqueueWrite(async () => {
      // Persist DEVICE_ID_KEY first so an Android Keystore key regeneration on the first write
      // never wipes a freshly written CREDENTIALS_KEY.
      if (creds.deviceId) {
        await this.setItem(DEVICE_ID_KEY, creds.deviceId);
        this.cachedDeviceId = creds.deviceId;
      }
      await this.setItem(CREDENTIALS_KEY, JSON.stringify(creds));
      this.credVersion += 1;
      this.cachedCreds = { ...creds };
    });
  }

  async clearCredentials(): Promise<void> {
    return this.enqueueWrite(async () => {
      await this.removeItem(CREDENTIALS_KEY);
      this.credVersion += 1;
      this.cachedCreds = null;
    });
  }

  async getStableDeviceId(): Promise<string | null> {
    if (this.cachedDeviceId !== undefined) {
      return this.cachedDeviceId;
    }
    if (this.loadDeviceIdInFlight) {
      return this.loadDeviceIdInFlight;
    }
    const run = (async (): Promise<string | null> => {
      const res = await this.getItem(DEVICE_ID_KEY);
      if (res.status === 'error') {
        return null;
      }
      const id = res.status === 'ok' ? res.value : null;
      if (this.cachedDeviceId === undefined) {
        this.cachedDeviceId = id;
      }
      return this.cachedDeviceId ?? null;
    })();
    const tracked = run.finally(() => {
      if (this.loadDeviceIdInFlight === tracked) {
        this.loadDeviceIdInFlight = null;
      }
    });
    this.loadDeviceIdInFlight = tracked;
    return tracked;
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
