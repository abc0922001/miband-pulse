import type { Hono } from 'hono';
import { formatDateInTz } from '@miband-pulse/core';
import { extractBearerFromHeader } from '../auth/bearer.js';
import type { AppEnv, RouteDeps } from '../http/types.js';
import {
  asOptionalString,
  isValidIsoCalendarDate,
  readJsonObject,
  resolveClientIpKey,
  toPublicUser,
} from '../http/validation.js';
import { DEFAULT_USER_ID } from '../storage/db.js';

export function registerPublicAuthRoutes(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { config, db, auth, serviceVersion } = deps;

  app.get('/api/health', (c) => {
    const userCount = db.countUsers();
    return c.json({
      ok: true,
      service: 'miband-pulse',
      version: serviceVersion,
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
        c.header('Retry-After', String(limit.retryAfterSec));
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
    const targetUserKey = username?.trim().toLowerCase() || DEFAULT_USER_ID;
    const userBucketKey = `${clientKey}:u:${targetUserKey}`;
    const ipLimit = auth.checkRateLimit(clientKey);
    if (!ipLimit.allowed) {
      c.header('Retry-After', String(ipLimit.retryAfterSec));
      return c.json(
        { error: `Too many failed attempts. Retry in ${ipLimit.retryAfterSec}s.` },
        429,
      );
    }
    const userLimit = auth.checkRateLimit(userBucketKey);
    if (!userLimit.allowed) {
      c.header('Retry-After', String(userLimit.retryAfterSec));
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
        auth.clearBearerAttempts(clientKey);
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
        auth.clearBearerAttempts(clientKey);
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
}

export function registerProtectedAuthAndTelemetryRoutes(
  app: Hono<AppEnv>,
  deps: RouteDeps,
): void {
  const { config, db, auth } = deps;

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
}
