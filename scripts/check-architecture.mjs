#!/usr/bin/env node
/**
 * Architecture boundary & static hygiene checker for MiBand Pulse monorepo.
 *
 * Uses the TypeScript compiler AST (`ts.createSourceFile`) rather than regex stripping
 * so template literal expressions, ternaries, regex literals, dynamic `import()`,
 * extensionless relative imports, and multi-line exports are analyzed accurately.
 *
 * Enforces:
 *  1. `packages/mobile/src/native/` never imports `@miband-pulse/web` (or relative `web/`).
 *  2. `packages/core/src/analytics/` and `packages/core/src/storage/` never import `../miclient`.
 *  3. `packages/core/src/` never references browser-only DOM globals (`window`, `document`, `localStorage`, `sessionStorage`).
 *  4. `packages/core/src/` has zero circular relative imports (strict DAG).
 *  5. Metric SQLite table DDL (`CREATE TABLE ... heart_rate_samples|...`) lives only in `packages/core/src/storage/schema.ts`
 *     (excluding the legacy v1->v2 migration in `packages/server/src/storage/migrations.ts`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER_GLOBALS = new Set(['window', 'document', 'localStorage', 'sessionStorage']);
const MOBILE_WEB_SPEC_RE = /^(?:@miband-pulse\/web(?:\/|$)|(?:\.\.\/)+web(?:\/|$))/;
const CORE_MICLIENT_SPEC_RE = /^(?:\.\.\/)+miclient(?:\/|\.js$|\.ts$|$)/;
const METRIC_TABLE_DDL_RE =
  /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:heart_rate_samples|resting_hr_daily|sleep_sessions|spo2_samples|stress_samples|steps_hourly|calories_hourly|workouts)\b/i;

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

export function parseSourceFile(filePath, text) {
  const kind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
}

/**
 * Collects all static import/export specifiers, dynamic `import('...')`, `require('...')`,
 * and TypeScript `import('...').Type` module specifiers from a parsed SourceFile.
 */
