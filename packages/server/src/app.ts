import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono, Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import { AppConfig } from './config.js';
import { AuthMethod, BearerAuthManager, extractBearerFromHeader } from './auth/bearer.js';
import { hashPasswordAsync, MAX_PASSWORD_LENGTH } from './auth/password.js';
import {
  ALL_MI_REGIONS,
  buildDailyOverview,
  buildTrends,
  discoverRegion,
  EMPTY_SYNC_STATUS,
  formatDateInTz,
  loginWithPassword,
  miHealthHost,
  resolveWearableModelName,
  sendEmailOtp,
  verifyEmailOtp,
} from '@miband-pulse/core';
import {
  DEFAULT_USER_ID,
  PulseDatabase,
  StoredUserRow,
  UserRecord,
  UserRole,
} from './storage/db.js';
import { SyncScheduler } from './sync/scheduler.js';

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
const CHALLENGE_TTL_MS = 15 * 60 * 1000;
const MAX_CHALLENGES = 256;
const MAX_CHALLENGES_PER_USER = 5;

export interface CreateAppContext {
  config: AppConfig;
  db: PulseDatabase;
  auth: BearerAuthManager;
  scheduler: SyncScheduler;
  staticWebDir?: string;
}

type AppEnv = {
  Variables: {
    userId: string;
    userRole: UserRole;
    authMethod: AuthMethod;
  };
};

