import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import type { StoredUserRow, UserRecord } from '../storage/db.js';
import type { AppEnv } from './types.js';

export function toPublicUser(user: StoredUserRow): UserRecord {
  const { passwordHash: _omit, ...pub } = user;
  return pub;
}

export function asOptionalString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export async function readJsonObject(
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

export function isValidIsoCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function resolveClientIpKey(c: Context<AppEnv>, trustProxy: boolean): string {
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
