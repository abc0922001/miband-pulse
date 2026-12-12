import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NIGHTLY_SOURCE_URL, SOURCE_URL } from './generate-altstore-source.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const OBTAINIUM_REDIRECT_RE = /https:\/\/apps\.obtainium\.imranr\.dev\/redirect\?r=[^"'\s)]+/g;

/**
 * Decodes an Obtainium web-redirect deep link (`apps.obtainium.imranr.dev/redirect?r=obtainium://app/...`)
 * into `{ appConfig, settings }` exactly as Obtainium's redirect page and App.fromJson do.
 */
function decodeObtainiumRedirect(urlStr) {
  const parsed = new URL(urlStr);
  const r = parsed.searchParams.get('r');
  expect(r, 'redirect URL must carry non-empty ?r= parameter').toBeTruthy();
  expect(r.startsWith('obtainium://app/'), 'redirect target must use obtainium://app/ scheme').toBe(
    true,
  );
  const rawJson = decodeURIComponent(r.slice('obtainium://app/'.length));
  const appConfig = JSON.parse(rawJson);
  const settings = JSON.parse(appConfig.additionalSettings);
  return { appConfig, settings };
}

describe('Obtainium & AltStore distribution links across landing page and READMEs', () => {
  const siteHtml = readFileSync(join(root, 'site/index.html'), 'utf8');
  const readmeEn = readFileSync(join(root, 'README.md'), 'utf8');
  const readmeZh = readFileSync(join(root, 'README.zh-TW.md'), 'utf8');

  it('validates Stable and Nightly Obtainium links in site/index.html against Obtainium parsing rules', () => {
    const links = siteHtml.match(OBTAINIUM_REDIRECT_RE) ?? [];
    expect(links).toHaveLength(2);
    for (const link of links) {
      // Unencoded parentheses break Markdown `[text](url)` links prematurely
      expect(link).not.toMatch(/[()]/);
    }

    const decoded = links.map(decodeObtainiumRedirect);
    const stable = decoded.find((d) => d.settings.includePrereleases === false);
    const nightly = decoded.find((d) => d.settings.includePrereleases === true);

    expect(stable, 'Stable Obtainium link must be present').toBeDefined();
    expect(nightly, 'Nightly Obtainium link must be present').toBeDefined();

    // Stable link assertions
    expect(stable.appConfig).toMatchObject({
      id: 'dev.cmwang.mibandpulse',
      url: 'https://github.com/chiehmin/miband-pulse',
      author: 'chiehmin',
    });
    const stableApkRe = new RegExp(stable.settings.apkFilterRegEx);
    expect(stableApkRe.test('miband-pulse-0.2.2-android.apk')).toBe(true);
    expect(stableApkRe.test('miband-pulse-nightly-android.apk')).toBe(false);

    // Nightly link assertions
    expect(nightly.appConfig).toMatchObject({
      id: 'dev.cmwang.mibandpulse',
      url: 'https://github.com/chiehmin/miband-pulse',
      author: 'chiehmin',
    });
    expect(nightly.settings.fallbackToOlderReleases).toBe(true);
    expect(nightly.settings.releaseTitleAsVersion).toBe(true);
    expect(nightly.settings.versionDetection).toBe(true);
    // Rolling `gh release upload --clobber` rotates GitHub asset IDs on every push;
    // refreshBeforeDownload MUST be true so Obtainium never hits 404 on a stale asset ID.
    expect(nightly.settings.refreshBeforeDownload).toBe(true);

    const titleFilterRe = new RegExp(nightly.settings.filterReleaseTitlesByRegEx);
    const sampleNightlyTitle = 'Nightly Preview (v0.2.2-nightly+89 · 4b5e707)';
    expect(titleFilterRe.test(sampleNightlyTitle)).toBe(true);
    expect(titleFilterRe.test('v0.2.2')).toBe(false);

    // Extracted version must match Obtainium's strict numeric standard version pattern (`X.Y.Z-nightly+<num>`)
    const versionExtractRe = new RegExp(nightly.settings.versionExtractionRegEx);
    const extracted = sampleNightlyTitle.match(versionExtractRe)?.[0];
    expect(extracted).toBe('0.2.2-nightly+89');
    expect(/^[0-9]+\.[0-9]+\.[0-9]+-nightly\+[0-9]+$/.test(extracted)).toBe(true);

    const nightlyApkRe = new RegExp(nightly.settings.apkFilterRegEx);
    expect(nightlyApkRe.test('miband-pulse-nightly-android.apk')).toBe(true);
    expect(nightlyApkRe.test('miband-pulse-0.2.2-android.apk')).toBe(false);
  });

  it('keeps Stable and Nightly Obtainium links in README.md and README.zh-TW.md identical to site/index.html', () => {
    const siteLinks = siteHtml.match(OBTAINIUM_REDIRECT_RE) ?? [];
    const siteStableLink = siteLinks.find(
      (u) => decodeObtainiumRedirect(u).settings.includePrereleases === false,
    );
    const siteNightlyLink = siteLinks.find(
      (u) => decodeObtainiumRedirect(u).settings.includePrereleases === true,
    );
    const enLinks = readmeEn.match(OBTAINIUM_REDIRECT_RE) ?? [];
    const zhLinks = readmeZh.match(OBTAINIUM_REDIRECT_RE) ?? [];

    expect(enLinks).toEqual([siteStableLink, siteNightlyLink]);
    expect(zhLinks).toEqual([siteStableLink, siteNightlyLink]);
  });

  it('points all Stable and Nightly AltStore links to GitHub Pages HTTPS JSON endpoints (no 302 octet-stream)', () => {
    expect(siteHtml).toContain(`altstore://source?url=${encodeURIComponent(SOURCE_URL)}`);
    expect(siteHtml).toContain(`altstore://source?url=${encodeURIComponent(NIGHTLY_SOURCE_URL)}`);
    expect(siteHtml).not.toContain('releases/download/nightly/altstore-nightly-source.json');
    expect(readmeEn).toContain(NIGHTLY_SOURCE_URL);
    expect(readmeZh).toContain(NIGHTLY_SOURCE_URL);
    expect(readmeEn).not.toContain('releases/download/nightly/altstore-nightly-source.json');
    expect(readmeZh).not.toContain('releases/download/nightly/altstore-nightly-source.json');
  });
});
