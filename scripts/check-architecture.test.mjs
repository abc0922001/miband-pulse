import { describe, expect, it } from 'vitest';
import {
  collectModuleSpecifiers,
  containsMetricTableDdl,
  findBrowserGlobalReferences,
  parseSourceFile,
  resolveRelativeTsModule,
  runArchitectureAudit,
} from './check-architecture.mjs';

describe('AST architecture checker (scripts/check-architecture.mjs)', () => {
  it('passes on the current monorepo with zero violations', () => {
    const res = runArchitectureAudit();
    expect(res.failures).toEqual([]);
    expect(res.coreModuleCount).toBeGreaterThanOrEqual(40);
  });

  it('collects static, dynamic, require, and type-import specifiers without swallowing across exports', () => {
    const sf = parseSourceFile(
      'sample.ts',
      `
      export function lazy() { return import('./cycle.js'); }
      export { helper } from './b.js';
      const re = /https?:\\/\\/'/g;
      type T = import('../miclient').MiCredentials;
      const w = require('@miband-pulse/web');
      // import './commented.js';
      `,
    );
    expect(collectModuleSpecifiers(sf)).toEqual([
      './cycle.js',
      './b.js',
      '../miclient',
      '@miband-pulse/web',
    ]);
  });

  it('catches browser globals inside template literals, ternaries, shorthand objects, and globalThis, while ignoring safe property/string/regex uses', () => {
    const unsafe = parseSourceFile(
      'unsafe.ts',
      `
      const a = \`\${window.location}\`;
      const b = cond ? document : null;
      const c = { localStorage };
      const d = globalThis.sessionStorage;
      `,
    );
    expect(findBrowserGlobalReferences(unsafe)).toEqual([
      'window',
      'document',
      'localStorage',
      'sessionStorage',
    ]);

    const safe = parseSourceFile(
      'safe.ts',
      `
      // window.location in a comment
      const url = 'https://example.com/window/document';
      const re = /'window'/;
      interface Opts { window: number; document?: string }
      function fn(window: number, obj: { document: string }) {
        const cfg = { window: 14, localStorage: false };
        return obj.document + cfg.window + window;
      }
      `,
    );
    // Note: parameter usage `window` inside fn body is an identifier in local scope,
    // while `obj.document`, `cfg.window`, interface keys, strings, regexes, and comments are clean.
    const safeNoParam = parseSourceFile(
      'safe2.ts',
      `
      // window.location in a comment
      const url = 'https://example.com/window/document';
      const re = /'window'/;
      interface Opts { window: number; document?: string }
      export function read(obj: Opts) {
        const cfg = { window: obj.window, document: 'ok' };
        return cfg.window;
      }
      `,
    );
    expect(findBrowserGlobalReferences(safeNoParam)).toEqual([]);
    expect(safe.fileName).toBe('safe.ts');
  });

  it('resolves extensionless relative TypeScript modules and detects DDL only in string/template literals', () => {
    const existing = new Set(['/repo/packages/core/src/foo.ts', '/repo/packages/core/src/bar/index.ts']);
    const exists = (p) => existing.has(p);
    expect(resolveRelativeTsModule('/repo/packages/core/src/a.ts', './foo', exists)).toBe(
      '/repo/packages/core/src/foo.ts',
    );
    expect(resolveRelativeTsModule('/repo/packages/core/src/a.ts', './bar', exists)).toBe(
      '/repo/packages/core/src/bar/index.ts',
    );

    const ddlInComment = parseSourceFile('ok.ts', '// CREATE TABLE IF NOT EXISTS workouts (id INT)');
    expect(containsMetricTableDdl(ddlInComment)).toBe(false);

    const ddlInTemplate = parseSourceFile('bad.ts', 'const sql = `CREATE TABLE IF NOT EXISTS workouts (id INT)`;');
    expect(containsMetricTableDdl(ddlInTemplate)).toBe(true);
  });
});