export function collectModuleSpecifiers(sf) {
  const specs = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (
        ts.isStringLiteralLike(firstArg) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      ) {
        specs.push(firstArg.text);
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      specs.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

/**
 * Returns browser-only DOM global identifiers referenced as runtime values in `sf`
 * (including inside template expressions, ternaries, shorthand properties, and `globalThis.window`).
 * Ignores comments, string/regex literals, property keys, type annotations, and member accesses (`obj.window`).
 */
export function findBrowserGlobalReferences(sf) {
  const found = [];
  const visit = (node) => {
    if (ts.isIdentifier(node) && BROWSER_GLOBALS.has(node.text)) {
      const parent = node.parent;
      let isNonReference = false;

      if (parent) {
        if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
          // `obj.window` is a property read, EXCEPT `globalThis.window` which accesses the global.
          const isGlobalThis =
            ts.isIdentifier(parent.expression) && parent.expression.text === 'globalThis';
          isNonReference = !isGlobalThis;
        } else if (
          (ts.isPropertyAssignment(parent) ||
            ts.isPropertySignature(parent) ||
            ts.isPropertyDeclaration(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isMethodSignature(parent) ||
            ts.isGetAccessorDeclaration(parent) ||
            ts.isSetAccessorDeclaration(parent) ||
            ts.isEnumMember(parent) ||
            ts.isParameter(parent) ||
            ts.isTypeAliasDeclaration(parent) ||
            ts.isInterfaceDeclaration(parent) ||
            ts.isClassDeclaration(parent) ||
            ts.isFunctionDeclaration(parent) ||
            ts.isTypeParameterDeclaration(parent) ||
            ts.isLabeledStatement(parent) ||
            ts.isBreakOrContinueStatement(parent) ||
            ts.isJsxAttribute(parent)) &&
          parent.name === node
        ) {
          isNonReference = true;
        } else if (
          (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isBindingElement(parent)) &&
          (parent.propertyName === node || parent.name === node)
        ) {
          isNonReference = true;
        } else if (ts.isTypeReferenceNode(parent) && parent.typeName === node) {
          isNonReference = true;
        } else if (ts.isQualifiedName(parent) && parent.right === node) {
          isNonReference = true;
        } else if (ts.isVariableDeclaration(parent) && parent.name === node) {
          isNonReference = true;
        }
      }

      if (!isNonReference) {
        found.push(node.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/**
 * Checks whether any string or template literal chunk in `sf` defines metric table DDL.
 */
export function containsMetricTableDdl(sf) {
  let matched = false;
  const visit = (node) => {
    if (matched) return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (METRIC_TABLE_DDL_RE.test(node.text)) {
        matched = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return matched;
}

export function resolveRelativeTsModule(fromFile, spec, existsSync = fs.existsSync) {
  if (!spec.startsWith('.')) return null;
  const dir = path.dirname(fromFile);
  const strippedJs = spec.replace(/\.js$/, '');
  const candidates = [
    path.resolve(dir, spec),
    path.resolve(dir, `${strippedJs}.ts`),
    path.resolve(dir, `${strippedJs}.tsx`),
    path.resolve(dir, strippedJs, 'index.ts'),
    path.resolve(dir, strippedJs, 'index.tsx'),
  ];
  for (const cand of candidates) {
    if (/\.(ts|tsx)$/.test(cand) && existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

export function runArchitectureAudit() {
  const failures = [];

  // 1. Mobile native layer must never import @miband-pulse/web (static, dynamic, or relative)
  for (const file of walkTs(path.join(ROOT, 'packages/mobile/src/native'))) {
    const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
    for (const spec of collectModuleSpecifiers(sf)) {
      if (MOBILE_WEB_SPEC_RE.test(spec)) {
        failures.push(`[mobile-boundary] ${rel(file)} imports "${spec}"`);
      }
    }
  }

  // 2. Core analytics & storage must never depend on miclient
  for (const subdir of ['analytics', 'storage']) {
    for (const file of walkTs(path.join(ROOT, 'packages/core/src', subdir))) {
      const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
      for (const spec of collectModuleSpecifiers(sf)) {
        if (CORE_MICLIENT_SPEC_RE.test(spec)) {
          failures.push(`[core-layer] ${rel(file)} imports "${spec}"`);
        }
      }
    }
  }

  // 3. Core must stay runtime-agnostic (no browser-only DOM globals)
  // 4. Zero circular relative imports in packages/core/src
  const coreFiles = walkTs(path.join(ROOT, 'packages/core/src'));
  const coreGraph = new Map();
  for (const file of coreFiles) {
    const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
    const browserRefs = findBrowserGlobalReferences(sf);
    if (browserRefs.length > 0) {
      failures.push(`[core-portable] ${rel(file)} references browser global "${browserRefs[0]}"`);
    }
    const deps = [];
    for (const spec of collectModuleSpecifiers(sf)) {
      const candidate = resolveRelativeTsModule(file, spec);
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
  for (const pkg of ['packages/server/src', 'packages/mobile/src']) {
    for (const file of walkTs(path.join(ROOT, pkg))) {
      const r = rel(file);
      if (r === 'packages/server/src/storage/migrations.ts') continue;
      const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
      if (containsMetricTableDdl(sf)) {
        failures.push(`[ddl-drift] ${r} defines metric table DDL outside core/src/storage/schema.ts`);
      }
    }
  }

  return { failures, coreModuleCount: coreFiles.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { failures, coreModuleCount } = runArchitectureAudit();
  if (failures.length > 0) {
    console.error(`❌ Architecture audit failed (${failures.length} issue(s)):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    `✅ Architecture audit passed (${coreModuleCount} core modules verified: zero cycles, strict layer boundaries, single DDL source).`,
  );
}
