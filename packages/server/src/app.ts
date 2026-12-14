import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { InMemoryAuthChallengeStore } from '@miband-pulse/core';
import { ResponseCache } from './http/cache.js';
import { registerAuthGuardMiddleware, registerBaseMiddleware } from './http/middleware.js';
import type { AppEnv, CreateAppContext, RouteDeps } from './http/types.js';
import {
  registerProtectedAuthAndTelemetryRoutes,
  registerPublicAuthRoutes,
} from './routes/auth.js';
import { registerDashboardAndSettingsRoutes } from './routes/dashboard.js';
import { registerMiRoutes } from './routes/mi.js';
import { registerUserRoutes } from './routes/users.js';

export type { CreateAppContext };

function resolveServiceVersion(): string {
  const fromEnv = process.env.APP_VERSION?.trim();
  if (fromEnv) return fromEnv.replace(/^v/i, '');
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (pkg.version) return pkg.version;
  } catch {
    // Fallback below if package.json cannot be read
  }
  return '0.0.0';
}

const SERVICE_VERSION = resolveServiceVersion();

export function createApp(ctx: CreateAppContext): Hono<AppEnv> {
  const { config, db, auth, scheduler, staticWebDir } = ctx;
  const app = new Hono<AppEnv>();

  const deps: RouteDeps = {
    config,
    db,
    auth,
    scheduler,
    cache: new ResponseCache(64),
    challengeStore: new InMemoryAuthChallengeStore(),
    bootNonce: crypto.randomBytes(4).toString('hex'),
    serviceVersion: SERVICE_VERSION,
  };

  app.onError((err, c) => {
    console.error(
      '[MiBand Pulse] Unhandled route error:',
      err instanceof Error ? err.message : String(err),
    );
    return c.json({ error: 'Internal server error.' }, 500);
  });

  // Base middleware (compression, security headers, 2 MiB body limit, CORS, open-mode CSRF)
  registerBaseMiddleware(app, deps);

  // Public routes (health, auth ping, login)
  registerPublicAuthRoutes(app, deps);

  // Bearer authentication & personal-token scope guard for all remaining /api/* routes
  registerAuthGuardMiddleware(app, deps);

  // Protected API route modules
  registerProtectedAuthAndTelemetryRoutes(app, deps);
  registerUserRoutes(app, deps);
  registerMiRoutes(app, deps);
  registerDashboardAndSettingsRoutes(app, deps);

  // Always return JSON 404 for unknown /api/* routes instead of falling through to SPA HTML
  app.all('/api/*', (c) => c.json({ error: 'API endpoint not found.' }, 404));

  // Optional Same-Origin Static PWA Hosting (All-in-One mode)
  if (staticWebDir && fs.existsSync(staticWebDir)) {
    const relRoot = path.relative(process.cwd(), staticWebDir) || '.';
    const indexPath = path.join(staticWebDir, 'index.html');
    const cachedIndexHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : null;
    app.use('/assets/*', async (c, next) => {
      await next();
      const ct = (c.res.headers.get('content-type') || '').toLowerCase();
      if (c.res.status === 200 && !ct.includes('text/html')) {
        c.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    });
    app.use('/*', async (c, next) => {
      await next();
      const p = c.req.path;
      if (p === '/' || p === '/index.html' || p === '/sw.js' || p === '/manifest.webmanifest') {
        c.header('Cache-Control', 'no-cache');
      }
    });
    app.use('/*', serveStatic({ root: relRoot }));
    // Never fall through missing hashed JS/CSS assets to index.html (prevents SW MIME cache poisoning after upgrades).
    app.get('/assets/*', (c) => {
      c.header('Cache-Control', 'no-store');
      return c.text('Asset not found', 404);
    });
    app.get('*', (c) => {
      if (cachedIndexHtml !== null) {
        c.header('Cache-Control', 'no-cache');
        return c.html(cachedIndexHtml);
      }
      return c.text('Not Found', 404);
    });
  }

  return app;
}
