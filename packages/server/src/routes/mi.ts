import type { Hono } from 'hono';
import {
  ALL_MI_REGIONS,
  cancelAuthChallenge,
  cancelAuthChallengesForOwner,
  discoverRegion,
  EMPTY_SYNC_STATUS,
  getAuthChallengeOwner,
  loginWithPassword,
  type MiCredentials,
  miHealthHost,
  resolveWearableModelName,
  sendEmailOtp,
  verifyEmailOtp,
} from '@miband-pulse/core';
import type { AppEnv, RouteDeps } from '../http/types.js';
import { asOptionalString, readJsonObject, resolveClientIpKey } from '../http/validation.js';

export function registerMiRoutes(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { config, db, auth, scheduler, challengeStore } = deps;

  /**
   * Shared completion handler after password or OTP login succeeds:
   * discovers the active regional shard, clears previous health metrics ONLY when switching
   * to a different Xiaomi account (`userId` changed — tracked across logout via `last_mi_user_id`),
   * persists credentials, and triggers the two-phase initial sync.
   */
  const completeMiLogin = async (userId: string, credentials: MiCredentials) => {
    const region = await discoverRegion(credentials);
    const saved: MiCredentials = { ...credentials, region };
    const prevMiUserId = db.getLastMiUserId(userId);
    const switchedMiAccount = Boolean(
      prevMiUserId && saved.userId && prevMiUserId !== saved.userId,
    );

    scheduler.invalidateUserSync(userId);
    if (switchedMiAccount) {
      db.clearHealthMetrics(userId);
      db.saveSyncStatus({ ...EMPTY_SYNC_STATUS }, userId);
    }
    db.saveMiCredentials(saved, userId);
    if (switchedMiAccount) {
      // Clear Account A's stable deviceId AFTER saveMiCredentials so it is not immediately
      // re-persisted into user_kv for Account B's future logins.
      db.clearStableDeviceId(userId);
    }
    scheduler.resetAuthStatus(userId);
    void scheduler.syncInitial(userId).catch((err) => {
      console.error(
        '[MiBand Pulse] Initial sync failed unexpectedly:',
        err instanceof Error ? err.message : String(err),
      );
    });
    return saved;
  };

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
    challengeStore.prune();
    const userId = c.get('userId');
    const miLimitKey = `mi:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
    const miLimit = auth.checkRateLimit(miLimitKey);
    if (!miLimit.allowed) {
      c.header('Retry-After', String(miLimit.retryAfterSec));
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
      const owner = getAuthChallengeOwner(challengeId, challengeStore);
      if (!owner) {
        return c.json({ error: 'Captcha session expired. Please try signing in again.' }, 400);
      }
      if (owner !== userId) {
        return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
      }
    }

    try {
      const outcome = await loginWithPassword(
        email,
        password,
        db.getStableDeviceId(userId) ?? undefined,
        challengeId ? { challengeId, code: captchaCode } : undefined,
        undefined,
        { ownerId: userId, store: challengeStore },
      );

      if (outcome.status === 'challenge') {
        return c.json({ ok: false, challenge: outcome.challenge }, 202);
      }

      auth.clearAttempts(miLimitKey);
      const saved = await completeMiLogin(userId, outcome.credentials);
      return c.json({
        ok: true,
        userId: saved.userId,
        region: saved.region,
        healthHost: miHealthHost(saved.region),
      });
    } catch (err) {
      auth.recordFailedAttempt(miLimitKey);
      if (challengeId) {
        cancelAuthChallenge(challengeId, challengeStore);
      }
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/login/otp', async (c) => {
    challengeStore.prune();
    const userId = c.get('userId');
    const otpLimitKey = `mi-otp:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
    const otpLimit = auth.checkRateLimit(otpLimitKey);
    if (!otpLimit.allowed) {
      c.header('Retry-After', String(otpLimit.retryAfterSec));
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
    const owner = getAuthChallengeOwner(challengeId, challengeStore);
    if (!owner) {
      return c.json({ error: 'Verification session expired. Please sign in again.' }, 400);
    }
    if (owner !== userId) {
      return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
    }
    try {
      const creds = await verifyEmailOtp(challengeId, code, undefined, {
        ownerId: userId,
        store: challengeStore,
      });
      auth.clearAttempts(otpLimitKey);
      const saved = await completeMiLogin(userId, creds);
      return c.json({
        ok: true,
        userId: saved.userId,
        region: saved.region,
        healthHost: miHealthHost(saved.region),
      });
    } catch (err) {
      auth.recordFailedAttempt(otpLimitKey);
      const msg = (err as Error).message || 'OTP verification failed';
      return c.json({ error: msg }, 400);
    }
  });

  app.post('/api/mi/login/otp/resend', async (c) => {
    challengeStore.prune();
    const userId = c.get('userId');
    const resendLimitKey = `mi-otp-resend:${userId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
    const resendLimit = auth.checkRateLimit(resendLimitKey);
    if (!resendLimit.allowed) {
      c.header('Retry-After', String(resendLimit.retryAfterSec));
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
    const owner = getAuthChallengeOwner(challengeId, challengeStore);
    if (!owner) {
      return c.json({ error: 'Verification session expired. Please sign in again.' }, 400);
    }
    if (owner !== userId) {
      return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
    }
    const rawChannel = (asOptionalString(raw.channel) ?? '').trim().toLowerCase();
    const channel = rawChannel === 'phone' || rawChannel === 'email' ? rawChannel : undefined;
    const captchaCode = (asOptionalString(raw.captchaCode) ?? '').trim() || undefined;
    auth.recordFailedAttempt(resendLimitKey);
    try {
      const result = await sendEmailOtp(challengeId, undefined, {
        channel,
        captchaCode,
        ownerId: userId,
        store: challengeStore,
      });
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
    cancelAuthChallengesForOwner(userId, challengeStore);
    db.clearMiCredentials(userId);
    const prevStatus = db.getSyncStatus(userId);
    if (prevStatus.lastSyncStatus === 'syncing') {
      db.saveSyncStatus({ ...prevStatus, lastSyncStatus: 'idle' }, userId);
    }
    return c.json({ ok: true });
  });

  // --- Manual Sync ---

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
}
