import { describe, expect, it } from 'vitest';
import {
  checkForAppUpdate,
  compareSemver,
  formatApkSize,
  hasStableUpdate,
  isNightlyVersion,
  parseGitHubRelease,
  resolveUpdateAssetSizeBytes,
  resolveUpdateDownloadUrl,
} from '../lib/appUpdate';

describe('appUpdate semver & GitHub Release parsing', () => {
  it('compares stable and prerelease SemVer strings accurately', () => {
    expect(compareSemver('0.1.2', '0.1.1')).toBeGreaterThan(0);
    expect(compareSemver('v1.0.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareSemver('0.1.1', '0.1.1')).toBe(0);
    expect(compareSemver('0.1.0', '0.1.2')).toBeLessThan(0);
    // Stable release beats prerelease dev build of same or earlier core version
    expect(compareSemver('0.1.2', '0.1.2-dev.42')).toBeGreaterThan(0);
    expect(compareSemver('0.1.2', '0.1.0-dev.99')).toBeGreaterThan(0);
    expect(compareSemver('0.1.2-dev.10', '0.1.2-dev.2')).toBeGreaterThan(0);
  });

  it('extracts APK and iOS IPA download metadata from trusted GitHub release payload', () => {
    const info = parseGitHubRelease({
      tag_name: 'v0.1.3',
      html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.3',
      published_at: '2026-12-10T12:00:00Z',
      body: 'Unsigned iOS IPA & Android APK',
      assets: [
        {
          name: 'miband-pulse-0.1.3-android.apk',
          size: 26_100_000,
          browser_download_url:
            'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-android.apk',
        },
        {
          name: 'miband-pulse-0.1.3-ios-unsigned.ipa',
          size: 14_680_064,
          browser_download_url:
            'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-ios-unsigned.ipa',
        },
      ],
    });

    expect(info).not.toBeNull();
    expect(info?.version).toBe('0.1.3');
    expect(info?.apkName).toBe('miband-pulse-0.1.3-android.apk');
    expect(info?.ipaName).toBe('miband-pulse-0.1.3-ios-unsigned.ipa');
    expect(formatApkSize(resolveUpdateAssetSizeBytes(info!, 'android'))).toBe('24.9 MB');
    expect(formatApkSize(resolveUpdateAssetSizeBytes(info!, 'ios'))).toBe('14.0 MB');
    expect(resolveUpdateAssetSizeBytes(info!, null)).toBeNull();
    expect(resolveUpdateDownloadUrl(info!, 'android')).toContain('miband-pulse-0.1.3-android.apk');
    expect(resolveUpdateDownloadUrl(info!, 'ios')).toContain(
      'miband-pulse-0.1.3-ios-unsigned.ipa',
    );
    expect(resolveUpdateDownloadUrl(info!, null)).toBe(info?.releaseUrl);
  });

  it('falls back to releaseUrl on iOS when release has no IPA asset', () => {
    const info = parseGitHubRelease({
      tag_name: 'v0.1.2',
      html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.2',
      assets: [
        {
          name: 'miband-pulse-0.1.2-android.apk',
          size: 26_100_000,
          browser_download_url:
            'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.2/miband-pulse-0.1.2-android.apk',
        },
      ],
    });

    expect(info).not.toBeNull();
    expect(info?.ipaUrl).toBeNull();
    expect(resolveUpdateDownloadUrl(info!, 'ios')).toBe(info?.releaseUrl);
  });

  it('ignores untrusted external asset download URLs', () => {
    const info = parseGitHubRelease({
      tag_name: 'v0.2.0',
      html_url: 'https://evil.example.com/phish',
      assets: [
        {
          name: 'malware.apk',
          size: 12345,
          browser_download_url: 'https://evil.example.com/malware.apk',
        },
        {
          name: 'malware.ipa',
          size: 12345,
          browser_download_url: 'https://evil.example.com/malware.ipa',
        },
      ],
    });

    expect(info).not.toBeNull();
    expect(info?.apkUrl).toBeNull();
    expect(info?.ipaUrl).toBeNull();
    expect(info?.releaseUrl).toBe('https://github.com/chiehmin/miband-pulse/releases/tag/v0.2.0');
  });

  it('detects available updates via injected fetch implementation', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.1.3',
          html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.3',
          published_at: '2026-12-12T00:00:00Z',
          body: 'Bug fixes',
          assets: [
            {
              name: 'miband-pulse-0.1.3-android.apk',
              size: 25_000_000,
              browser_download_url:
                'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-android.apk',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const newer = await checkForAppUpdate({
      force: true,
      currentVersionOverride: '0.1.2',
      fetchImpl: mockFetch,
    });
    expect(newer.hasUpdate).toBe(true);
    expect(newer.latest.version).toBe('0.1.3');
    expect(newer.fromCache).toBe(false);

    const upToDate = await checkForAppUpdate({
      force: true,
      currentVersionOverride: '0.1.3',
      fetchImpl: mockFetch,
    });
    expect(upToDate.hasUpdate).toBe(false);
  });

  it('recognizes nightly builds and only prompts for strictly newer stable releases', async () => {
    expect(isNightlyVersion('0.2.1-nightly+abc1234')).toBe(true);
    expect(isNightlyVersion('0.2.1-nightly+85')).toBe(true);
    expect(isNightlyVersion('0.2.1-nightly+85.abc1234')).toBe(true);
    expect(isNightlyVersion('v0.2.1-nightly')).toBe(true);
    expect(isNightlyVersion('0.2.1')).toBe(false);
    expect(isNightlyVersion('0.2.1-dev.42')).toBe(false);

    // Nightly built on top of 0.2.1 should NOT prompt to downgrade to 0.2.1
    expect(hasStableUpdate('0.2.1', '0.2.1-nightly+85.abc1234')).toBe(false);
    expect(hasStableUpdate('0.2.0', '0.2.1-nightly+85')).toBe(false);
    // Once a strictly newer stable release (0.2.2) ships, nightly SHOULD report an update
    expect(hasStableUpdate('0.2.2', '0.2.1-nightly+85.abc1234')).toBe(true);

    const mockFetchSameStable: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.2.1',
          html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.2.1',
          assets: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res = await checkForAppUpdate({
      force: true,
      currentVersionOverride: '0.2.1-nightly+974d716',
      fetchImpl: mockFetchSameStable,
    });
    expect(res.hasUpdate).toBe(false);
    expect(res.currentVersion).toBe('0.2.1-nightly+974d716');
  });

  it('uses If-None-Match ETag (304) and backs off after HTTP 403 rate limit', async () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
      configurable: true,
      writable: true,
    });

    const seenIfNoneMatch: Array<string | null> = [];
    let mode: '200' | '304' | '403' = '200';
    const mockFetch: typeof fetch = async (_url, init) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      seenIfNoneMatch.push(hdrs['If-None-Match'] ?? null);
      if (mode === '304') return new Response(null, { status: 304 });
      if (mode === '403') return new Response('rate limited', { status: 403 });
      return new Response(
        JSON.stringify({
          tag_name: 'v0.2.2',
          html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.2.2',
          assets: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', etag: '"rel-022"' } },
      );
    };

    const t0 = 1_700_000_000_000;
    const r1 = await checkForAppUpdate({
      force: true,
      currentVersionOverride: '0.2.2',
      fetchImpl: mockFetch,
      nowMs: t0,
    });
    expect(r1.latest.version).toBe('0.2.2');

    // After cache expires (>12h), sends If-None-Match and refreshes on 304
    mode = '304';
    const r2 = await checkForAppUpdate({
      currentVersionOverride: '0.2.2',
      fetchImpl: mockFetch,
      nowMs: t0 + 13 * 3600_000,
    });
    expect(r2.fromCache).toBe(true);
    expect(seenIfNoneMatch[1]).toBe('"rel-022"');

    // On 403 after cache expiry, backs off so an immediate non-forced retry doesn't re-hit GitHub
    mode = '403';
    store.delete('miband_pulse_update_cache_v2');
    await expect(
      checkForAppUpdate({
        currentVersionOverride: '0.2.2',
        fetchImpl: mockFetch,
        nowMs: t0 + 26 * 3600_000,
      }),
    ).rejects.toThrow(/403/);
    const countBeforeBackoff = seenIfNoneMatch.length;
    await expect(
      checkForAppUpdate({
        currentVersionOverride: '0.2.2',
        fetchImpl: mockFetch,
        nowMs: t0 + 26 * 3600_000 + 5_000,
      }),
    ).rejects.toThrow(/backed off/);
    expect(seenIfNoneMatch.length).toBe(countBeforeBackoff);
  });

  it('clears inFlightUpdateCheck after completion and failure so later checks are never wedged', async () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
      configurable: true,
      writable: true,
    });

    const origFetch = globalThis.fetch;
    let callNum = 0;
    globalThis.fetch = (async () => {
      callNum += 1;
      if (callNum === 1) throw new TypeError('offline');
      const ver = callNum === 2 ? 'v0.2.3' : 'v0.2.4';
      return new Response(
        JSON.stringify({
          tag_name: ver,
          html_url: `https://github.com/chiehmin/miband-pulse/releases/tag/${ver}`,
          assets: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const t0 = 1_710_000_000_000;
      await expect(
        checkForAppUpdate({ currentVersionOverride: '0.2.2', nowMs: t0 }),
      ).rejects.toThrow(/offline/);

      // After backoff window expires, next non-forced check must run fresh (not return rejected promise)
      const r2 = await checkForAppUpdate({
        currentVersionOverride: '0.2.2',
        nowMs: t0 + 35 * 60_000,
      });
      expect(r2.latest.version).toBe('0.2.3');

      // After 12h cache expires, next non-forced check must fetch v0.2.4 (not return cached r2 promise)
      const r3 = await checkForAppUpdate({
        currentVersionOverride: '0.2.2',
        nowMs: t0 + 14 * 3600_000,
      });
      expect(r3.latest.version).toBe('0.2.4');
      expect(callNum).toBe(3);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
