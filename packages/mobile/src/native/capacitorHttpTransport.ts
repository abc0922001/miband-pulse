import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import {
  base64ToBytes,
  fetchHttpTransport,
  MiHttpRequest,
  MiHttpResponse,
  MiHttpTransport,
  splitSetCookieHeaders,
} from '@miband-pulse/core';

interface MiHttpNativeRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  disableRedirects?: boolean;
  responseType?: 'text' | 'bytes';
  timeoutMs?: number;
}

interface MiHttpNativeResponse {
  status: number;
  headers: Record<string, string>;
  setCookies?: string[];
  data: string;
}

interface MiHttpNativePlugin {
  request(options: MiHttpNativeRequest): Promise<MiHttpNativeResponse>;
}

const MiHttpNative = registerPlugin<MiHttpNativePlugin>('MiHttp');

function normalizeHeaders(raw: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k && v != null) {
      out[k.toLowerCase()] = String(v);
    }
  }
  return out;
}

/**
 * Native Capacitor HTTP transport for Mi Fitness Cloud & Xiaomi Passport.
 *
 * Uses our custom lightweight native `MiHttp` plugin (bundled in Android & iOS projects)
 * so Xiaomi's `&&&START&&&{...}` payloads, 64-bit integer `nonce` fields, isolated cookie
 * jars, and multi-hop STS `Set-Cookie` headers are preserved byte-for-byte without
 * WebView CORS restrictions or auto-JSON parsing corruption.
 *
 * Falls back to `CapacitorHttp` if `MiHttp` is absent, or standard `fetch` on web.
 */
export function createCapacitorHttpTransport(): MiHttpTransport {
  if (!Capacitor.isNativePlatform()) {
    return fetchHttpTransport;
  }

  return {
    async request(req: MiHttpRequest): Promise<MiHttpResponse> {
      const method = req.method ?? 'GET';
      const disableRedirects = req.redirect === 'manual';
      const responseType = req.responseType ?? 'text';
      const timeoutMs = req.timeoutMs ?? 30_000;

      if (Capacitor.isPluginAvailable('MiHttp')) {
        const res = await MiHttpNative.request({
          url: req.url,
          method,
          headers: req.headers,
          body: req.body,
          disableRedirects,
          responseType,
          timeoutMs,
        });
        const headers = normalizeHeaders(res.headers);
        const setCookies =
          Array.isArray(res.setCookies) && res.setCookies.length > 0
            ? splitSetCookieHeaders(res.setCookies)
            : splitSetCookieHeaders(headers['set-cookie']);
        const rawData = typeof res.data === 'string' ? res.data : '';
        return {
          status: res.status,
          ok: res.status >= 200 && res.status < 300,
          headers,
          setCookies,
          text: responseType === 'text' ? rawData : '',
          bytes: responseType === 'bytes' ? base64ToBytes(rawData) : undefined,
        };
      }

      // Fallback to built-in CapacitorHttp plugin — enforce the same HTTPS Xiaomi/Mi host allowlist
      // as our native MiHttp plugin and normalize timeout/network error prefixes for retry logic.
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url);
      } catch {
        throw new Error('Invalid request URL.');
      }
      const host = parsedUrl.hostname.toLowerCase();
      const allowedHost =
        parsedUrl.protocol === 'https:' &&
        (host === 'xiaomi.com' ||
          host.endsWith('.xiaomi.com') ||
          host === 'mi.com' ||
          host.endsWith('.mi.com'));
      if (!allowedHost) {
        throw new Error(`Blocked request to non-Xiaomi host: ${parsedUrl.hostname}`);
      }

      let res;
      try {
        res = await CapacitorHttp.request({
          url: req.url,
          method,
          headers: req.headers,
          data: req.body,
          disableRedirects,
          responseType: responseType === 'bytes' ? 'arraybuffer' : 'text',
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/timeout|timed?\s*out|aborted/i.test(msg)) {
          throw new Error(`[timeout] ${msg}`);
        }
        throw new Error(`[network] ${msg}`);
      }

      const headers = normalizeHeaders(res.headers);
      const setCookies = splitSetCookieHeaders(headers['set-cookie']);

      if (responseType === 'bytes') {
        const b64 = typeof res.data === 'string' ? res.data : '';
        let bytes: Uint8Array = new Uint8Array(0);
        if (b64 && res.status >= 200 && res.status < 300) {
          try {
            bytes = base64ToBytes(b64);
          } catch {
            bytes = new Uint8Array(0);
          }
        }
        return {
          status: res.status,
          ok: res.status >= 200 && res.status < 300,
          headers,
          setCookies,
          text: '',
          bytes,
        };
      }

      const text =
        typeof res.data === 'string'
          ? res.data
          : res.data != null
            ? JSON.stringify(res.data)
            : '';

      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        headers,
        setCookies,
        text,
      };
    },
  };
}