function toPublicUser(user: StoredUserRow): UserRecord {
  const { passwordHash: _omit, ...pub } = user;
  return pub;
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

async function readJsonObject(
  c: Context<AppEnv>,
  options: { allowEmpty?: boolean } = {},
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false }> {
  const text = await c.req.text();
  if (!text.trim()) {
    return options.allowEmpty ? { ok: true, data: {} } : { ok: false };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

function isValidIsoCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function resolveClientIpKey(c: Context<AppEnv>, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      // Pick the rightmost hop appended by the trusted proxy rather than client-spoofable leftmost IP.
      const parts = xff
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
    const realIp = c.req.header('x-real-ip')?.trim();
    if (realIp) return realIp;
  }
  try {
    const info = getConnInfo(c);
    if (info.remote.address) return info.remote.address;
  } catch {
    // Non-socket test environments (e.g. app.request in Vitest)
  }
  return 'local';
}

export function createApp(ctx: CreateAppContext): Hono<AppEnv> {
  const { config, db, auth, scheduler, staticWebDir } = ctx;
  const app = new Hono<AppEnv>();
  const bootNonce = crypto.randomBytes(4).toString('hex');
  const challengeOwners = new Map<string, { userId: string; createdAt: number }>();

  app.onError((err, c) => {
    console.error('[MiBand Pulse] Unhandled route error:', err instanceof Error ? err.message : String(err));
    return c.json({ error: 'Internal server error.' }, 500);
  });

  // Bounded LRU cache for computed dashboard & trends payloads keyed by user dataVersion.
  const MAX_RESPONSE_CACHE = 64;
  const responseCache = new Map<string, { etag: string; body: string }>();
  const purgeUserCache = (targetUserId: string) => {
    const marker = `:${targetUserId}:`;
    for (const key of responseCache.keys()) {
      if (key.includes(marker)) responseCache.delete(key);
    }
  };
  const getOrComputeCached = (
    cacheKey: string,
    etag: string,
    compute: () => unknown,
  ): { etag: string; body: string } => {
    const hit = responseCache.get(cacheKey);
    if (hit) {
      // Refresh LRU position
      responseCache.delete(cacheKey);
      responseCache.set(cacheKey, hit);
      return hit;
    }
    const entry = { etag, body: JSON.stringify(compute()) };
    if (responseCache.size >= MAX_RESPONSE_CACHE) {
      const oldestKey = responseCache.keys().next().value;
      if (oldestKey !== undefined) responseCache.delete(oldestKey);
    }
    responseCache.set(cacheKey, entry);
    return entry;
  };
  const sendCachedJson = (
    c: Context<AppEnv>,
    cacheKey: string,
    etag: string,
    compute: () => unknown,
  ) => {
    const ifNoneMatch = c.req.header('if-none-match');
    if (ifNoneMatch && ifNoneMatch.trim() === etag) {
      c.header('ETag', etag);
      c.header('Cache-Control', 'private, no-cache');
      c.header('Vary', 'Authorization', { append: true });
      return c.body(null, 304);
    }
    const entry = getOrComputeCached(cacheKey, etag, compute);
    c.header('ETag', entry.etag);
    c.header('Cache-Control', 'private, no-cache');
    c.header('Vary', 'Authorization', { append: true });
    c.header('Content-Type', 'application/json; charset=UTF-8');
    return c.body(entry.body, 200);
  };

  const pruneChallenges = () => {
    const cutoff = Date.now() - CHALLENGE_TTL_MS;
    for (const [id, entry] of challengeOwners.entries()) {
      if (entry.createdAt < cutoff) challengeOwners.delete(id);
    }
  };

  const recordChallengeOwner = (challengeId: string, userId: string) => {
    pruneChallenges();
    const userIds: string[] = [];
    for (const [id, entry] of challengeOwners.entries()) {
      if (entry.userId === userId) userIds.push(id);
    }
    while (userIds.length >= MAX_CHALLENGES_PER_USER) {
      const oldest = userIds.shift();
      if (oldest) challengeOwners.delete(oldest);
    }
    while (challengeOwners.size >= MAX_CHALLENGES) {
      const oldestKey = challengeOwners.keys().next().value;
      if (!oldestKey) break;
      challengeOwners.delete(oldestKey);
    }
    challengeOwners.set(challengeId, { userId, createdAt: Date.now() });
  };

  // HTTP gzip/deflate compression for API JSON & static PWA assets
  app.use('*', compress());

  // Baseline security headers for all responses
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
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
        allowHeaders: ['Content-Type', 'Authorization'],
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

  // Public health check & server auth probe
  app.get('/api/health', (c) => {
    const userCount = db.countUsers();
    return c.json({
      ok: true,
      service: 'miband-pulse',
      version: SERVICE_VERSION,
      authRequired: auth.isAuthRequired(),
      hasPasswordAuth: auth.hasPasswordAuth(),
      multiUser: userCount > 1,
      userCount,
      timeZone: config.timeZone,
    });
  });

  app.get('/api/auth/ping', (c) => {
    const token = extractBearerFromHeader(c.req.header('Authorization'));
    const authRequired = auth.isAuthRequired();
    const clientKey = resolveClientIpKey(c, Boolean(config.trustProxy));
    if (authRequired && token) {
      const limit = auth.checkBearerRateLimit(clientKey);
      if (!limit.allowed) {
        return c.json(
          { error: `Too many failed attempts. Retry in ${limit.retryAfterSec}s.` },
          429,
        );
      }
    }
    const rawResolved = auth.resolveToken(token);
    // Export-only personal tokens (mpk_*) cannot unlock the dashboard UI.
    const resolved =
      rawResolved && rawResolved.authMethod !== 'personal_token' ? rawResolved : null;
    if (authRequired && token && !resolved) {
      auth.recordFailedBearerAttempt(clientKey);
    }
    const activeUser = resolved ? db.getUserById(resolved.userId) : null;
    const userCount = db.countUsers();
    return c.json({
      ok: true,
      service: 'miband-pulse',
      authRequired,
      hasPasswordAuth: auth.hasPasswordAuth(),
      authenticated: resolved !== null,
      multiUser: userCount > 1,
      userCount,
      user: activeUser ? toPublicUser(activeUser) : null,
    });
  });

  app.post('/api/auth/login', async (c) => {
    const parsedBody = await readJsonObject(c, { allowEmpty: true });
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid credentials payload.' }, 400);
    }
    const raw = parsedBody.data;
    const username = asOptionalString(raw.username);
    const password = asOptionalString(raw.password);
    const tokenInput = asOptionalString(raw.token);

    if (
      (raw.username !== undefined && username === undefined) ||
      (raw.password !== undefined && password === undefined) ||
      (raw.token !== undefined && tokenInput === undefined)
    ) {
      return c.json({ error: 'Invalid credentials payload.' }, 400);
    }

    if (!auth.isAuthRequired()) {
      const requested = username?.trim()
        ? db.getUserByUsername(username.trim())
        : db.getUserById(DEFAULT_USER_ID);
      if (!requested) {
        return c.json({ error: 'User not found.' }, 404);
      }
      const issued = auth.issueSessionToken(requested);
      return c.json({
        ok: true,
        authRequired: false,
        token: issued.token,
        expiresAt: issued.expiresAt,
        user: toPublicUser(requested),
      });
    }

    const clientKey = resolveClientIpKey(c, Boolean(config.trustProxy));
    const targetUserKey = (username?.trim().toLowerCase() || DEFAULT_USER_ID);
    const userBucketKey = `${clientKey}:u:${targetUserKey}`;
    const ipLimit = auth.checkRateLimit(clientKey);
    if (!ipLimit.allowed) {
      return c.json(
        { error: `Too many failed attempts. Retry in ${ipLimit.retryAfterSec}s.` },
        429,
      );
    }
    const userLimit = auth.checkRateLimit(userBucketKey);
    if (!userLimit.allowed) {
      return c.json(
        { error: `Too many failed attempts. Retry in ${userLimit.retryAfterSec}s.` },
        429,
      );
    }

    // Support direct static access token verification (reject export-only personal mpk_* tokens here)
    if (tokenInput) {
      const resolved = auth.resolveToken(tokenInput);
      if (resolved && resolved.authMethod !== 'personal_token') {
        auth.clearAttempts(userBucketKey);
        const userRow = db.getUserById(resolved.userId);
        return c.json({
          ok: true,
          token: tokenInput.trim(),
          expiresAt: null,
          user: userRow ? toPublicUser(userRow) : null,
        });
      }
    }

    if (password) {
      const authenticated = await auth.authenticateUserAsync(username, password);
      if (authenticated) {
        auth.clearAttempts(userBucketKey);
        const issued = auth.issueSessionToken(authenticated);
        return c.json({
          ok: true,
          token: issued.token,
          expiresAt: issued.expiresAt,
          user: toPublicUser(authenticated),
        });
      }
    }

    auth.recordFailedAttempt(clientKey);
    auth.recordFailedAttempt(userBucketKey);
    return c.json({ error: 'Invalid username, password, or access token.' }, 401);
  });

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

  // --- Open-Mode User Switching ---

  app.post('/api/auth/switch', async (c) => {
    if (auth.isAuthRequired()) {
      return c.json(
        { error: 'Direct switching is disabled when authentication is enabled. Sign out first.' },
        403,
      );
    }
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid switch payload.' }, 400);
    }
    const raw = parsedBody.data;
    const targetId = asOptionalString(raw.userId)?.trim() ?? '';
    if (!targetId) {
      return c.json({ error: 'userId is required.' }, 400);
    }
    const target = db.getUserById(targetId);
    if (!target) {
      return c.json({ error: 'User not found.' }, 404);
    }
    const issued = auth.issueSessionToken(target);
    return c.json({
      ok: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
      user: toPublicUser(target),
    });
  });

  // --- Anonymous usage analytics: instance-wide heartbeat claims ---

  app.post('/api/telemetry/claim', (c) => {
    const day = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const month = day.slice(0, 7);
    const instance = db.getInstanceInfo();
    const claims = db.getPendingTelemetryPeriods({ day, month });
    const lastVersion = db.getLastTelemetryVersion();
    return c.json({
      ok: true,
      instanceId: instance.id,
      instanceCreatedAt: instance.createdAt,
      periodDay: day,
      periodMonth: month,
      lastVersion,
      claims,
    });
  });

  app.post('/api/telemetry/ack', async (c) => {
    const fallbackDay = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const parsedBody = await readJsonObject(c, { allowEmpty: true });
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid telemetry payload.' }, 400);
    }
    const body = parsedBody.data as {
      install?: boolean;
      daily?: boolean;
      monthly?: boolean;
      day?: unknown;
      month?: unknown;
      appVersion?: unknown;
    };
    const ackDay =
      typeof body.day === 'string' && isValidIsoCalendarDate(body.day) ? body.day : fallbackDay;
    const ackMonth =
      typeof body.month === 'string' && /^\d{4}-\d{2}$/.test(body.month)
        ? body.month
        : ackDay.slice(0, 7);
    const appVersion =
      typeof body.appVersion === 'string' && body.appVersion.trim()
        ? body.appVersion.trim().slice(0, 64)
        : undefined;
    db.ackTelemetryPeriods(
      { day: ackDay, month: ackMonth },
      {
        install: Boolean(body.install),
        daily: Boolean(body.daily),
        monthly: Boolean(body.monthly),
        ...(appVersion ? { appVersion } : {}),
      },
    );
    return c.json({ ok: true });
  });

  // --- Account Self-Service ---

  app.get('/api/account', (c) => {
    const userId = c.get('userId');
    const user = db.getUserById(userId);
    if (!user) {
      return c.json({ error: 'User not found.' }, 404);
    }
    return c.json({
      user: toPublicUser(user),
      personalApiToken: db.getOrCreatePersonalApiToken(userId),
      authRequired: auth.isAuthRequired(),
      needsCurrentPassword:
        auth.isAuthRequired() &&
        (Boolean(user.passwordHash) || (user.id === DEFAULT_USER_ID && auth.hasEnvPassword())),
    });
  });

  app.put('/api/account', async (c) => {
    const userId = c.get('userId');
    const user = db.getUserById(userId);
    if (!user) {
      return c.json({ error: 'User not found.' }, 404);
    }

    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid account payload.' }, 400);
    }
    const raw = parsedBody.data;
    const displayName = asOptionalString(raw.displayName);
    const username = asOptionalString(raw.username);
    const currentPassword = asOptionalString(raw.currentPassword);
    const newPassword = asOptionalString(raw.newPassword);

    if (
      (raw.displayName !== undefined && displayName === undefined) ||
      (raw.username !== undefined && username === undefined) ||
      (raw.currentPassword !== undefined && currentPassword === undefined) ||
      (raw.newPassword !== undefined && newPassword === undefined)
    ) {
      return c.json({ error: 'Invalid account payload.' }, 400);
    }

    let nextPasswordHash: string | undefined;
    if (newPassword !== undefined && newPassword !== '') {
      if (newPassword.length < 4 || newPassword.length > MAX_PASSWORD_LENGTH) {
        return c.json(
          { error: `Password must be between 4 and ${MAX_PASSWORD_LENGTH} characters.` },
          400,
        );
      }
      // Prevent permanent Admin lockout in Open Mode: a member cannot set the first password
      // before an Admin account has a password (or API_AUTH_PASSWORD is set).
      if (!auth.isAuthRequired() && user.role !== 'admin' && !auth.hasEnvPassword()) {
        return c.json(
          {
            error:
              'An Admin must set a password first (or configure API_AUTH_PASSWORD) before family members can set passwords.',
          },
          400,
        );
      }
      const needsCurrentCheck =
        auth.isAuthRequired() &&
        (Boolean(user.passwordHash) || (user.id === DEFAULT_USER_ID && auth.hasEnvPassword()));
      if (needsCurrentCheck) {
        const clientKey = `pw:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
        const limit = auth.checkRateLimit(clientKey);
        if (!limit.allowed) {
          return c.json(
            { error: `Too many failed attempts. Retry in ${limit.retryAfterSec}s.` },
            429,
          );
        }
        if (!(await auth.verifyCurrentPasswordForUserAsync(user, currentPassword ?? ''))) {
          auth.recordFailedAttempt(clientKey);
          return c.json({ error: 'Current password is incorrect.' }, 403);
        }
        auth.clearAttempts(clientKey);
      }
      nextPasswordHash = await hashPasswordAsync(newPassword);
    }

    try {
      db.updateUser(userId, {
        ...(displayName !== undefined ? { displayName } : {}),
        ...(username !== undefined ? { username } : {}),
        ...(nextPasswordHash !== undefined ? { passwordHash: nextPasswordHash } : {}),
      });
      const updated = db.getUserById(userId)!;
      const issued = nextPasswordHash !== undefined ? auth.issueSessionToken(updated) : null;
      return c.json({
        ok: true,
        user: toPublicUser(updated),
        ...(issued ? { token: issued.token, expiresAt: issued.expiresAt } : {}),
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/account/token/rotate', (c) => {
    const userId = c.get('userId');
    const personalApiToken = db.rotatePersonalApiToken(userId);
    return c.json({ ok: true, personalApiToken });
  });

  // --- Family Member Management (Admin CRUD, Read allowed in Open Mode) ---

  app.get('/api/users', (c) => {
    const role = c.get('userRole');
    if (role !== 'admin' && auth.isAuthRequired()) {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const users = db.listUsers().map((u) => {
      const syncStatus = db.getSyncStatus(u.id);
      return {
        ...u,
        miConnected: db.hasMiCredentials(u.id),
        lastSyncAt: syncStatus.lastSyncAt,
      };
    });
    return c.json({ users });
  });

  app.post('/api/users', async (c) => {
    if (c.get('userRole') !== 'admin') {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid user payload.' }, 400);
    }
    const raw = parsedBody.data;
    const username = asOptionalString(raw.username);
    const displayName = asOptionalString(raw.displayName);
    const rawPassword = raw.password === undefined || raw.password === null ? '' : asOptionalString(raw.password);
    if (
      (raw.username !== undefined && username === undefined) ||
      (raw.displayName !== undefined && displayName === undefined) ||
      rawPassword === undefined
    ) {
      return c.json({ error: 'Invalid user payload.' }, 400);
    }
    if (raw.role !== undefined && raw.role !== 'admin' && raw.role !== 'member') {
      return c.json({ error: 'Role must be either "admin" or "member".' }, 400);
    }

    if (auth.isAuthRequired() && rawPassword.length < 4) {
      return c.json({ error: 'Password must be at least 4 characters.' }, 400);
    }
    if (rawPassword && (rawPassword.length < 4 || rawPassword.length > MAX_PASSWORD_LENGTH)) {
      return c.json(
        { error: `Password must be between 4 and ${MAX_PASSWORD_LENGTH} characters.` },
        400,
      );
    }
    if (rawPassword && !auth.isAuthRequired()) {
      const adminRow = db.getUserById(c.get('userId'));
      if (!adminRow?.passwordHash && !auth.hasEnvPassword()) {
        return c.json(
          {
            error:
              'Set a password on your own Admin account first (or configure API_AUTH_PASSWORD) before setting passwords on family members.',
          },
          400,
        );
      }
    }

    try {
      const created = db.createUser({
        username: username ?? '',
        displayName: displayName ?? '',
        passwordHash: rawPassword ? await hashPasswordAsync(rawPassword) : null,
        role: raw.role === 'admin' ? 'admin' : 'member',
      });
      return c.json({ ok: true, user: created }, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.put('/api/users/:id', async (c) => {
    if (c.get('userRole') !== 'admin') {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const userId = c.get('userId');
    const targetId = c.req.param('id');
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid user update payload.' }, 400);
    }
    const raw = parsedBody.data;
    const username = asOptionalString(raw.username);
    const displayName = asOptionalString(raw.displayName);
    const password = asOptionalString(raw.password);
    const currentPassword = asOptionalString(raw.currentPassword);

    if (
      (raw.username !== undefined && username === undefined) ||
      (raw.displayName !== undefined && displayName === undefined) ||
      (raw.password !== undefined && password === undefined) ||
      (raw.currentPassword !== undefined && currentPassword === undefined)
    ) {
      return c.json({ error: 'Invalid user update payload.' }, 400);
    }
    if (raw.role !== undefined && raw.role !== 'admin' && raw.role !== 'member') {
      return c.json({ error: 'Role must be either "admin" or "member".' }, 400);
    }

    let passwordHash: string | undefined;
    if (password !== undefined && password !== '') {
      if (password.length < 4 || password.length > MAX_PASSWORD_LENGTH) {
        return c.json(
          { error: `Password must be between 4 and ${MAX_PASSWORD_LENGTH} characters.` },
          400,
        );
      }
      if (targetId === userId) {
        const selfUser = db.getUserById(userId);
        const needsCurrentCheck =
          selfUser != null &&
          auth.isAuthRequired() &&
          (Boolean(selfUser.passwordHash) ||
            (selfUser.id === DEFAULT_USER_ID && auth.hasEnvPassword()));
        if (needsCurrentCheck) {
          const clientKey = `pw:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
          const limit = auth.checkRateLimit(clientKey);
          if (!limit.allowed) {
            return c.json(
              { error: `Too many failed attempts. Retry in ${limit.retryAfterSec}s.` },
              429,
            );
          }
          if (!(await auth.verifyCurrentPasswordForUserAsync(selfUser, currentPassword ?? ''))) {
            auth.recordFailedAttempt(clientKey);
            return c.json({ error: 'Current password is required to change your own password.' }, 403);
          }
          auth.clearAttempts(clientKey);
        }
      } else if (!auth.isAuthRequired()) {
        const adminRow = db.getUserById(userId);
        if (!adminRow?.passwordHash && !auth.hasEnvPassword()) {
          return c.json(
            {
              error:
                'Set a password on your own Admin account first (or configure API_AUTH_PASSWORD) before setting passwords on family members.',
            },
            400,
          );
        }
      }
      passwordHash = await hashPasswordAsync(password);
    }

    if (raw.role === 'member' && auth.isAuthRequired()) {
      const targetRow = db.getUserById(targetId);
      if (targetRow && targetRow.role === 'admin') {
        const hasOtherLoginCapableAdmin = db
          .listUsers()
          .some(
            (u) =>
              u.id !== targetId &&
              u.role === 'admin' &&
              (u.hasPassword ||
                (u.id === DEFAULT_USER_ID && (auth.hasEnvPassword() || auth.hasStaticAccessToken()))),
          );
        if (!hasOtherLoginCapableAdmin) {
          return c.json(
            { error: 'Cannot demote the only admin account with login credentials.' },
            400,
          );
        }
      }
    }

    try {
      const updated = db.updateUser(targetId, {
        ...(username !== undefined ? { username } : {}),
        ...(displayName !== undefined ? { displayName } : {}),
        ...(raw.role !== undefined ? { role: raw.role as UserRole } : {}),
        ...(passwordHash !== undefined ? { passwordHash } : {}),
      });
      const updatedRow = targetId === userId && passwordHash !== undefined ? db.getUserById(targetId) : null;
      const issued = updatedRow ? auth.issueSessionToken(updatedRow) : null;
      return c.json({
        ok: true,
        user: updated,
        ...(issued ? { token: issued.token, expiresAt: issued.expiresAt } : {}),
      });
    } catch (err) {
      const message = (err as Error).message;
      return c.json({ error: message }, message === 'User not found.' ? 404 : 400);
    }
  });

  app.delete('/api/users/:id', (c) => {
    if (c.get('userRole') !== 'admin') {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const userId = c.get('userId');
    const targetId = c.req.param('id');
    if (targetId === userId) {
      return c.json({ error: 'Cannot delete the currently signed-in account.' }, 400);
    }
    try {
      const deleted = db.deleteUser(targetId);
      if (!deleted) {
        return c.json({ error: 'User not found.' }, 404);
      }
      scheduler.invalidateUserSync(targetId);
      purgeUserCache(targetId);
      for (const [cid, entry] of challengeOwners.entries()) {
        if (entry.userId === targetId) challengeOwners.delete(cid);
      }
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  // --- Mi Account Management (scoped per user) ---

  app.get('/api/mi/status', (c) => {
    const userId = c.get('userId');
    const creds = db.loadMiCredentials(userId);
    const syncStatus = db.getSyncStatus(userId);
    return c.json({
      connected: creds !== null,
      userId: creds?.userId ?? null,
      region: creds?.region ?? null,
      healthHost: creds ? miHealthHost(creds.region) : null,
      deviceModelName: resolveWearableModelName(syncStatus.deviceModel),
      syncing: scheduler.isSyncing(userId),
      syncStatus,
    });
  });

  app.put('/api/mi/region', async (c) => {
    const userId = c.get('userId');
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid region payload.' }, 400);
    }
    const raw = parsedBody.data;
    const creds = db.loadMiCredentials(userId);
    if (!creds) {
      return c.json({ error: 'Mi Fitness account is not connected.' }, 400);
    }
    const region = (asOptionalString(raw.region) ?? '').trim().toLowerCase();
    if (!(ALL_MI_REGIONS as readonly string[]).includes(region)) {
      return c.json(
        { error: `Invalid region. Expected one of: ${ALL_MI_REGIONS.join(', ')}` },
        400,
      );
    }
    scheduler.invalidateUserSync(userId);
    const updated = { ...creds, region };
    db.saveMiCredentials(updated, userId);
    // Reset incremental cursor so next sync fetches the full requested window from the new shard.
    const prevStatus = db.getSyncStatus(userId);
    db.saveSyncStatus(
      {
        ...EMPTY_SYNC_STATUS,
        deviceModel: prevStatus.deviceModel ?? null,
      },
      userId,
    );
    return c.json({
      ok: true,
      region: updated.region,
      healthHost: miHealthHost(updated.region),
    });
  });

  app.post('/api/mi/login/password', async (c) => {
    pruneChallenges();
    const userId = c.get('userId');
    const miLimitKey = `mi:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
    const miLimit = auth.checkRateLimit(miLimitKey);
    if (!miLimit.allowed) {
      return c.json(
        { error: `Too many failed attempts. Retry in ${miLimit.retryAfterSec}s.` },
        429,
      );
    }
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid login payload.' }, 400);
    }
    const raw = parsedBody.data;
    const email = asOptionalString(raw.email) ?? '';
    const password = asOptionalString(raw.password) ?? '';
    const challengeId = (asOptionalString(raw.challengeId) ?? '').trim();
    const captchaCode = (asOptionalString(raw.captchaCode) ?? '').trim();

    if (!challengeId && (!email.trim() || !password)) {
      return c.json({ error: 'Email/phone and password are required.' }, 400);
    }

    if (challengeId) {
      if (!captchaCode) {
        return c.json({ error: 'Captcha code is required.' }, 400);
      }
      const entry = challengeOwners.get(challengeId);
      if (!entry) {
        return c.json({ error: 'Captcha session expired. Please try signing in again.' }, 400);
      }
      if (entry.userId !== userId) {
        return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
      }
    }

    try {
      const outcome = await loginWithPassword(
        email,
        password,
        db.getStableDeviceId(userId) ?? undefined,
        challengeId ? { challengeId, code: captchaCode } : undefined,
      );

      if (challengeId) {
        challengeOwners.delete(challengeId);
      }

      if (outcome.status === 'challenge') {
        recordChallengeOwner(outcome.challenge.challengeId, userId);
        return c.json({ ok: false, challenge: outcome.challenge }, 202);
      }

      const region = await discoverRegion(outcome.credentials);
      const saved = { ...outcome.credentials, region };
      auth.clearAttempts(miLimitKey);
      scheduler.invalidateUserSync(userId);
      db.saveMiCredentials(saved, userId);
      void scheduler.syncInitial(userId);
      return c.json({
        ok: true,
        userId: saved.userId,
        region: saved.region,
        healthHost: miHealthHost(saved.region),
      });
    } catch (err) {
      auth.recordFailedAttempt(miLimitKey);
      if (challengeId) {
        challengeOwners.delete(challengeId);
      }
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/login/otp', async (c) => {
    pruneChallenges();
    const userId = c.get('userId');
    const otpLimitKey = `mi-otp:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
    const otpLimit = auth.checkRateLimit(otpLimitKey);
    if (!otpLimit.allowed) {
      return c.json(
        { error: `Too many verification attempts. Retry in ${otpLimit.retryAfterSec}s.` },
        429,
      );
    }
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid OTP payload.' }, 400);
    }
    const raw = parsedBody.data;
    const challengeId = (asOptionalString(raw.challengeId) ?? '').trim();
    const code = (asOptionalString(raw.code) ?? '').trim();
    if (!challengeId || !code) {
      return c.json({ error: 'challengeId and code are required.' }, 400);
    }
    const entry = challengeOwners.get(challengeId);
    if (!entry) {
      return c.json({ error: 'Verification session expired. Please sign in again.' }, 400);
    }
    if (entry.userId !== userId) {
      return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
    }
    try {
      const creds = await verifyEmailOtp(challengeId, code);
      auth.clearAttempts(otpLimitKey);
      challengeOwners.delete(challengeId);
      const region = await discoverRegion(creds);
      const saved = { ...creds, region };
      scheduler.invalidateUserSync(userId);
      db.saveMiCredentials(saved, userId);
      void scheduler.syncInitial(userId);
      return c.json({
        ok: true,
        userId: saved.userId,
        region: saved.region,
        healthHost: miHealthHost(saved.region),
      });
    } catch (err) {
      auth.recordFailedAttempt(otpLimitKey);
      const msg = (err as Error).message || 'OTP verification failed';
      if (/expired|not found|sign in again/i.test(msg)) {
        challengeOwners.delete(challengeId);
      }
      return c.json({ error: msg }, 400);
    }
  });

  app.post('/api/mi/login/otp/resend', async (c) => {
    pruneChallenges();
    const userId = c.get('userId');
    const resendLimitKey = `mi-otp-resend:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
    const resendLimit = auth.checkRateLimit(resendLimitKey);
    if (!resendLimit.allowed) {
      return c.json(
        { error: `Too many OTP resend requests. Retry in ${resendLimit.retryAfterSec}s.` },
        429,
      );
    }
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid resend payload.' }, 400);
    }
    const raw = parsedBody.data;
    const challengeId = (asOptionalString(raw.challengeId) ?? '').trim();
    if (!challengeId) {
      return c.json({ error: 'challengeId is required.' }, 400);
    }
    const entry = challengeOwners.get(challengeId);
    if (!entry) {
      return c.json({ error: 'Verification session expired. Please sign in again.' }, 400);
    }
    if (entry.userId !== userId) {
      return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
    }
    const rawChannel = (asOptionalString(raw.channel) ?? '').trim().toLowerCase();
    const channel = rawChannel === 'phone' || rawChannel === 'email' ? rawChannel : undefined;
    const captchaCode = (asOptionalString(raw.captchaCode) ?? '').trim() || undefined;
    auth.recordFailedAttempt(resendLimitKey);
    try {
      const result = await sendEmailOtp(challengeId, undefined, { channel, captchaCode });
      return c.json({
        ok: true,
        sent: result.sent,
        channel: result.channel,
        availableChannels: result.availableChannels,
        maskedTarget: result.maskedTarget,
        captchaImageBase64: result.captchaImageBase64,
        otpSendNeedsCaptcha: result.otpSendNeedsCaptcha,
        message: result.message,
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/logout', (c) => {
    const userId = c.get('userId');
    scheduler.invalidateUserSync(userId);
    db.clearMiCredentials(userId);
    const prevStatus = db.getSyncStatus(userId);
    if (prevStatus.lastSyncStatus === 'syncing') {
      db.saveSyncStatus({ ...prevStatus, lastSyncStatus: 'idle' }, userId);
    }
    return c.json({ ok: true });
  });

  // --- Sync (scoped per user) ---

  app.post('/api/sync/now', async (c) => {
    const userId = c.get('userId');
    const parsedBody = await readJsonObject(c, { allowEmpty: true });
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid sync payload.' }, 400);
    }
    const body = parsedBody.data as { days?: number; incremental?: boolean };
    const days = typeof body.days === 'number' ? body.days : 7;
    const incremental = typeof body.incremental === 'boolean' ? body.incremental : days <= 7;
    try {
      const result = await scheduler.syncNow(days, userId, { incremental });
      return c.json({ ok: true, result, syncStatus: db.getSyncStatus(userId) });
    } catch (err) {
      return c.json(
        { error: (err as Error).message, syncStatus: db.getSyncStatus(userId) },
        400,
      );
    }
  });

  // --- Dashboard & Analytics (scoped per user) ---

  app.get('/api/dashboard/today', (c) => {
    const userId = c.get('userId');
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = Math.floor(nowSec / 3600);
    const ver = db.getDataVersion(userId);
    const syncing = scheduler.isSyncing(userId);
    const cacheKey = `today:${userId}:${today}:${hourBucket}:v${ver}:s${syncing ? 1 : 0}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return sendCachedJson(c, cacheKey, etag, () => {
      const overview = buildDailyOverview(db, today, config.timeZone, userId);
      return {
        ...overview,
        miConnected: db.hasMiCredentials(userId),
        syncStatus: db.getSyncStatus(userId),
        syncing,
      };
    });
  });

  app.get('/api/dashboard/day/:date', (c) => {
    const userId = c.get('userId');
    const date = c.req.param('date');
    if (!isValidIsoCalendarDate(date)) {
      return c.json({ error: 'Invalid date format. Expected valid YYYY-MM-DD.' }, 400);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = date === today ? Math.floor(nowSec / 3600) : 0;
    const ver = db.getDataVersion(userId);
    const syncing = scheduler.isSyncing(userId);
    const cacheKey = `day:${userId}:${date}:${today}:${hourBucket}:v${ver}:s${syncing ? 1 : 0}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return sendCachedJson(c, cacheKey, etag, () => {
      const overview = buildDailyOverview(db, date, config.timeZone, userId);
      return {
        ...overview,
        miConnected: db.hasMiCredentials(userId),
        syncStatus: db.getSyncStatus(userId),
        syncing,
      };
    });
  });

  app.get('/api/dashboard/trends', (c) => {
    const userId = c.get('userId');
    const rawDays = Number(c.req.query('days') ?? 30);
    const days = Math.min(90, Math.max(7, Number.isFinite(rawDays) && rawDays > 0 ? Math.round(rawDays) : 30));
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = Math.floor(nowSec / 3600);
    const ver = db.getDataVersion(userId);
    const cacheKey = `trends:${userId}:${days}:${today}:${hourBucket}:v${ver}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return sendCachedJson(c, cacheKey, etag, () =>
      buildTrends(db, days, today, userId, config.timeZone),
    );
  });

  // --- Optional iOS Shortcuts HRV Export Endpoint (scoped per user) ---

  app.get('/api/export/hrv', (c) => {
    const userId = c.get('userId');
    const days = Math.min(90, Math.max(1, Number(c.req.query('days') ?? 7) || 7));
    const endDate = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const startSec = Math.floor(Date.now() / 1000) - days * 86400;
    const startDate = formatDateInTz(startSec, config.timeZone);
    const sessions = db.getSleepSessionsByDateRange(startDate, endDate, userId);
    const samples = sessions
      .filter((s) => s.avgHrvMs != null)
      .map((s) => ({
        date: s.date,
        timestamp: s.hrvAnalysisTimeSec ?? s.endTime,
        isoTime: new Date((s.hrvAnalysisTimeSec ?? s.endTime) * 1000).toISOString(),
        hrvMs: s.avgHrvMs,
        minHrvMs: s.minHrvMs,
        maxHrvMs: s.maxHrvMs,
      }));
    return c.json({ unit: 'ms', count: samples.length, samples });
  });

  // --- Settings (scoped per user) ---

  app.get('/api/settings', (c) => {
    const userId = c.get('userId');
    return c.json({
      profile: db.getUserProfile(userId, config.syncIntervalMinutes),
      timeZone: config.timeZone,
      authRequired: auth.isAuthRequired(),
    });
  });

  app.put('/api/settings', async (c) => {
    const userId = c.get('userId');
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid settings payload.' }, 400);
    }
    const updated = db.saveUserProfile(parsedBody.data, userId, config.syncIntervalMinutes);
    scheduler.updateInterval(updated.syncIntervalMinutes);
    return c.json({ ok: true, profile: updated });
  });

  // Always return JSON 404 for unknown /api/* routes instead of falling through to SPA HTML
  app.all('/api/*', (c) => c.json({ error: 'API endpoint not found.' }, 404));

  // --- Optional Same-Origin Static PWA Hosting (All-in-One mode) ---
  if (staticWebDir && fs.existsSync(staticWebDir)) {
    const relRoot = path.relative(process.cwd(), staticWebDir) || '.';
    const indexPath = path.join(staticWebDir, 'index.html');
    const cachedIndexHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : null;
    app.use('/assets/*', async (c, next) => {
      await next();
      if (c.res.status === 200) {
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
