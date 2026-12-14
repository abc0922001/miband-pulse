import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';
import { extractBearerFromHeader } from '../auth/bearer.js';
import type { AppEnv, RouteDeps } from './types.js';
import { resolveClientIpKey } from './validation.js';

export function registerBaseMiddleware(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { config, auth } = deps;

  // HTTP gzip/deflate compression for API JSON & static PWA assets
  app.use('*', compress());

  // Baseline security headers for all responses
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
  });

  // Default private no-store caching for all /api/* endpoints (prevents shared-proxy cross-user
  // leaks and disk caching of tokens/health metrics; ETag dashboard routes override to `private, no-cache`).
  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', 'no-store');
    }
    const existingVary = c.res.headers.get('Vary') ?? '';
    if (!existingVary.toLowerCase().includes('authorization')) {
      c.header('Vary', 'Authorization', { append: true });
    }
  });

  // Cap JSON request payloads to 2 MiB to prevent memory exhaustion
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 2 * 1024 * 1024,
      onError: (c) => c.json({ error: 'Request payload too large.' }, 413),
    }),
  );

  // Optional CORS headers ONLY when CORS_ORIGIN is explicitly configured (same-origin PWA needs none)
  const allowedOrigins = config.corsOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (allowedOrigins.length > 0) {
    app.use(
      '/api/*',
      cors({
        origin: (origin) => {
          if (allowedOrigins.includes('*')) return '*';
          if (origin && allowedOrigins.includes(origin)) return origin;
          return '';
        },
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization', 'If-None-Match'],
        exposeHeaders: ['ETag', 'Retry-After'],
        maxAge: 86400,
      }),
    );
  }

  // Open-mode CSRF protection: block cross-origin browser requests & non-JSON body mutations
  app.use('/api/*', async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (
      !auth.isAuthRequired() &&
      (method === 'POST' || method === 'PUT' || method === 'DELETE')
    ) {
      const reqOrigin = c.req.header('origin');
      const explicitlyAllowedOrigin =
        allowedOrigins.length > 0 &&
        (allowedOrigins.includes('*') || (Boolean(reqOrigin) && allowedOrigins.includes(reqOrigin!)));

      const fetchSite = c.req.header('sec-fetch-site')?.toLowerCase();
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none' && !explicitlyAllowedOrigin) {
        return c.json({ error: 'Cross-site mutation rejected in open mode.' }, 403);
      }

      if (reqOrigin !== undefined && !explicitlyAllowedOrigin) {
        const trimmedOrigin = reqOrigin.trim();
        if (!trimmedOrigin || trimmedOrigin.toLowerCase() === 'null') {
          return c.json({ error: 'Cross-origin mutation rejected in open mode.' }, 403);
        }
        const xfhParts = config.trustProxy
          ? (c.req.header('x-forwarded-host') ?? '')
              .split(',')
              .map((h) => h.trim())
              .filter(Boolean)
          : [];
        const expectedHost = (
          xfhParts[xfhParts.length - 1] ||
          c.req.header('host')?.trim() ||
          new URL(c.req.url).host
        ).toLowerCase();
        try {
          const originHost = new URL(trimmedOrigin).host.toLowerCase();
          if (originHost !== expectedHost) {
            return c.json({ error: 'Cross-origin mutation rejected in open mode.' }, 403);
          }
        } catch {
          return c.json({ error: 'Cross-origin mutation rejected in open mode.' }, 403);
        }
      }

      const rawContentType = c.req.header('content-type') ?? '';
      const mimeEssence = rawContentType.split(';')[0].trim().toLowerCase();
      if (mimeEssence && mimeEssence !== 'application/json') {
        return c.json({ error: 'Content-Type must be application/json.' }, 415);
      }
      if (!mimeEssence) {
        const contentLength = Number(c.req.header('content-length') ?? '0');
        const hasTransferEncoding = Boolean(c.req.header('transfer-encoding'));
        if ((Number.isFinite(contentLength) && contentLength > 0) || hasTransferEncoding) {
          return c.json({ error: 'Content-Type must be application/json.' }, 415);
        }
      }
    }
    return next();
  });
}

export function registerAuthGuardMiddleware(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { config, auth } = deps;

  // Protect all remaining /api/* endpoints with Bearer authentication
  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/api/health' || p === '/api/auth/ping' || p === '/api/auth/login') {
      return next();
    }
    const token = extractBearerFromHeader(c.req.header('Authorization'));
    const authRequired = auth.isAuthRequired();
    const clientKey = resolveClientIpKey(c, Boolean(config.trustProxy));
    if (authRequired && token) {
      const limit = auth.checkBearerRateLimit(clientKey);
      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSec));
        return c.json(
          { error: `Too many failed attempts. Retry in ${limit.retryAfterSec}s.` },
          429,
        );
      }
    }
    const resolved = auth.resolveToken(token);
    if (!resolved) {
      if (authRequired && token) {
        auth.recordFailedBearerAttempt(clientKey);
      }
      return c.json({ error: 'Unauthorized. Provide a valid Bearer token.' }, 401);
    }
    // Personal API tokens (mpk_*) are strictly scoped to read-only export endpoints (iOS Shortcuts).
    if (
      resolved.authMethod === 'personal_token' &&
      !(c.req.method.toUpperCase() === 'GET' && p.startsWith('/api/export/'))
    ) {
      return c.json(
        { error: 'Personal API tokens are restricted to read-only /api/export/* endpoints.' },
        403,
      );
    }
    c.set('userId', resolved.userId);
    c.set('userRole', resolved.role);
    c.set('authMethod', resolved.authMethod);
    return next();
  });
}
