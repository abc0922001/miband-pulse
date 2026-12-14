// Single-source-of-truth version synchronizer for MiBand Pulse.
//
// Usage:
//   node scripts/sync-version.mjs              # Sync root package.json version to all workspaces & iOS
//   node scripts/sync-version.mjs 0.1.3        # Bump root package.json to 0.1.3 and sync everywhere
//   node scripts/sync-version.mjs v0.1.3       # Leading "v" is stripped automatically
//   node scripts/sync-version.mjs --check      # Exit non-zero if any tracked version file drifted
//   node scripts/sync-version.mjs --ios-only 0.1.3  # Only update iOS MARKETING_VERSION (e.g. CI dev builds)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const WORKSPACE_PKGS = [
  'package.json',
  'packages/core/package.json',
  'packages/server/package.json',
  'packages/web/package.json',
  'packages/mobile/package.json',
];

const LOCKFILE = 'package-lock.json';
const IOS_PBXPROJ = 'packages/mobile/ios/App/App.xcodeproj/project.pbxproj';
const ANDROID_GRADLE = 'packages/mobile/android/app/build.gradle';

const SEMVER_RE = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;

function parseArgs(argv) {
  let check = false;
  let iosOnly = false;
  let buildNumber = null;
  let explicitVersion = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') {
      check = true;
    } else if (arg === '--ios-only') {
      iosOnly = true;
    } else if (arg === '--build-number') {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next)) {
        console.error(`Invalid or missing value for --build-number: "${next ?? ''}"`);
        process.exit(1);
      }
      buildNumber = next;
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: "${arg}"`);
      process.exit(1);
    } else {
      explicitVersion = arg;
    }
  }
  return { check, iosOnly, buildNumber, explicitVersion };
}

function readJson(relPath) {
  return JSON.parse(readFileSync(join(root, relPath), 'utf8'));
}

function writeJson(relPath, obj) {
  writeFileSync(join(root, relPath), `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function toIosMarketingVersion(semver) {
  // CFBundleShortVersionString / MARKETING_VERSION must be strictly numeric X.Y.Z on iOS.
  return semver.split(/[-+]/)[0];
}

const { check, iosOnly, buildNumber, explicitVersion } = parseArgs(process.argv.slice(2));

const rootPkg = readJson('package.json');
let targetVersion = rootPkg.version;

if (explicitVersion) {
  const m = SEMVER_RE.exec(explicitVersion.trim());
  if (!m) {
    console.error(`Invalid semver version: "${explicitVersion}" (expected X.Y.Z or vX.Y.Z)`);
    process.exit(1);
  }
  targetVersion = m[1];
}

if (!targetVersion || !SEMVER_RE.test(targetVersion)) {
  console.error(`Invalid root package.json version: "${targetVersion}"`);
  process.exit(1);
}

const iosMarketingVersion = toIosMarketingVersion(targetVersion);
const drifts = [];
const updated = [];

