// Generates an AltStore-compatible source manifest (`altstore-source.json`)
// from published GitHub Releases containing unsigned ARM64 `.ipa` assets.
//
// Usage:
//   node scripts/generate-altstore-source.mjs [outputPath]
//
// Environment variables:
//   GITHUB_TOKEN / GH_TOKEN  Optional token for authenticated GitHub API requests in CI
//   ALTSTORE_REPO            Override repository (default: chiehmin/miband-pulse)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REPO = 'chiehmin/miband-pulse';
export const SITE_BASE_URL = 'https://cmwang.dev/miband-pulse';
export const SOURCE_URL = `${SITE_BASE_URL}/altstore-source.json`;
export const NIGHTLY_SOURCE_URL = `${SITE_BASE_URL}/altstore-nightly-source.json`;
export const BUNDLE_ID = 'dev.cmwang.mibandpulse';
export const MIN_OS_VERSION = '15.0';

/**
 * Formats a date/ISO timestamp as strict RFC 3339 without fractional seconds
 * (`YYYY-MM-DDTHH:MM:SSZ`). AltStore Classic uses Swift's default `ISO8601DateFormatter`
 * without `.withFractionalSeconds`, so millisecond suffixes like `.505Z` fail decoding.
 */
export function formatAltStoreIsoDate(value) {
  const ts = value ? Date.parse(String(value)) : Date.now();
  const safeTs = Number.isFinite(ts) ? ts : Date.now();
  return new Date(safeTs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Strips leading `v` and any prerelease suffix so the version matches iOS
 * `CFBundleShortVersionString` (`MARKETING_VERSION`).
 */
export function normalizeIosVersion(tagOrVersion) {
  const raw = String(tagOrVersion ?? '').trim().replace(/^v/i, '');
  const match = raw.match(/^(\d+\.\d+\.\d+)/);
  return match ? match[1] : null;
}

/**
 * Parses an ISO timestamp string safely, returning 0 for missing/invalid values
 * so sort comparators never evaluate to NaN.
 */
function parseReleaseTimestamp(value) {
  const ts = Date.parse(String(value ?? ''));
  return Number.isFinite(ts) ? ts : 0;
}

/**
 * Converts GitHub Release markdown notes into clean plain text suitable for
 * AltStore release notes cards.
 */
export function sanitizeReleaseNotes(markdown, fallbackVersion) {
  const raw = String(markdown ?? '').trim();
  if (!raw) {
    return `MiBand Pulse v${fallbackVersion} release.`;
  }
  const cleaned = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // strip images/badges
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1') // unwrap markdown links
    .replace(/^#{1,6}\s+/gm, '') // strip heading hashes
    .replace(/\*\*([^*]+)\*\*/g, '$1') // unwrap bold
    .replace(/`([^`]+)`/g, '$1') // unwrap inline code
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned) {
    return `MiBand Pulse v${fallbackVersion} release.`;
  }
  return cleaned.length > 1800 ? `${cleaned.slice(0, 1797).trimEnd()}...` : cleaned;
}

/**
 * Picks the `.ipa` asset from a GitHub Release's asset list.
 */
export function findIpaAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return (
    assets.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.ipa') &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://github.com/'),
    ) ?? null
  );
}

/**
 * Picks the `.apk` asset from a GitHub Release's asset list.
 */
export function findApkAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return (
    assets.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.apk') &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://github.com/'),
    ) ?? null
  );
}

function compareSemverDesc(aVer, bVer) {
  const parse = (v) =>
    String(v || '0.0.0')
      .replace(/^[vV]/, '')
      .split(/[-+]/)[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(aVer);
  const pb = parse(bVer);
  for (let i = 0; i < 3; i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Extracts direct download URLs for the latest published Android APK and iOS IPA
 * from GitHub Releases (preferring stable releases over prereleases).
 */
export function extractLatestReleaseMeta(releases, repo = DEFAULT_REPO) {
  const published = (Array.isArray(releases) ? releases : [])
    .filter((rel) => rel && !rel.draft)
    .map((rel) => {
      const version = normalizeIosVersion(rel.tag_name || rel.name);
      if (!version) return null;
      const rawDate = rel.published_at || rel.created_at || '';
      const date = rawDate ? formatAltStoreIsoDate(rawDate) : '';
      const apk = findApkAsset(rel.assets);
      const ipa = findIpaAsset(rel.assets);
      return {
        prerelease: Boolean(rel.prerelease),
        version,
        tag: String(rel.tag_name || `v${version}`),
        publishedAt: date,
        releaseUrl:
          typeof rel.html_url === 'string' && rel.html_url.startsWith('https://github.com/')
            ? rel.html_url
            : `https://github.com/${repo}/releases/tag/${rel.tag_name}`,
        apk,
        ipa,
      };
    })
    .filter(Boolean);

  const stable = published.filter((r) => !r.prerelease);
  const pool = stable.length > 0 ? stable : published;
  pool.sort(
    (a, b) =>
      compareSemverDesc(a.version, b.version) ||
      parseReleaseTimestamp(b.publishedAt) - parseReleaseTimestamp(a.publishedAt),
  );

  const latestApkRel = pool.find((r) => r.apk) ?? null;
  const latestIpaRel = pool.find((r) => r.ipa) ?? null;
  const primary = latestApkRel ?? latestIpaRel ?? pool[0] ?? null;

  return {
    version: primary?.version ?? null,
    tag: primary?.tag ?? null,
    publishedAt: primary?.publishedAt ?? null,
    releaseUrl: primary?.releaseUrl ?? `https://github.com/${repo}/releases/latest`,
    apkUrl: latestApkRel?.apk?.browser_download_url ?? null,
    apkName: latestApkRel?.apk?.name ?? null,
    apkVersion: latestApkRel?.version ?? null,
    apkSizeBytes: latestApkRel?.apk ? Number(latestApkRel.apk.size) || null : null,
    ipaUrl: latestIpaRel?.ipa?.browser_download_url ?? null,
    ipaName: latestIpaRel?.ipa?.name ?? null,
    ipaVersion: latestIpaRel?.version ?? null,
    ipaSizeBytes: latestIpaRel?.ipa ? Number(latestIpaRel.ipa.size) || null : null,
  };
}

