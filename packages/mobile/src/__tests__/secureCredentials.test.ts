import { beforeEach, describe, expect, it, vi } from 'vitest';

const { nativePluginMock, legacyPluginMock, pluginState } = vi.hoisted(() => ({
  nativePluginMock: {
    get: vi.fn(),
    set: vi.fn(),
    remove: vi.fn(),
  },
  legacyPluginMock: {
    get: vi.fn(),
    set: vi.fn(),
    remove: vi.fn(),
  },
  pluginState: {
    available: true,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    isPluginAvailable: (name: string) => name === 'MiSecureStorage' && pluginState.available,
  },
  registerPlugin: () => nativePluginMock,
}));

vi.mock('capacitor-secure-storage-plugin', () => ({
  SecureStoragePlugin: legacyPluginMock,
}));

import { NativeSecureCredentialStore } from '../native/secureCredentials';

describe('NativeSecureCredentialStore safety & TOCTOU guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pluginState.available = true;
  });

  it('normalizes empty-string region to sg when loading stored credentials', async () => {
    nativePluginMock.get.mockResolvedValueOnce({
      value: JSON.stringify({
        userId: '1001',
        ssecurity: 'ssec',
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'dev1',
        region: '',
      }),
    });

    const store = new NativeSecureCredentialStore();
    const creds = await store.loadCredentials();
    expect(creds?.region).toBe('sg');
  });

  it('does not let an in-flight legacy migration overwrite a concurrent saveCredentials()', async () => {
    let resolveLegacyGet!: (v: { value: string }) => void;
    const legacyPending = new Promise<{ value: string }>((resolve) => {
      resolveLegacyGet = resolve;
    });

    nativePluginMock.get.mockRejectedValueOnce({ code: 'NOT_FOUND', message: 'not found' });
    nativePluginMock.set.mockResolvedValue({ value: true });
    nativePluginMock.remove.mockResolvedValue({ value: true });
    legacyPluginMock.get.mockReturnValueOnce(legacyPending);
    legacyPluginMock.remove.mockResolvedValue({ value: true });

    const store = new NativeSecureCredentialStore();
    const loadPromise = store.loadCredentials();

    // Wait a microtask so loadCredentials is suspended on legacy SecureStoragePlugin.get
    await Promise.resolve();
    await Promise.resolve();

    const freshCreds = {
      userId: '2002',
      ssecurity: 'fresh_ssec',
      serviceToken: 'fresh_svc',
      passToken: 'fresh_pt',
      deviceId: 'dev2',
      region: 'de',
    };
    await store.saveCredentials(freshCreds);

    // Legacy read now finishes with stale credentials — must NOT overwrite MiSecureStorage!
    resolveLegacyGet({
      value: JSON.stringify({
        userId: '1001',
        ssecurity: 'stale_ssec',
        serviceToken: 'stale_svc',
        passToken: 'stale_pt',
        deviceId: 'dev1',
        region: 'cn',
      }),
    });

    const loaded = await loadPromise;
    expect(loaded?.userId).toBe('2002');
    // MiSecureStorage.set was called ONLY ONCE for credentials (freshCreds), never for stale_ssec
    const credWrites = nativePluginMock.set.mock.calls.filter(
      ([arg]) => arg.key === 'miband_pulse_mi_credentials_v1',
    );
    expect(credWrites).toHaveLength(1);
    expect(credWrites[0][0].value).toContain('fresh_ssec');
    expect(credWrites[0][0].value).not.toContain('stale_ssec');
  });

  it('fails closed on native platforms when MiSecureStorage is unavailable instead of degrading to legacy plugin', async () => {
    pluginState.available = false;
    const store = new NativeSecureCredentialStore();

    await expect(
      store.saveCredentials({
        userId: '3003',
        ssecurity: 'ssec',
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'dev3',
        region: 'sg',
      }),
    ).rejects.toThrow(/MiSecureStorage.*unavailable/i);
    expect(legacyPluginMock.set).not.toHaveBeenCalled();

    const loaded = await store.loadCredentials();
    expect(loaded).toBeNull();
    expect(legacyPluginMock.get).not.toHaveBeenCalled();
  });
});