if (!iosOnly) {
  for (const rel of WORKSPACE_PKGS) {
    const pkg = readJson(rel);
    if (pkg.version !== targetVersion) {
      if (check) {
        drifts.push(`${rel}: ${pkg.version} !== ${targetVersion}`);
      } else {
        pkg.version = targetVersion;
        writeJson(rel, pkg);
        updated.push(rel);
      }
    }
  }

  // Keep package-lock.json root & workspace entries in sync with package.json files.
  const lock = readJson(LOCKFILE);
  let lockChanged = false;
  if (lock.version !== targetVersion) {
    if (check) {
      drifts.push(`${LOCKFILE} (root): ${lock.version} !== ${targetVersion}`);
    } else {
      lock.version = targetVersion;
      lockChanged = true;
    }
  }
  const lockPackageKeys = ['', 'packages/core', 'packages/server', 'packages/web', 'packages/mobile'];
  if (lock.packages && typeof lock.packages === 'object') {
    for (const key of lockPackageKeys) {
      const entry = lock.packages[key];
      if (entry && entry.version !== targetVersion) {
        if (check) {
          drifts.push(`${LOCKFILE} (packages["${key}"]): ${entry.version} !== ${targetVersion}`);
        } else {
          entry.version = targetVersion;
          lockChanged = true;
        }
      }
    }
  }
  if (lockChanged) {
    writeJson(LOCKFILE, lock);
    updated.push(LOCKFILE);
  }

  // Keep Android Gradle fallback version in sync with root package.json
  const gradleAbs = join(root, ANDROID_GRADLE);
  const gradleOriginal = readFileSync(gradleAbs, 'utf8');
  const gradleMatches = [...gradleOriginal.matchAll(/def fallbackPackageVersion = "([^"]+)"/g)];
  if (gradleMatches.length === 0) {
    console.error(`No fallbackPackageVersion entry found in ${ANDROID_GRADLE}`);
    process.exit(1);
  }
  for (const m of gradleMatches) {
    if (m[1] !== targetVersion) {
      if (check) {
        drifts.push(`${ANDROID_GRADLE}: fallbackPackageVersion ${m[1]} !== ${targetVersion}`);
      }
    }
  }
  if (!check) {
    const gradleNext = gradleOriginal.replace(
      /def fallbackPackageVersion = "[^"]+"/g,
      `def fallbackPackageVersion = "${targetVersion}"`,
    );
    if (gradleNext !== gradleOriginal) {
      writeFileSync(gradleAbs, gradleNext, 'utf8');
      updated.push(ANDROID_GRADLE);
    }
  }
}

// Sync iOS MARKETING_VERSION (and optional CURRENT_PROJECT_VERSION) in project.pbxproj
const pbxAbs = join(root, IOS_PBXPROJ);
const pbxOriginal = readFileSync(pbxAbs, 'utf8');
let pbxNext = pbxOriginal;

const marketingMatches = [...pbxOriginal.matchAll(/MARKETING_VERSION = "?([^";]+)"?;/g)];
if (marketingMatches.length === 0) {
  console.error(`No MARKETING_VERSION entries found in ${IOS_PBXPROJ}`);
  process.exit(1);
}
for (const m of marketingMatches) {
  if (m[1].trim() !== iosMarketingVersion) {
    if (check) {
      drifts.push(`${IOS_PBXPROJ}: MARKETING_VERSION ${m[1].trim()} !== ${iosMarketingVersion}`);
    }
  }
}
if (!check) {
  pbxNext = pbxNext.replace(
    /MARKETING_VERSION = "?[^";]+"?;/g,
    `MARKETING_VERSION = ${iosMarketingVersion};`,
  );
  if (buildNumber && /^\d+$/.test(buildNumber)) {
    pbxNext = pbxNext.replace(
      /CURRENT_PROJECT_VERSION = "?[^";]+"?;/g,
      `CURRENT_PROJECT_VERSION = ${buildNumber};`,
    );
  }
  if (pbxNext !== pbxOriginal) {
    writeFileSync(pbxAbs, pbxNext, 'utf8');
    updated.push(IOS_PBXPROJ);
  }
}

if (check) {
  if (drifts.length > 0) {
    console.error(`Version drift detected (expected ${targetVersion} / iOS ${iosMarketingVersion}):`);
    for (const d of drifts) console.error(`  - ${d}`);
    console.error('Run `npm run version:sync` to synchronize all version files.');
    process.exit(1);
  }
  console.log(`All version files are in sync at ${targetVersion} (iOS ${iosMarketingVersion}).`);
} else if (updated.length > 0) {
  console.log(`Synced version ${targetVersion} (iOS ${iosMarketingVersion}) to: ${updated.join(', ')}`);
} else {
  console.log(`Version already in sync at ${targetVersion} (iOS ${iosMarketingVersion}).`);
}