/**
 * Builds the AltStore source JSON object from an array of GitHub Release
 * payloads (as returned by `GET /repos/:owner/:repo/releases`).
 *
 * Intentionally omits `buildVersion` inside `versions[]` so AltStore
 * compares `version` (`CFBundleShortVersionString`) directly without failing on
 * CI run-number `CFBundleVersion` differences.
 */
export function buildAltStoreSource(releases, repo = DEFAULT_REPO) {
  const validReleases = (Array.isArray(releases) ? releases : [])
    .filter((rel) => rel && !rel.draft)
    .map((rel) => {
      const ipa = findIpaAsset(rel.assets);
      const version = normalizeIosVersion(rel.tag_name || rel.name);
      if (!ipa || !version) return null;
      const rawDate = rel.published_at || rel.created_at || '';
      const date = rawDate ? formatAltStoreIsoDate(rawDate) : '';
      return {
        prerelease: Boolean(rel.prerelease),
        version,
        date,
        localizedDescription: sanitizeReleaseNotes(rel.body, version),
        downloadURL: ipa.browser_download_url,
        size: Number(ipa.size) || 0,
        minOSVersion: MIN_OS_VERSION,
        releaseUrl:
          typeof rel.html_url === 'string' && rel.html_url.startsWith('https://github.com/')
            ? rel.html_url
            : `https://github.com/${repo}/releases/tag/${rel.tag_name}`,
      };
    })
    .filter(Boolean);

  // Prefer stable releases when available; fall back to prereleases only if no stable IPA exists yet.
  const stable = validReleases.filter((r) => !r.prerelease);
  const chosen = stable.length > 0 ? stable : validReleases;

  // Deduplicate by version (keep newest published entry) and sort by SemVer descending (timestamp tie-breaker).
  chosen.sort(
    (a, b) =>
      compareSemverDesc(a.version, b.version) ||
      parseReleaseTimestamp(b.date) - parseReleaseTimestamp(a.date),
  );
  const seenVersions = new Set();
  const versions = [];
  for (const item of chosen) {
    if (seenVersions.has(item.version)) continue;
    seenVersions.add(item.version);
    versions.push({
      version: item.version,
      date: item.date,
      localizedDescription: item.localizedDescription,
      downloadURL: item.downloadURL,
      size: item.size,
      minOSVersion: item.minOSVersion,
    });
  }

  const latest = versions[0] ?? null;

  const appEntry = {
    name: 'MiBand Pulse',
    bundleIdentifier: BUNDLE_ID,
    developerName: 'Chieh-Min Wang',
    subtitle: 'HRV Recovery, Anomaly Radar, Strain, Stress & VO₂ max',
    localizedDescription:
      'Unlock the full physiology potential of your Xiaomi Mi Band — with zero home server and zero subscriptions.\n\n' +
      'MiBand Pulse connects directly to Xiaomi Mi Fitness Cloud from your iPhone, stores 120+ days of history in on-device SQLite (credentials encrypted in device-only iOS Keychain), and computes transparent, unit-tested sports-science metrics across 4 dedicated tabs (Today, Trends, Activity, Settings):\n' +
      '• Recovery Score (0–100%) & 7-Day HRV Status from overnight ln(HRV), Resting HR, Sleep & SpO₂ vs. your 30–60 day personal baseline\n' +
      '• Health Monitor (Body Anomaly Radar): screens overnight RHR, ln(HRV), median SpO₂ & breath rate for early illness/fatigue alerts, auto-capping daily target strain at 0–25% with cross-timezone jet-lag protection\n' +
      '• Cardiovascular Strain (0–100% & 0–21) via Banister exponential TRIMP, daily target zone & HR curve with hourly steps overlay\n' +
      '• Dynamic Sleep Need, Sleep Depth (onset latency, awakenings, regularity & breathing rate) & cross-timezone jet-lag protection\n' +
      '• Daytime Stress curve, Recovery Balance & Stress × Next-Day HRV correlation, plus Today vs. 7D vs. 30D multi-period comparison\n' +
      '• Elevation-aware VO₂ max, Fitness Age (FRIEND norms), Weekly Load Balance (ACWR), filterable expandable Workout Logs & Flex-HR calorie burn\n\n' +
      '100% open source (CC BY-NC-SA 4.0) with no paid Apple Developer entitlements required.',
    iconURL: `${SITE_BASE_URL}/icon-512.png`,
    tintColor: '#10b981',
    category: 'lifestyle',
    screenshotURLs: [
      `${SITE_BASE_URL}/screenshots/today.png`,
      `${SITE_BASE_URL}/screenshots/trends.png`,
      `${SITE_BASE_URL}/screenshots/activity.png`,
      `${SITE_BASE_URL}/screenshots/settings.png`,
    ],
    screenshots: {
      iphone: [
        {
          imageURL: `${SITE_BASE_URL}/screenshots/today.png`,
          width: 828,
          height: 1720,
        },
        {
          imageURL: `${SITE_BASE_URL}/screenshots/trends.png`,
          width: 828,
          height: 1720,
        },
        {
          imageURL: `${SITE_BASE_URL}/screenshots/activity.png`,
          width: 828,
          height: 1720,
        },
        {
          imageURL: `${SITE_BASE_URL}/screenshots/settings.png`,
          width: 828,
          height: 1720,
        },
      ],
    },
    ...(latest
      ? {
          version: latest.version,
          versionDate: latest.date,
          versionDescription: latest.localizedDescription,
          downloadURL: latest.downloadURL,
          size: latest.size,
        }
      : {}),
    versions,
    appPermissions: {
      entitlements: [],
      privacy: {},
    },
  };

  const news = latest
    ? [
        {
          title: `MiBand Pulse v${latest.version} is out`,
          identifier: `miband-pulse-release-${latest.version}`,
          caption: 'Tap to install or update directly in AltStore.',
          date: latest.date,
          tintColor: '#10b981',
          imageURL: `${SITE_BASE_URL}/og-image.png`,
          notify: true,
          appID: BUNDLE_ID,
          url: chosen[0]?.releaseUrl ?? `https://github.com/${repo}/releases/latest`,
        },
      ]
    : [];

  return {
    name: 'MiBand Pulse',
    identifier: `${BUNDLE_ID}.source`,
    sourceURL: SOURCE_URL,
    subtitle: 'Open-source HRV Recovery, Strain & Sleep analytics for Xiaomi Mi Bands',
    description:
      'Official AltStore source for MiBand Pulse. Subscribe once to install and receive automatic updates for the standalone zero-server iOS app.',
    iconURL: `${SITE_BASE_URL}/icon-512.png`,
    headerURL: `${SITE_BASE_URL}/og-image.png`,
    website: `${SITE_BASE_URL}/`,
    tintColor: '#10b981',
    featuredApps: [BUNDLE_ID],
    apps: [appEntry],
    news,
  };
}

