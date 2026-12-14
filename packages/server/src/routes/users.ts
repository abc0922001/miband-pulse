import type { Context, Hono } from 'hono';
import { cancelAuthChallengesForOwner } from '@miband-pulse/core';
import { hashPasswordAsync, MAX_PASSWORD_LENGTH } from '../auth/password.js';
import type { AppEnv, RouteDeps } from '../http/types.js';
import {
  asOptionalString,
  readJsonObject,
  resolveClientIpKey,
  toPublicUser,
} from '../http/validation.js';
import { DEFAULT_USER_ID, type StoredUserRow, type UserRole } from '../storage/db.js';

type PasswordValidationResult =
  | { ok: true; passwordHash: string }
  | { ok: false; status: 400 | 403 | 429; error: string };

/**
 * Shared password policy + current-password verification helper used across
 * `PUT /api/account`, `POST /api/users`, and `PUT /api/users/:id`.
 */
async function validateAndHashPasswordChange(
  c: Context<AppEnv>,
  deps: RouteDeps,
  opts: {
    actorUserId: string;
    targetUser: StoredUserRow | null;
    isSelf: boolean;
    newPassword: string;
    currentPassword?: string;
    wrongCurrentError: string;
  },
): Promise<PasswordValidationResult> {
  const { config, db, auth } = deps;
  const { actorUserId, targetUser, isSelf, newPassword, currentPassword, wrongCurrentError } = opts;

  if (newPassword.length < 4 || newPassword.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Password must be between 4 and ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }

  if (isSelf && targetUser) {
    // Prevent permanent Admin lockout in Open Mode: a member cannot set the first password
    // before an Admin account has a password (or API_AUTH_PASSWORD is set).
    if (!auth.isAuthRequired() && targetUser.role !== 'admin' && !auth.hasEnvPassword()) {
      return {
        ok: false,
        status: 400,
        error:
          'An Admin must set a password first (or configure API_AUTH_PASSWORD) before family members can set passwords.',
      };
    }
    const needsCurrentCheck =
      auth.isAuthRequired() &&
      (Boolean(targetUser.passwordHash) ||
        (targetUser.id === DEFAULT_USER_ID && auth.hasEnvPassword()));
    if (needsCurrentCheck) {
      const clientKey = `pw:${actorUserId}:${resolveClientIpKey(c, Boolean(config.trustProxy))}`;
      const limit = auth.checkRateLimit(clientKey);
      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSec));
        return {
          ok: false,
          status: 429,
          error: `Too many failed attempts. Retry in ${limit.retryAfterSec}s.`,
        };
      }
      if (!(await auth.verifyCurrentPasswordForUserAsync(targetUser, currentPassword ?? ''))) {
        auth.recordFailedAttempt(clientKey);
        return { ok: false, status: 403, error: wrongCurrentError };
      }
      auth.clearAttempts(clientKey);
    }
  } else if (!auth.isAuthRequired()) {
    const adminRow = db.getUserById(actorUserId);
    if (!adminRow?.passwordHash && !auth.hasEnvPassword()) {
      return {
        ok: false,
        status: 400,
        error:
          'Set a password on your own Admin account first (or configure API_AUTH_PASSWORD) before setting passwords on family members.',
      };
    }
  }

  return { ok: true, passwordHash: await hashPasswordAsync(newPassword) };
}

export function registerUserRoutes(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { db, auth, scheduler, cache, challengeStore } = deps;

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
      const pwRes = await validateAndHashPasswordChange(c, deps, {
        actorUserId: userId,
        targetUser: user,
        isSelf: true,
        newPassword,
        currentPassword,
        wrongCurrentError: 'Current password is incorrect.',
      });
      if (!pwRes.ok) {
        return c.json({ error: pwRes.error }, pwRes.status);
      }
      nextPasswordHash = pwRes.passwordHash;
    }

    try {
      db.updateUser(userId, {
        ...(displayName !== undefined ? { displayName } : {}),
        ...(username !== undefined ? { username } : {}),
        ...(nextPasswordHash !== undefined
          ? { passwordHash: nextPasswordHash, expectedPasswordHash: user.passwordHash }
          : {}),
      });
      const updated = db.getUserById(userId)!;
      const issued = nextPasswordHash !== undefined ? auth.issueSessionToken(updated) : null;
      return c.json({
        ok: true,
        user: toPublicUser(updated),
        ...(issued ? { token: issued.token, expiresAt: issued.expiresAt } : {}),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'PasswordConflictError') {
        return c.json({ error: err.message }, 409);
      }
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
    const users = db.listUsersWithSyncMeta().map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      createdAt: u.createdAt,
      hasPassword: u.hasPassword,
      miConnected: u.miConnected,
      lastSyncAt: u.syncStatus.lastSyncAt,
    }));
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
    const rawPassword =
      raw.password === undefined || raw.password === null ? '' : asOptionalString(raw.password);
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

    let passwordHash: string | null = null;
    if (rawPassword) {
      const pwRes = await validateAndHashPasswordChange(c, deps, {
        actorUserId: c.get('userId'),
        targetUser: null,
        isSelf: false,
        newPassword: rawPassword,
        wrongCurrentError: 'Current password is incorrect.',
      });
      if (!pwRes.ok) {
        return c.json({ error: pwRes.error }, pwRes.status);
      }
      passwordHash = pwRes.passwordHash;
    }

    try {
      const created = db.createUser({
        username: username ?? '',
        displayName: displayName ?? '',
        passwordHash,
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
    let expectedPasswordHash: string | null | undefined;
    if (password !== undefined && password !== '') {
      const isSelf = targetId === userId;
      const selfUser = isSelf ? db.getUserById(userId) : null;
      if (isSelf) {
        expectedPasswordHash = selfUser?.passwordHash ?? null;
      }
      const pwRes = await validateAndHashPasswordChange(c, deps, {
        actorUserId: userId,
        targetUser: selfUser,
        isSelf,
        newPassword: password,
        currentPassword,
        wrongCurrentError: 'Current password is required to change your own password.',
      });
      if (!pwRes.ok) {
        return c.json({ error: pwRes.error }, pwRes.status);
      }
      passwordHash = pwRes.passwordHash;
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
        ...(expectedPasswordHash !== undefined ? { expectedPasswordHash } : {}),
      });
      const updatedRow =
        targetId === userId && passwordHash !== undefined ? db.getUserById(targetId) : null;
      const issued = updatedRow ? auth.issueSessionToken(updatedRow) : null;
      return c.json({
        ok: true,
        user: updated,
        ...(issued ? { token: issued.token, expiresAt: issued.expiresAt } : {}),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'PasswordConflictError') {
        return c.json({ error: err.message }, 409);
      }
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
      cache.purgeUser(targetId);
      // Immediately purge any in-memory Xiaomi pending OTP/captcha sessions (including passwordHash)
      cancelAuthChallengesForOwner(targetId, challengeStore);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });
}
