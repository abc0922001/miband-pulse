#!/usr/bin/env node
/**
 * Architecture boundary & static hygiene checker for MiBand Pulse monorepo.
 *
 * Enforces:
 *  1. `packages/mobile/src/native/` never imports `@miband-pulse/web`.
 *  2. `packages/core/src/analytics/` and `packages/core/src/storage/` never import `../miclient/`.
 *  3. `packages/core/src/` never references browser-only DOM globals (`window`, `document`, `localStorage`, `sessionStorage`).
 *  4. `packages/core/src/` has zero circular relative imports (strict DAG).
 *  5. Metric SQLite table DDL (`CREATE TABLE ... heart_rate_samples|...`) lives only in `packages/core/src/storage/schema.ts`
 *     (excluding the legacy v1->v2 migration in `packages/server/src/storage/migrations.ts`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function walkTs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__') continue;
      out.push(...walkTs(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

function rel(filePath) {
  return path.relative(ROOT, filePath).replace(/\\/g, '/');
}

function stripComments(text) {
  // Single pass: preserve string/template literals intact while stripping // and /* */ comments
  // so URLs like 'https://...' inside strings never truncate the rest of the line.
  return text.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"|`(?:\\.|[^`\\])*`/g,
    (m) => (m.startsWith('/') ? '' : m),
  );
}

function stripCommentsAndStrings(text) {
  // Single pass: strip comments AND string/template literals safely.
  return text.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"|`(?:\\.|[^`\\])*`/g,
    (m) => (m.startsWith('/') ? '' : '""'),
  );
}

// 1. Mobile native layer must never import @miband-pulse/web (static, dynamic, or relative)
const mobileWebImportRe =
  /(?:(?:from|import)\s*['"]|import\s*\(\s*['"]|require\s*\(\s*['"])(?:@miband-pulse\/web(?:\/|['"])|(?:\.\.\/)+web(?:\/|['"]))/;
for (const file of walkTs(path.join(ROOT, 'packages/mobile/src/native'))) {
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  if (mobileWebImportRe.test(text)) {
    failures.push(`[mobile-boundary] ${rel(file)} imports @miband-pulse/web`);
  }
}

// 2. Core analytics & storage must never depend on miclient (static, dynamic, with or without trailing slash)
const miClientImportRe =
  /(?:(?:from|import)\s*['"]|import\s*\(\s*['"]|require\s*\(\s*['"])(?:\.\.\/)+miclient(?:\/|['"]|\.js['"])/;
for (const subdir of ['analytics', 'storage']) {
  for (const file of walkTs(path.join(ROOT, 'packages/core/src', subdir))) {
    const text = stripComments(fs.readFileSync(file, 'utf8'));
    if (miClientImportRe.test(text)) {
      failures.push(`[core-layer] ${rel(file)} imports from ../miclient`);
    }
  }
}

// 3. Core must stay runtime-agnostic (no browser-only DOM globals)
const browserGlobalRe =
  /(?:(?<![.\w$])|(?<=\bglobalThis\.))(window|document|localStorage|sessionStorage)\b(?!\s*:)/;
const coreFiles = walkTs(path.join(ROOT, 'packages/core/src'));
for (const file of coreFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const stripped = stripCommentsAndStrings(text);
  const m = stripped.match(browserGlobalRe);
  if (m) {
    failures.push(`[core-portable] ${rel(file)} references browser global "${m[1]}"`);
  }
}

// 4. Zero circular relative imports in packages/core/src (static and dynamic)
const coreGraph = new Map();
const importRe =
  /(?:(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\))/g;
for (const file of coreFiles) {
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  const deps = [];
  let match;
  while ((match = importRe.exec(text)) !== null) {
    const spec = match[1] ?? match[2];
    const base = path.resolve(path.dirname(file), spec.replace(/\.js$/, '.ts'));
    const candidate = fs.existsSync(base)
      ? base
      : fs.existsSync(path.join(base.replace(/\.ts$/, ''), 'index.ts'))
        ? path.join(base.replace(/\.ts$/, ''), 'index.ts')
        : null;
    if (candidate) deps.push(candidate);
  }
  coreGraph.set(file, deps);
}

const visited = new Set();
const onStack = new Set();
const stack = [];
function dfs(node) {
  visited.add(node);
  onStack.add(node);
  stack.push(node);
  for (const dep of coreGraph.get(node) ?? []) {
    if (!visited.has(dep)) {
      dfs(dep);
    } else if (onStack.has(dep)) {
      const cycleStart = stack.indexOf(dep);
      const cycle = [...stack.slice(cycleStart), dep].map(rel).join(' -> ');
      failures.push(`[core-cycle] Circular import detected: ${cycle}`);
    }
  }
  stack.pop();
  onStack.delete(node);
}
for (const file of coreFiles) {
  if (!visited.has(file)) dfs(file);
}

// 5. Metric table DDL must stay unified in packages/core/src/storage/schema.ts
const metricTableDdlRe =
  /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:heart_rate_samples|resting_hr_daily|sleep_sessions|spo2_samples|stress_samples|steps_hourly|calories_hourly|workouts)\b/i;
for (const pkg of ['packages/server/src', 'packages/mobile/src']) {
  for (const file of walkTs(path.join(ROOT, pkg))) {
    const r = rel(file);
    if (r === 'packages/server/src/storage/migrations.ts') continue;
    const text = stripComments(fs.readFileSync(file, 'utf8'));
    if (metricTableDdlRe.test(text)) {
      failures.push(`[ddl-drift] ${r} defines metric table DDL outside core/src/storage/schema.ts`);
    }
  }
}

if (failures.length > 0) {
  console.error(`❌ Architecture audit failed (${failures.length} issue(s)):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `✅ Architecture audit passed (${coreFiles.length} core modules verified: zero cycles, strict layer boundaries, single DDL source).`,
);
