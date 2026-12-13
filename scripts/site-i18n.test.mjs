import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('Landing page (site/index.html) multi-language i18n parity', () => {
  const siteHtml = readFileSync(join(root, 'site/index.html'), 'utf8');

  it('has zero legacy lang="zh" elements and exact parity across zh-TW, zh-CN, and en', () => {
    const legacyZh = siteHtml.match(/(?<![-\w])lang="zh"/g) ?? [];
    const zhTW = siteHtml.match(/(?<![-\w])lang="zh-TW"/g) ?? [];
    const zhCN = siteHtml.match(/(?<![-\w])lang="zh-CN"/g) ?? [];
    const en = siteHtml.match(/(?<![-\w])lang="en"/g) ?? [];

    expect(legacyZh).toHaveLength(0);
    expect(zhTW.length).toBeGreaterThan(100);
    expect(zhCN).toHaveLength(zhTW.length);
    expect(en).toHaveLength(zhTW.length);
  });

  it('renders the scalable Globe language dropdown with zh-TW, zh-CN, and en options', () => {
    expect(siteHtml).toContain('id="langSwitcher"');
    expect(siteHtml).toContain('id="langMenu"');
    expect(siteHtml).toContain('data-lang-option="zh-TW"');
    expect(siteHtml).toContain('data-lang-option="zh-CN"');
    expect(siteHtml).toContain('data-lang-option="en"');
  });

  it('preserves latest APK & IPA version placeholders across pill and all 3 languages', () => {
    expect(siteHtml.match(/__LATEST_APK_VERSION__/g) ?? []).toHaveLength(4);
    expect(siteHtml.match(/__LATEST_IPA_VERSION__/g) ?? []).toHaveLength(4);
    expect(siteHtml).toContain('__LATEST_APK_URL__');
    expect(siteHtml).toContain('__LATEST_IPA_URL__');
  });

  it('contains CSS visibility rules for all 3 language states and H1 CJK typography', () => {
    expect(siteHtml).toContain("[data-lang='zh-TW'] [lang='zh-CN']");
    expect(siteHtml).toContain("[data-lang='zh-CN'] [lang='zh-TW']");
    expect(siteHtml).toContain("[data-lang='en'] [lang='zh-CN']");
    expect(siteHtml).toContain("[data-lang='zh-CN'] h1");
  });

  it('wires demo links with data-demo-base so language preference carries into the live Demo', () => {
    const demoBases = siteHtml.match(/data-demo-base="\.\/demo\/(?:nightly\/)?"/g) ?? [];
    expect(demoBases.length).toBeGreaterThanOrEqual(4);
  });

  it('provides localized WebP screenshots for every language and wires dynamic screenshot switching', () => {
    const langs = ['zh-TW', 'zh-CN', 'en'];
    const shots = ['desktop-today', 'today', 'trends', 'activity', 'settings'];

    for (const lang of langs) {
      for (const shot of shots) {
        const webpPath = join(root, 'site/screenshots', lang, `${shot}.webp`);
        expect(existsSync(webpPath), `missing ${webpPath}`).toBe(true);
        expect(statSync(webpPath).size, `empty ${webpPath}`).toBeGreaterThan(5000);
      }
    }

    for (const shot of shots) {
      const pngPath = join(root, 'docs/screenshots', `${shot}.png`);
      expect(existsSync(pngPath), `missing PNG fallback ${pngPath}`).toBe(true);
    }

    for (const readmeShot of [
      'docs/screenshots/readme-hero.png',
      'docs/screenshots/readme-mobile.png',
      'docs/screenshots/readme-trends.png',
      'docs/screenshots/zh-TW/readme-hero.png',
      'docs/screenshots/zh-TW/readme-mobile.png',
      'docs/screenshots/zh-TW/readme-trends.png',
    ]) {
      const absPath = join(root, readmeShot);
      expect(existsSync(absPath), `missing README showcase ${readmeShot}`).toBe(true);
      expect(statSync(absPath).size, `empty README showcase ${readmeShot}`).toBeGreaterThan(20000);
    }

    expect(siteHtml).toContain('window.__mpApplyShots');
    expect(siteHtml.match(/<picture data-shot="desktop-today">/g) ?? []).toHaveLength(1);
    expect(siteHtml.match(/<picture data-shot="today">/g) ?? []).toHaveLength(2);
    expect(siteHtml.match(/<picture data-shot="trends">/g) ?? []).toHaveLength(1);
    expect(siteHtml.match(/<picture data-shot="activity">/g) ?? []).toHaveLength(1);
    expect(siteHtml.match(/<picture data-shot="settings">/g) ?? []).toHaveLength(1);
  });
});