/**
 * Builds a dedicated rolling Nightly AltStore source JSON (`altstore-nightly-source.json`)
 * hosted as an asset on the `nightly` GitHub pre-release. Includes `buildVersion` matching
 * `CFBundleVersion` (`GITHUB_RUN_NUMBER`) so AltStore detects every new Nightly build as an
 * update while sharing `dev.cmwang.mibandpulse` for in-place upgrades.
 */
export function buildNightlyAltStoreSource({
  version,
  buildVersion,
  ipaSize,
  sha = '',
  refName = 'main',
  date = new Date().toISOString(),
  repo = DEFAULT_REPO,
  sourceUrl = NIGHTLY_SOURCE_URL,
}) {
  const normalizedVersion = normalizeIosVersion(version) || '0.1.0';
  const normalizedBuild = String(buildVersion ?? '1').replace(/[^0-9]/g, '') || '1';
  const shortSha = String(sha ?? '').trim().slice(0, 7);
  const cleanRef = String(refName ?? 'main').trim() || 'main';
  const cleanDate = formatAltStoreIsoDate(date);
  const cacheBuster = shortSha
    ? `build=${normalizedBuild}&sha=${shortSha}`
    : `build=${normalizedBuild}`;
  const downloadURL = `https://github.com/${repo}/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa?${cacheBuster}`;
  const sourceURL = sourceUrl || NIGHTLY_SOURCE_URL;
  const releaseUrl = `https://github.com/${repo}/releases/tag/nightly`;
  const localizedDescription = [
    `Nightly Preview build from ${cleanRef}${shortSha ? ` (${shortSha})` : ''} · build #${normalizedBuild}.`,
    'Verified by automated Android Emulator smoke tests. Use this channel to test upcoming fixes before the next stable release.',
    'Shares the same Bundle ID (dev.cmwang.mibandpulse) so your local SQLite history and Mi login stay intact.',
  ].join('\n');

  const versionEntry = {
    version: normalizedVersion,
    buildVersion: normalizedBuild,
    date: cleanDate,
    localizedDescription,
    downloadURL,
    size: Number(ipaSize) || 0,
    minOSVersion: MIN_OS_VERSION,
  };

  return {
    name: 'MiBand Pulse (Nightly)',
    identifier: `${BUNDLE_ID}.source.nightly`,
    sourceURL,
    subtitle: 'Pre-release Nightly builds of MiBand Pulse for early testing',
    description:
      'Rolling Nightly AltStore source for MiBand Pulse. Pull to refresh in AltStore to install the latest pre-release iOS build before stable releases ship.',
    iconURL: `${SITE_BASE_URL}/icon-512.png`,
    headerURL: `${SITE_BASE_URL}/og-image.png`,
    website: `${SITE_BASE_URL}/`,
    tintColor: '#f59e0b',
    featuredApps: [BUNDLE_ID],
    apps: [
      {
        name: 'MiBand Pulse (Nightly)',
        bundleIdentifier: BUNDLE_ID,
        developerName: 'Chieh-Min Wang',
        subtitle: 'Pre-release Nightly — HRV Recovery, Strain & Sleep for Xiaomi Mi Bands',
        localizedDescription:
          'Rolling Nightly pre-release channel for MiBand Pulse.\n\n' +
          'Shares the same Bundle ID (dev.cmwang.mibandpulse) as the stable release so updates install in place without losing SQLite history or using an extra free Apple ID App ID slot.',
        iconURL: `${SITE_BASE_URL}/icon-512.png`,
        tintColor: '#f59e0b',
        category: 'lifestyle',
        screenshotURLs: [
          `${SITE_BASE_URL}/screenshots/today.png`,
          `${SITE_BASE_URL}/screenshots/trends.png`,
          `${SITE_BASE_URL}/screenshots/activity.png`,
          `${SITE_BASE_URL}/screenshots/settings.png`,
        ],
        screenshots: {
          iphone: [
            { imageURL: `${SITE_BASE_URL}/screenshots/today.png`, width: 828, height: 1720 },
            { imageURL: `${SITE_BASE_URL}/screenshots/trends.png`, width: 828, height: 1720 },
            { imageURL: `${SITE_BASE_URL}/screenshots/activity.png`, width: 828, height: 1720 },
            { imageURL: `${SITE_BASE_URL}/screenshots/settings.png`, width: 828, height: 1720 },
          ],
        },
        version: versionEntry.version,
        buildVersion: versionEntry.buildVersion,
        versionDate: versionEntry.date,
        versionDescription: versionEntry.localizedDescription,
        downloadURL: versionEntry.downloadURL,
        size: versionEntry.size,
        versions: [versionEntry],
        appPermissions: {
          entitlements: [],
          privacy: {},
        },
      },
    ],
    news: [
      {
        title: `MiBand Pulse Nightly #${normalizedBuild}${shortSha ? ` (${shortSha})` : ''}`,
        identifier: `miband-pulse-nightly-${normalizedBuild}`,
        caption: 'Pull to refresh in AltStore to install the latest pre-release build.',
        date: cleanDate,
        tintColor: '#f59e0b',
        imageURL: `${SITE_BASE_URL}/og-image.png`,
        notify: true,
        appID: BUNDLE_ID,
        url: releaseUrl,
      },
    ],
  };
}

