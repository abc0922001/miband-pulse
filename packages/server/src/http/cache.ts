import type { Context } from 'hono';
import type { AppEnv } from './types.js';

interface CacheEntry {
  userId: string;
  version: number;
  etag: string;
  body: string;
}

/**
 * Strips weak prefix (`W/`), surrounding quotes, and reverse-proxy / Hono compression
 * suffixes (`-gzip`, `-br`, `-deflate`) so RFC 9110 weak ETag comparison succeeds behind proxies.
 */
function normalizeEntityTag(raw: string): string {
  let tag = raw.trim();
  if (tag.startsWith('W/') || tag.startsWith('w/')) {
    tag = tag.slice(2).trim();
  }
  if (tag.startsWith('"') && tag.endsWith('"') && tag.length >= 2) {
    tag = tag.slice(1, -1);
  }
  tag = tag.replace(/-(?:gzip|br|deflate)$/i, '');
  return tag;
}

/**
 * RFC 9110 §13.1.2 `If-None-Match` weak comparison supporting `*`, comma-separated ETag lists,
 * weak/strong forms, and proxy-appended compression suffixes.
 */
export function matchesIfNoneMatch(ifNoneMatchHeader: string | undefined, currentEtag: string): boolean {
  if (!ifNoneMatchHeader) return false;
  const trimmed = ifNoneMatchHeader.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;

  const target = normalizeEntityTag(currentEtag);
  // Split comma-separated entity-tags safely (tags never contain unquoted commas in our scheme)
  const candidates = trimmed.split(',');
  for (const raw of candidates) {
    const candidate = raw.trim();
    if (!candidate) continue;
    if (candidate === '*' || normalizeEntityTag(candidate) === target) {
      return true;
    }
  }
  return false;
}

/**
 * Bounded LRU response cache keyed by `cacheKey` with automatic per-user stale-version
 * eviction so rapid syncs for one user never evict other family members' cached payloads.
 */
export class ResponseCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(private readonly maxEntries = 64) {}

  get size(): number {
    return this.entries.size;
  }

  purgeUser(targetUserId: string): void {
    for (const [key, entry] of this.entries.entries()) {
      if (entry.userId === targetUserId) {
        this.entries.delete(key);
      }
    }
  }

  private evictStaleVersionsForUser(userId: string, currentVersion: number): void {
    for (const [key, entry] of this.entries.entries()) {
      if (entry.userId === userId && entry.version < currentVersion) {
        this.entries.delete(key);
      }
    }
  }

  getOrCompute(
    cacheKey: string,
    etag: string,
    userId: string,
    version: number,
    compute: () => unknown,
  ): { etag: string; body: string } {
    const hit = this.entries.get(cacheKey);
    if (hit) {
      // Refresh LRU position
      this.entries.delete(cacheKey);
      this.entries.set(cacheKey, hit);
      return hit;
    }
    this.evictStaleVersionsForUser(userId, version);
    const entry: CacheEntry = {
      userId,
      version,
      etag,
      body: JSON.stringify(compute()),
    };
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    this.entries.set(cacheKey, entry);
    return entry;
  }

  sendCachedJson(
    c: Context<AppEnv>,
    cacheKey: string,
    etag: string,
    userId: string,
    version: number,
    compute: () => unknown,
  ) {
    const ifNoneMatch = c.req.header('if-none-match');
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      c.header('ETag', etag);
      c.header('Cache-Control', 'private, no-cache');
      c.header('Vary', 'Authorization', { append: true });
      return c.body(null, 304);
    }
    const entry = this.getOrCompute(cacheKey, etag, userId, version, compute);
    c.header('ETag', entry.etag);
    c.header('Cache-Control', 'private, no-cache');
    c.header('Vary', 'Authorization', { append: true });
    c.header('Content-Type', 'application/json; charset=UTF-8');
    return c.body(entry.body, 200);
  }
}
