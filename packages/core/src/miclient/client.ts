import { buildEncryptedRequest, decryptMiResponseText } from './crypto.js';
import { fetchHttpTransport, MiHttpTransport } from './http.js';
import { parsePrimaryWearableModel, RawMiSourceEntry } from './parsers.js';
import { MiCredentials, miHealthHost, RawFitnessEntry, RawSportRecord } from './types.js';

const AUTH_KEY = 'rwelJuWBFJxmbMKD';
const DEFAULT_DATA_UA =
  'APP/com.xiaomi.miwatch.pro APPV/3.49.1 iosPassportSDK/4.2.64 iOS/18.7.8 ' +
  'MK/aVBob25lMTQsMw== DEVT/aVBob25l DEVS/aU9T BRA/QXBwbGU= L/en_US miHSTS';

export class MiAuthExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MiAuthExpiredError';
  }
}

const MAX_CONCURRENT_REQUESTS = 6;
const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export function isRetryableNetworkError(err: unknown): boolean {
  if (err instanceof MiAuthExpiredError) return false;
  if (!(err instanceof Error)) return false;
  return /\[timeout\]|\[network\]|timeout|timed out|abort|network|fetch|econnreset|econnrefused|ehostunreach|enetunreach|etimedout|socket|unknownhost|connectexception|eofexception|streamreset|unable to resolve host|connection (reset|lost|closed|aborted)|cannot connect|offline|empty response|http (408|429|500|502|503|504)/i.test(
    err.message,
  );
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseOptionalNum(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function checkMiApiCode(parsed: Record<string, unknown>): void {
  const code = typeof parsed.code === 'number' ? parsed.code : Number(parsed.code ?? 0);
  if (code !== 0) {
    const msg = String(parsed.message ?? parsed.msg ?? `Mi error ${code}`);
    if (code === 401 || code === 403 || code === -1 || /auth|token|login|expired/i.test(msg)) {
      throw new MiAuthExpiredError(msg);
    }
    throw new Error(`Mi API error (${code}): ${msg}`);
  }
}

export class MiDataClient {
  readonly healthHost: string;
  private activeRequests = 0;
  private readonly requestQueue: Array<() => void> = [];

  constructor(
    private readonly credentials: MiCredentials,
    private readonly transport: MiHttpTransport = fetchHttpTransport,
    private readonly timeoutMs = 30_000,
  ) {
    this.healthHost = miHealthHost(credentials.region);
  }

  private async runWithSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.activeRequests >= MAX_CONCURRENT_REQUESTS) {
      await new Promise<void>((resolve) => {
        this.requestQueue.push(resolve);
      });
    }
    this.activeRequests += 1;
    try {
      return await fn();
    } finally {
      this.activeRequests -= 1;
      const next = this.requestQueue.shift();
      if (next) next();
    }
  }

  private buildCookieHeader(): string {
    const identity = this.credentials.cUserId
      ? `cUserId=${this.credentials.cUserId}`
      : `userId=${this.credentials.userId}`;
    return [
      `serviceToken=${this.credentials.serviceToken}`,
      identity,
      `PassportDeviceId=${this.credentials.deviceId}`,
      'locale=en',
      `auth_key=${AUTH_KEY}`,
    ].join('; ');
  }

  async encryptedPost<T = Record<string, unknown>>(
    path: string,
    payload: Record<string, unknown>,
    signPath = path,
  ): Promise<T> {
    // Skip retry delays on short discovery probes (timeoutMs <= 5s)
    const maxAttempts = this.timeoutMs > 5_000 ? 3 : 1;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.runWithSlot(() => this.encryptedPostOnce<T>(path, payload, signPath));
      } catch (err) {
        lastError = err;
        if (attempt >= maxAttempts || !isRetryableNetworkError(err)) {
          throw err;
        }
        const retryAfterMs = (err as { retryAfterMs?: number })?.retryAfterMs;
        const baseDelay =
          typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0
            ? Math.min(10_000, retryAfterMs)
            : 300 * 2 ** (attempt - 1);
        const jitter = Math.floor(Math.random() * 200);
        await sleepMs(baseDelay + jitter);
      }
    }
    throw lastError;
  }

  private async encryptedPostOnce<T = Record<string, unknown>>(
    path: string,
    payload: Record<string, unknown>,
    signPath = path,
  ): Promise<T> {
    const plaintext = JSON.stringify(payload);
    const encrypted = buildEncryptedRequest(signPath, this.credentials.ssecurity, plaintext);

    const form = new URLSearchParams({
      _nonce: encrypted.nonce,
      data: encrypted.data,
      rc4_hash__: encrypted.rc4Hash,
      signature: encrypted.signature,
    });

    const res = await this.transport.request({
      url: `https://${this.healthHost}${path}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DEFAULT_DATA_UA,
        Cookie: this.buildCookieHeader(),
      },
      body: form.toString(),
      redirect: 'follow',
      responseType: 'text',
      timeoutMs: this.timeoutMs,
    });

    const bodyText = res.text.trim();
    if (res.status === 401 || res.status === 403) {
      throw new MiAuthExpiredError(`Mi cloud rejected session (HTTP ${res.status})`);
    }
    if (!res.ok) {
      const prefix = TRANSIENT_HTTP_STATUSES.has(res.status) ? 'Transient ' : '';
      const err = new Error(`${prefix}Mi cloud HTTP ${res.status}: ${bodyText.slice(0, 160)}`) as Error & {
        retryAfterMs?: number;
      };
      if (res.status === 429) {
        const raRaw = res.headers['retry-after'] ?? res.headers['Retry-After'];
        const raStr = Array.isArray(raRaw) ? raRaw[0] : raRaw;
        if (raStr) {
          const secs = Number(raStr.trim());
          if (Number.isFinite(secs) && secs > 0) {
            err.retryAfterMs = Math.round(secs * 1000);
          } else {
            const dateMs = Date.parse(raStr);
            if (Number.isFinite(dateMs) && dateMs > Date.now()) {
              err.retryAfterMs = dateMs - Date.now();
            }
          }
        }
      }
      throw err;
    }

    if (!bodyText) {
      throw new Error('Transient Mi cloud empty response (HTTP 200)');
    }

    // Some Mi Cloud errors return unencrypted JSON directly on HTTP 200 (e.g. invalid serviceToken).
    if (bodyText.startsWith('{')) {
      try {
        const plainObj = JSON.parse(bodyText) as Record<string, unknown>;
        if (plainObj && typeof plainObj === 'object' && !Array.isArray(plainObj) && 'code' in plainObj) {
          checkMiApiCode(plainObj);
          return plainObj as T;
        }
      } catch (err) {
        if (err instanceof MiAuthExpiredError || (err instanceof Error && err.message.startsWith('Mi API error'))) {
          throw err;
        }
        // Not valid plain JSON; fall through to decrypt attempt
      }
    }

    let decrypted: string;
    try {
      decrypted = decryptMiResponseText(encrypted.signedNonce, bodyText);
    } catch (err) {
      if (bodyText.startsWith('<') || bodyText.toLowerCase().includes('login')) {
        throw new MiAuthExpiredError('Mi cloud returned login/HTML body; session expired.');
      }
      throw new Error(`Failed to decrypt Mi response: ${(err as Error).message}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(decrypted);
    } catch {
      throw new MiAuthExpiredError('Mi cloud decrypted response is not valid JSON; session expired.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new MiAuthExpiredError('Mi cloud decrypted response is not a JSON object; session expired.');
    }

    checkMiApiCode(parsed as Record<string, unknown>);
    return parsed as T;
  }

  async fetchAllByTime(
    key: string,
    startSec: number,
    endSec: number,
    maxPages = 80,
  ): Promise<RawFitnessEntry[]> {
    const all: RawFitnessEntry[] = [];
    let nextKey: string | undefined;

    for (let page = 0; page < maxPages; page++) {
      const payload: Record<string, unknown> = {
        key,
        start_time: Math.floor(startSec),
        end_time: Math.floor(endSec),
        reverse: true,
      };
      if (nextKey) payload.next_key = nextKey;

      const res = await this.encryptedPost<{
        result?: {
          data_list?: Array<{
            key?: string;
            time?: number;
            value?: string;
            sid?: string;
            zone_offset?: number;
          }>;
          has_more?: boolean;
          next_key?: string;
        };
      }>('/app/v1/data/get_fitness_data_by_time', payload);

      const list = res.result?.data_list ?? [];
      for (const item of list) {
        if (item.value != null) {
          all.push({
            key: item.key ?? key,
            time: Number(item.time ?? 0),
            value: typeof item.value === 'string' ? item.value : JSON.stringify(item.value),
            sid: item.sid,
            zoneOffset: parseOptionalNum(item.zone_offset),
          });
        }
      }

      if (!res.result?.has_more || !res.result?.next_key || res.result.next_key === nextKey) {
        break;
      }
      nextKey = res.result.next_key;
    }

    return all;
  }

  /**
   * Splits multi-day high-volume queries (such as `heart_rate`, `calories`, `steps`) into
   * bounded time windows fetched concurrently. Xiaomi caps each `get_fitness_data_by_time`
   * page to ~2,200 rows (~8–10s per sequential page), so parallel day chunks speed up
   * 7d–60d syncs by ~4x without changing the returned records.
   */
  async fetchAllByTimeChunked(
    key: string,
    startSec: number,
    endSec: number,
    options: { chunkSec?: number; concurrency?: number; overlapSec?: number } = {},
  ): Promise<RawFitnessEntry[]> {
    const chunkSec = Math.max(3600, Math.floor(options.chunkSec ?? 86_400));
    const overlapSec = Math.max(0, Math.min(Math.floor(chunkSec / 2), Math.floor(options.overlapSec ?? 0)));
    const concurrency = Math.max(1, Math.min(6, Math.floor(options.concurrency ?? 4)));
    const s = Math.floor(startSec);
    const e = Math.floor(endSec);
    if (e - s <= chunkSec) {
      return this.fetchAllByTime(key, s, e);
    }

    const chunks: Array<[number, number]> = [];
    for (let cursor = e; cursor > s; cursor -= chunkSec) {
      const chunkStart = Math.max(s, cursor - chunkSec - overlapSec);
      chunks.push([chunkStart, cursor]);
    }

    const buckets: RawFitnessEntry[][] = new Array(chunks.length);
    let nextIdx = 0;
    let firstError: unknown = null;

    await Promise.all(
      Array.from({ length: Math.min(concurrency, chunks.length) }, async () => {
        while (nextIdx < chunks.length && !firstError) {
          const i = nextIdx++;
          const [cs, ce] = chunks[i];
          try {
            buckets[i] = await this.fetchAllByTime(key, cs, ce);
          } catch (err) {
            firstError = firstError ?? err;
            throw err;
          }
        }
      }),
    );

    if (firstError) throw firstError;
    return buckets.flatMap((rows) => rows ?? []);
  }

  async fetchLatest(keys: string[], limit = 60): Promise<RawFitnessEntry[]> {
    const params = keys.map((k) => ({ key: k, limit }));
    type LatestEntry = {
      key?: string;
      time?: number;
      value?: string;
      sid?: string;
      zone_offset?: number;
      data_list?: Array<{
        key?: string;
        time?: number;
        value?: string;
        sid?: string;
        zone_offset?: number;
      }>;
    };
    const res = await this.encryptedPost<{
      result?: { data_list?: LatestEntry[] } | LatestEntry[];
    }>('/app/v1/data/get_latest_fitness_data', { params });

    const out: RawFitnessEntry[] = [];
    const results: LatestEntry[] = Array.isArray(res.result)
      ? res.result
      : Array.isArray(res.result?.data_list)
        ? res.result.data_list
        : [];
    for (const item of results) {
      if (Array.isArray(item.data_list)) {
        for (const sub of item.data_list) {
          if (sub.value != null) {
            const zOff = parseOptionalNum(sub.zone_offset) ?? parseOptionalNum(item.zone_offset);
            out.push({
              key: sub.key ?? item.key,
              time: Number(sub.time ?? 0),
              value: typeof sub.value === 'string' ? sub.value : JSON.stringify(sub.value),
              sid: sub.sid ?? item.sid,
              zoneOffset: zOff,
            });
          }
        }
      } else if (item.value != null) {
        out.push({
          key: item.key,
          time: Number(item.time ?? 0),
          value: typeof item.value === 'string' ? item.value : JSON.stringify(item.value),
          sid: item.sid,
          zoneOffset: parseOptionalNum(item.zone_offset),
        });
      }
    }
    return out;
  }

  async fetchSportRecords(
    startSec: number,
    endSec: number,
    maxPages = 10,
  ): Promise<RawSportRecord[]> {
    const all: RawSportRecord[] = [];
    let nextKey: string | undefined;

    for (let page = 0; page < maxPages; page++) {
      const payload: Record<string, unknown> = {
        start_time: Math.floor(startSec),
        end_time: Math.floor(endSec),
        limit: 50,
      };
      if (nextKey) payload.next_key = nextKey;

      const res = await this.encryptedPost<{
        result?: {
          sport_records?: Array<{
            key?: string;
            category?: string;
            time?: number;
            value?: string;
            sid?: string;
            zone_offset?: number;
          }>;
          has_more?: boolean;
          next_key?: string;
        };
      }>('/app/v1/data/get_sport_records_by_time', payload);

      const list = res.result?.sport_records ?? [];
      for (const item of list) {
        if (item.value != null) {
          all.push({
            key: item.key ?? 'workout',
            category: item.category,
            time: Number(item.time ?? 0),
            value: typeof item.value === 'string' ? item.value : JSON.stringify(item.value),
            sid: item.sid,
            zoneOffset: parseOptionalNum(item.zone_offset),
          });
        }
      }

      if (!res.result?.has_more || !res.result?.next_key || res.result.next_key === nextKey) {
        break;
      }
      nextKey = res.result.next_key;
    }

    return all;
  }

  /**
   * Fetches the user's bound wearable public model slug (e.g. `miwear.watch.q66gln`)
   * from `/app/v1/source/get_source_list`. Ignores SN, MAC, DID, tokens, and aliases.
   */
  async fetchWearableModel(): Promise<string | null> {
    const res = await this.encryptedPost<{
      result?: {
        list?: RawMiSourceEntry[];
      };
    }>('/app/v1/source/get_source_list', { page_size: 20 });
    return parsePrimaryWearableModel(res.result?.list ?? []);
  }
}
