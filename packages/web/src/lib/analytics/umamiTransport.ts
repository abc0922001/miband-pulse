import type { AnalyticsContext } from './identity';

function readEnvString(key: string): string | undefined {
  if (typeof import.meta === 'undefined') return undefined;
  const val = (import.meta.env as Record<string, unknown> | undefined)?.[key];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

export const UMAMI_ENDPOINT =
  readEnvString('VITE_UMAMI_ENDPOINT') ?? 'https://gateway.umami.is/api/send';
export const UMAMI_FALLBACK_ENDPOINT =
  readEnvString('VITE_UMAMI_FALLBACK_ENDPOINT') ??
  'https://mp-edge.chiehmin18.workers.dev/np/api/send';
export const UMAMI_WEBSITE_ID =
  readEnvString('VITE_UMAMI_WEBSITE_ID') ?? 'ce747077-7657-4d7a-bb01-34db0f8cce28';
export const UMAMI_HOSTNAME = readEnvString('VITE_UMAMI_HOSTNAME') ?? 'chiehmin.github.io';

const PRIMARY_REQUEST_TIMEOUT_MS = 3500;
const FALLBACK_REQUEST_TIMEOUT_MS = 5000;
const SESSION_FALLBACK_TTL_MS = 20 * 60 * 1000;

let sessionPreferFallbackUntilMs = 0;

/** Test helper to clear the in-memory session fallback TTL between isolated unit tests. */
export function resetAnalyticsFallbackCacheForTests(): void {
  sessionPreferFallbackUntilMs = 0;
}

export type UmamiData = Record<string, string | number | boolean>;

export interface UmamiTargetConfig {
  endpoint?: string;
  fallbackEndpoint?: string | null;
  websiteId?: string;
  hostname?: string;
}

/**
 * Always invoke global `fetch` with `globalThis` binding so strict browser engines
 * (Chrome, Safari, WKWebView) never throw `TypeError: Illegal invocation`.
 */
export function callFetch(
  fetchFn: typeof fetch,
  input: string,
  init: RequestInit,
): Promise<Response> {
  if (typeof globalThis.fetch === 'function' && fetchFn === globalThis.fetch) {
    return globalThis.fetch(input, init);
  }
  return fetchFn(input, init);
}

export async function fetchJsonWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ res: Response; json: unknown }> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await callFetch(fetchFn, url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const json = res.ok ? await res.json().catch(() => null) : null;
    return { res, json };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function basePayload(
  ctx: AnalyticsContext,
  distinctId: string,
  target?: UmamiTargetConfig,
) {
  return {
    website: target?.websiteId ?? UMAMI_WEBSITE_ID,
    hostname: target?.hostname ?? UMAMI_HOSTNAME,
    url: ctx.url,
    title: `MiBand Pulse (${ctx.mode})`,
    language:
      typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en',
    screen:
      typeof window !== 'undefined' && window.screen
        ? `${window.screen.width}x${window.screen.height}`
        : '0x0',
    referrer: '',
    id: distinctId,
  };
}

export class UmamiSender {
  private cacheToken: string | undefined;
  private preferFallback = false;
  private readonly useSessionFallback: boolean;
  private readonly endpoint: string;
  private readonly fallbackEndpoint: string | null;
  private readonly websiteId: string;
  private readonly hostname: string;

  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly base: ReturnType<typeof basePayload>,
    target?: UmamiTargetConfig,
  ) {
    this.endpoint = target?.endpoint ?? UMAMI_ENDPOINT;
    this.fallbackEndpoint =
      target?.fallbackEndpoint !== undefined
        ? target.fallbackEndpoint
        : target?.endpoint
          ? null
          : UMAMI_FALLBACK_ENDPOINT;
    this.useSessionFallback = !target?.endpoint && Boolean(this.fallbackEndpoint);
    if (this.useSessionFallback && Date.now() < sessionPreferFallbackUntilMs) {
      this.preferFallback = true;
    }
    this.websiteId = target?.websiteId ?? base.website;
    this.hostname = target?.hostname ?? base.hostname;
  }

  private async postAndParse(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; status: number }> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await callFetch(this.fetchFn, url, {
        method: 'POST',
        credentials: 'omit',
        headers,
        body,
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      try {
        const parsed = (await res.json()) as { cache?: string; disabled?: boolean };
        if (parsed?.disabled) return { ok: false, status: res.status };
        if (typeof parsed?.cache === 'string') this.cacheToken = parsed.cache;
      } catch {
        // ignore non-JSON body
      }
      return { ok: true, status: res.status };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  /**
   * Sends a pageview (no name) or a named event directly to Umami Cloud first
   * (zero proxy usage for normal networks), falling back to the edge proxy only on
   * network/DNS/timeout failure or upstream 5xx.
   */
  async send(name?: string, data?: UmamiData): Promise<boolean> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-umami-website-id': this.websiteId,
      'x-umami-hostname': this.hostname,
    };
    if (this.cacheToken) headers['x-umami-cache'] = this.cacheToken;
    const payload = name ? { ...this.base, name, data } : this.base;
    const body = JSON.stringify({ type: 'event', payload });

    const canFallback = Boolean(
      this.fallbackEndpoint && this.fallbackEndpoint !== this.endpoint,
    );

    if (this.preferFallback && canFallback && this.fallbackEndpoint) {
      try {
        const res = await this.postAndParse(
          this.fallbackEndpoint,
          headers,
          body,
          FALLBACK_REQUEST_TIMEOUT_MS,
        );
        if (res.ok) return true;
      } catch {
        // Fallback relay failed; clear sticky cache and try primary directly once.
      }
      this.preferFallback = false;
      if (this.useSessionFallback) {
        sessionPreferFallbackUntilMs = 0;
      }
      const retryPrimary = await this.postAndParse(
        this.endpoint,
        headers,
        body,
        PRIMARY_REQUEST_TIMEOUT_MS,
      );
      return retryPrimary.ok;
    }

    let primaryErr: unknown = null;
    try {
      const primary = await this.postAndParse(
        this.endpoint,
        headers,
        body,
        PRIMARY_REQUEST_TIMEOUT_MS,
      );
      if (primary.ok) {
        return true;
      }
      // Retry via edge proxy on upstream 5xx or synthetic 403/451 blocks from ad-blockers/VPNs;
      // do not retry other 4xx client rejections (e.g. 400 malformed payload).
      const shouldRetryOnFallback =
        primary.status >= 500 || primary.status === 403 || primary.status === 451;
      if (!shouldRetryOnFallback || !canFallback) {
        return false;
      }
    } catch (err) {
      primaryErr = err;
      if (!canFallback) {
        throw err;
      }
    }

    if (canFallback && this.fallbackEndpoint) {
      const fallback = await this.postAndParse(
        this.fallbackEndpoint,
        headers,
        body,
        FALLBACK_REQUEST_TIMEOUT_MS,
      );
      if (fallback.ok) {
        this.preferFallback = true;
        if (this.useSessionFallback) {
          sessionPreferFallbackUntilMs = Date.now() + SESSION_FALLBACK_TTL_MS;
        }
      }
      return fallback.ok;
    }

    if (primaryErr) throw primaryErr;
    return false;
  }
}