/**
 * Extracts a live Nightly AltStore manifest from the `nightly` pre-release entry
 * in GitHub's `/releases` array so GitHub Pages can host `altstore-nightly-source.json`
 * directly with HTTP 200 and `Content-Type: application/json` (no 302 octet-stream).
 */
export function buildNightlyAltStoreSourceFromReleases(
  releases,
  { repo = DEFAULT_REPO, fallbackVersion = '0.2.3' } = {},
) {
  const list = Array.isArray(releases) ? releases : [];
  const nightlyRel = list.find((r) => r && !r.draft && String(r.tag_name ?? '') === 'nightly');
  if (!nightlyRel) return null;
  const ipa = findIpaAsset(nightlyRel.assets);
  if (!ipa) return null;

  const title = String(nightlyRel.name ?? '');
  const body = String(nightlyRel.body ?? '');
  const titleVerMatch = title.match(/v?(\d+\.\d+\.\d+)-nightly\+(\d+)/i);
  const bodyVerMatch = body.match(/v?(\d+\.\d+\.\d+)-nightly\+(\d+)(?:\.([0-9a-f]{7,}))?/i);
  const runMatch = body.match(/run #(\d+)/i);
  const shaMatch =
    bodyVerMatch?.[3] ||
    title.match(/[·(]\s*([0-9a-f]{7,})\s*\)/i)?.[1] ||
    body.match(/`([0-9a-f]{7,})`/)?.[1] ||
    '';

  const version = titleVerMatch?.[1] || bodyVerMatch?.[1] || fallbackVersion;
  const buildVersion = titleVerMatch?.[2] || bodyVerMatch?.[2] || runMatch?.[1] || '1';
  const date = ipa.updated_at || nightlyRel.published_at || nightlyRel.created_at || new Date().toISOString();

  return buildNightlyAltStoreSource({
    version,
    buildVersion,
    ipaSize: Number(ipa.size) || 0,
    sha: shaMatch,
    refName: 'main',
    date,
    repo,
    sourceUrl: NIGHTLY_SOURCE_URL,
  });
}

async function fetchReleasesWithRetry(fetchImpl, repo, token, maxAttempts = 3) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MiBand-Pulse-AltStore-Generator',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const url = `https://api.github.com/repos/${repo}/releases?per_page=100`;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15_000) : null;
    try {
      const res = await fetchImpl(url, { headers, signal: controller?.signal });
      if (!res.ok) {
        throw new Error(`GitHub Releases API returned HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!Array.isArray(data)) {
        throw new Error('GitHub Releases API returned a non-array payload');
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        const delayMs = attempt * 1000;
        await new Promise((r) => setTimeout(r, delayMs));
      }
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('Failed to fetch GitHub Releases');
}

/**
 * Fetches releases from GitHub REST API and writes `altstore-source.json`.
 * In CI (`CI=true` or `options.strict=true`), fails non-zero if GitHub Releases cannot be
 * retrieved so a transient API error never overwrites production `altstore-source.json` with
 * an empty version list.
 */
async function fetchNightlyReleaseByTag(fetchImpl, repo, token, maxAttempts = 3) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MiBand-Pulse-AltStore-Generator',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const url = `https://api.github.com/repos/${repo}/releases/tags/nightly`;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15_000) : null;
    try {
      const res = await fetchImpl(url, { headers, signal: controller?.signal });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`GitHub nightly tag API returned HTTP ${res.status}`);
      }
      const data = await res.json();
      return data && typeof data === 'object' ? data : null;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('Failed to fetch nightly release tag');
}

export async function generateAltStoreSourceFile(outputPath, options = {}) {
  const repo = options.repo || process.env.ALTSTORE_REPO || DEFAULT_REPO;
  const token = options.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const strict =
    typeof options.strict === 'boolean'
      ? options.strict
      : process.env.CI === 'true' || process.env.CI === '1';
  const maxAttempts = options.maxAttempts ?? (strict ? 3 : 2);

  let releases = [];
  try {
    releases = await fetchReleasesWithRetry(fetchImpl, repo, token, maxAttempts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (strict) {
      throw new Error(
        `[altstore-source] Aborting deploy: failed to fetch GitHub Releases for ${repo} (${msg}). Refusing to publish an empty altstore-source.json.`,
      );
    }
    console.warn(
      `[altstore-source] Warning: could not fetch GitHub Releases (${msg}); emitting manifest with empty versions (non-CI local build).`,
    );
  }

  const manifest = buildAltStoreSource(releases, repo);
  const latestRelease = extractLatestReleaseMeta(releases, repo);
  let nightlyPool = releases;
  if (
    options.nightlyOutputPath &&
    !releases.some((r) => r && !r.draft && String(r.tag_name ?? '') === 'nightly')
  ) {
    // Rolling `nightly` keeps its original `created_at`, so once >100 newer releases exist
    // it falls off `/releases?per_page=100`; fetch `/releases/tags/nightly` directly as fallback.
    try {
      const directNightly = await fetchNightlyReleaseByTag(fetchImpl, repo, token, maxAttempts);
      if (directNightly) {
        nightlyPool = [...releases, directNightly];
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (strict) {
        throw new Error(
          `[altstore-source] Aborting deploy: failed to fetch nightly release tag for ${repo} (${msg}). Refusing to drop altstore-nightly-source.json.`,
        );
      }
      console.warn(
        `[altstore-source] Warning: could not fetch nightly release tag (${msg}); skipping altstore-nightly-source.json.`,
      );
    }
  }
  const nightlyManifest = buildNightlyAltStoreSourceFromReleases(nightlyPool, {
    repo,
    fallbackVersion: latestRelease.version || '0.0.0',
  });
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  if (options.nightlyOutputPath && nightlyManifest) {
    mkdirSync(dirname(options.nightlyOutputPath), { recursive: true });
    writeFileSync(
      options.nightlyOutputPath,
      `${JSON.stringify(nightlyManifest, null, 2)}\n`,
      'utf8',
    );
  }
  if (options.latestReleaseOutputPath) {
    mkdirSync(dirname(options.latestReleaseOutputPath), { recursive: true });
    writeFileSync(
      options.latestReleaseOutputPath,
      `${JSON.stringify(latestRelease, null, 2)}\n`,
      'utf8',
    );
  }

  const count = manifest.apps[0]?.versions?.length ?? 0;
  const latestVer = manifest.apps[0]?.versions?.[0]?.version ?? 'none yet';
  console.log(
    `Generated ${outputPath} (${count} iOS IPA version(s), latest: ${latestVer}, apk: ${latestRelease.apkName ?? 'none'}).`,
  );
  return { manifest, latestRelease, nightlyManifest };
}

const isCliEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCliEntry) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  if (args[0] === '--nightly') {
    const outPath = args[1]
      ? resolve(args[1])
      : join(root, 'nightly-assets/altstore-nightly-source.json');
    const getFlag = (name) => {
      const idx = args.indexOf(name);
      return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
    };
    const manifest = buildNightlyAltStoreSource({
      version: getFlag('--version') || '0.1.0',
      buildVersion: getFlag('--build-version') || '1',
      ipaSize: Number(getFlag('--ipa-size') || '0'),
      sha: getFlag('--sha'),
      refName: getFlag('--ref') || 'main',
      repo: getFlag('--repo') || process.env.ALTSTORE_REPO || DEFAULT_REPO,
    });
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(
      `Generated Nightly AltStore source at ${outPath} (v${manifest.apps[0].version} build ${manifest.apps[0].buildVersion}, ${manifest.apps[0].size} bytes).`,
    );
  } else {
    const outArg = args[0] ? resolve(args[0]) : join(root, '_site/altstore-source.json');
    await generateAltStoreSourceFile(outArg);
  }
}
