import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAltStoreSource,
  buildNightlyAltStoreSource,
  buildNightlyAltStoreSourceFromReleases,
  BUNDLE_ID,
  extractLatestReleaseMeta,
  formatAltStoreIsoDate,
  generateAltStoreSourceFile,
  NIGHTLY_SOURCE_URL,
  normalizeIosVersion,
  sanitizeReleaseNotes,
  SOURCE_URL,
} from './generate-altstore-source.mjs';

describe('AltStore source manifest generator', () => {
  it('normalizes semver tags to iOS CFBundleShortVersionString format', () => {
    expect(normalizeIosVersion('v0.1.3')).toBe('0.1.3');
    expect(normalizeIosVersion('0.2.0-rc.1')).toBe('0.2.0');
    expect(normalizeIosVersion('not-a-version')).toBeNull();
  });

  it('builds a spec-compliant AltStore manifest from GitHub releases with IPA assets', () => {
    const manifest = buildAltStoreSource([
      {
        tag_name: 'v0.1.2',
        draft: false,
        prerelease: false,
        published_at: '2026-12-10T14:00:00Z',
        html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.2',
        body: 'APK only release',
        assets: [
          {
            name: 'miband-pulse-0.1.2-android.apk',
            size: 25_000_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.2/miband-pulse-0.1.2-android.apk',
          },
        ],
      },
      {
        tag_name: 'v0.1.3',
        draft: false,
        prerelease: false,
        published_at: '2026-12-10T15:30:00Z',
        html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.3',
        body: '## Highlights\n- **iOS IPA** sideloading support\n- Fixed automatic region discovery (`sg`)',
        assets: [
          {
            name: 'miband-pulse-0.1.3-android.apk',
            size: 25_500_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-android.apk',
          },
          {
            name: 'miband-pulse-0.1.3-ios-unsigned.ipa',
            size: 9_876_543,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.1.4',
        draft: true,
        prerelease: false,
        published_at: '2026-12-11T00:00:00Z',
        body: 'Draft should be ignored',
        assets: [
          {
            name: 'miband-pulse-0.1.4-ios-unsigned.ipa',
            size: 10_000_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.4/miband-pulse-0.1.4-ios-unsigned.ipa',
          },
        ],
      },
    ]);

    expect(manifest.name).toBe('MiBand Pulse');
    expect(manifest.sourceURL).toBe(SOURCE_URL);
    expect(manifest.featuredApps).toEqual([BUNDLE_ID]);
    expect(manifest.apps).toHaveLength(1);

    const app = manifest.apps[0];
    expect(app.bundleIdentifier).toBe(BUNDLE_ID);
    expect(app.category).toBe('lifestyle');
    expect(app.appPermissions).toEqual({ entitlements: [], privacy: {} });
    expect(app.versions).toHaveLength(1);
    expect(app.versions[0]).toMatchObject({
      version: '0.1.3',
      date: '2026-12-10T15:30:00Z',
      downloadURL:
        'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-ios-unsigned.ipa',
      size: 9_876_543,
      minOSVersion: '15.0',
    });
    // buildVersion must be omitted so CI run-number CFBundleVersion never causes mismatches
    expect('buildVersion' in app.versions[0]).toBe(false);
    // Top-level legacy fields mirror latest version
    expect(app.version).toBe('0.1.3');
    expect(app.downloadURL).toBe(app.versions[0].downloadURL);
    expect(app.size).toBe(9_876_543);
    expect(manifest.news).toHaveLength(1);
    expect(manifest.news[0].appID).toBe(BUNDLE_ID);
  });

  it('emits a valid empty-versions manifest before any IPA release is published', () => {
    const manifest = buildAltStoreSource([]);
    expect(manifest.apps).toHaveLength(1);
    expect(manifest.apps[0].versions).toEqual([]);
    expect(manifest.news).toEqual([]);
  });

  it('strips markdown formatting cleanly for release notes', () => {
    const notes = sanitizeReleaseNotes(
      '### What’s Changed\n- **Fixed** [bug](https://example.com) in `auth.ts`',
      '0.1.3',
    );
    expect(notes).toBe('What’s Changed\n- Fixed bug in auth.ts');
  });

  it('extracts latest stable Android APK and iOS IPA direct download links', () => {
    const meta = extractLatestReleaseMeta([
      {
        tag_name: 'v0.1.3',
        draft: false,
        prerelease: false,
        published_at: '2026-12-10T15:30:00Z',
        html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.3',
        assets: [
          {
            name: 'miband-pulse-0.1.3-android.apk',
            size: 24_000_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-android.apk',
          },
          {
            name: 'miband-pulse-0.1.3-ios-unsigned.ipa',
            size: 3_800_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.1.6',
        draft: false,
        prerelease: false,
        published_at: '2026-12-11T07:00:00Z',
        html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.6',
        assets: [
          {
            name: 'miband-pulse-0.1.6-android.apk',
            size: 25_100_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-android.apk',
          },
          {
            name: 'miband-pulse-0.1.6-ios-unsigned.ipa',
            size: 3_900_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-ios-unsigned.ipa',
          },
        ],
      },
    ]);

    expect(meta.version).toBe('0.1.6');
    expect(meta.apkName).toBe('miband-pulse-0.1.6-android.apk');
    expect(meta.apkUrl).toBe(
      'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-android.apk',
    );
    expect(meta.ipaName).toBe('miband-pulse-0.1.6-ios-unsigned.ipa');
    expect(meta.ipaUrl).toBe(
      'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-ios-unsigned.ipa',
    );
  });

  it('sorts releases safely even when published_at is missing or invalid', () => {
    const meta = extractLatestReleaseMeta([
      {
        tag_name: 'v0.1.1',
        draft: false,
        prerelease: false,
        published_at: '',
        assets: [
          {
            name: 'miband-pulse-0.1.1-android.apk',
            size: 1000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.1/miband-pulse-0.1.1-android.apk',
          },
        ],
      },
      {
        tag_name: 'v0.1.7',
        draft: false,
        prerelease: false,
        published_at: '2026-12-11T12:00:00Z',
        assets: [
          {
            name: 'miband-pulse-0.1.7-android.apk',
            size: 2000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.7/miband-pulse-0.1.7-android.apk',
          },
        ],
      },
    ]);
    expect(meta.version).toBe('0.1.7');
    expect(meta.apkVersion).toBe('0.1.7');

    // Undated IPA release must not outrank a dated release in buildAltStoreSource either
    const src = buildAltStoreSource([
      {
        tag_name: 'v0.1.1',
        draft: false,
        prerelease: false,
        published_at: '',
        created_at: '',
        assets: [
          {
            name: 'miband-pulse-0.1.1-ios-unsigned.ipa',
            size: 1000,
            browser_download_url: 'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.1/a.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.1.7',
        draft: false,
        prerelease: false,
        published_at: '2026-12-11T12:00:00Z',
        assets: [
          {
            name: 'miband-pulse-0.1.7-ios-unsigned.ipa',
            size: 2000,
            browser_download_url: 'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.7/b.ipa',
          },
        ],
      },
    ]);
    expect(src.apps[0].versions[0].version).toBe('0.1.7');
  });

  it('fails non-zero in strict/CI mode when GitHub Releases API is unreachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'altstore-test-'));
    try {
      const failingFetch = async () => new Response('rate limited', { status: 503 });
      await expect(
        generateAltStoreSourceFile(join(dir, 'altstore-source.json'), {
          fetchImpl: failingFetch,
          strict: true,
          maxAttempts: 1,
        }),
      ).rejects.toThrow(/Refusing to publish an empty altstore-source\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds a dedicated Nightly AltStore source with buildVersion, strict ISO date and shared Bundle ID', () => {
    const nightly = buildNightlyAltStoreSource({
      version: '0.2.2-nightly+89',
      buildVersion: '89',
      ipaSize: 4_200_000,
      sha: 'ee92aefe1e971234',
      refName: 'main',
      // Milliseconds MUST be stripped so AltStore Classic's Swift ISO8601DateFormatter parses it
      date: '2026-12-12T04:08:30.505Z',
    });

    expect(nightly.name).toBe('MiBand Pulse (Nightly)');
    expect(nightly.identifier).toBe('dev.cmwang.mibandpulse.source.nightly');
    expect(nightly.sourceURL).toBe(NIGHTLY_SOURCE_URL);
    expect(nightly.apps).toHaveLength(1);
    const app = nightly.apps[0];
    expect(app.bundleIdentifier).toBe(BUNDLE_ID);
    expect(app.version).toBe('0.2.2');
    expect(app.buildVersion).toBe('89');
    expect(app.versionDate).toBe('2026-12-12T04:08:30Z');
    expect(nightly.news[0].date).toBe('2026-12-12T04:08:30Z');
    expect(app.versions[0]).toMatchObject({
      version: '0.2.2',
      buildVersion: '89',
      date: '2026-12-12T04:08:30Z',
      size: 4_200_000,
      minOSVersion: '15.0',
      downloadURL:
        'https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa?build=89&sha=ee92aef',
    });
    expect(formatAltStoreIsoDate('2026-12-12T04:08:30.999Z')).toBe('2026-12-12T04:08:30Z');

    const parsed = buildNightlyAltStoreSourceFromReleases([
      {
        tag_name: 'nightly',
        name: 'Nightly Preview (v0.2.2-nightly+89 · 4b5e707)',
        draft: false,
        prerelease: true,
        published_at: '2026-12-12T04:08:30Z',
        body: 'Rolling Nightly Preview (`v0.2.2-nightly+89.4b5e707`, run #89)',
        assets: [
          {
            name: 'miband-pulse-nightly-ios-unsigned.ipa',
            size: 3_934_949,
            updated_at: '2026-12-12T04:08:31Z',
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa',
          },
        ],
      },
    ]);
    expect(parsed).not.toBeNull();
    expect(parsed.sourceURL).toBe(NIGHTLY_SOURCE_URL);
    expect(parsed.apps[0].version).toBe('0.2.2');
    expect(parsed.apps[0].buildVersion).toBe('89');
    expect(parsed.apps[0].downloadURL).toBe(
      'https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa?build=89&sha=4b5e707',
    );
    expect(parsed.apps[0].versionDate).toBe('2026-12-12T04:08:31Z');
    expect(parsed.news[0].title).toBe('MiBand Pulse Nightly #89 (4b5e707)');
  });

  it('aborts in strict CI mode if /releases/tags/nightly fails transiently instead of deleting altstore-nightly-source.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'altstore-nightly-strict-'));
    try {
      const fetchImpl = async (url) => {
        if (String(url).includes('/releases/tags/nightly')) {
          return new Response('server error', { status: 503 });
        }
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v0.2.3',
              draft: false,
              prerelease: false,
              published_at: '2026-12-12T16:00:00Z',
              assets: [
                {
                  name: 'miband-pulse-0.2.3-ios-unsigned.ipa',
                  size: 3_900_000,
                  browser_download_url:
                    'https://github.com/chiehmin/miband-pulse/releases/download/v0.2.3/miband-pulse-0.2.3-ios-unsigned.ipa',
                },
              ],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };
      await expect(
        generateAltStoreSourceFile(join(dir, 'altstore-source.json'), {
          nightlyOutputPath: join(dir, 'altstore-nightly-source.json'),
          fetchImpl,
          strict: true,
          maxAttempts: 1,
        }),
      ).rejects.toThrow(/Refusing to drop altstore-nightly-source\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
