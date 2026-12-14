/**
 * Portable HTTP transport abstraction for Mi Fitness Cloud & Xiaomi Passport requests.
 * Allows Node.js to use standard `fetch` while Capacitor mobile apps use native `CapacitorHttp`.
 */

export interface MiHttpRequest {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  redirect?: 'manual' | 'follow';
  responseType?: 'text' | 'bytes';
  timeoutMs?: number;
}

export interface MiHttpResponse {
  status: number;
  ok: boolean;
  /** Lowercased header map for single-value header lookups (e.g. location, passToken, ick). */
  headers: Record<string, string>;
  /** Individual Set-Cookie header lines (already split safely across RFC-6265 Expires dates). */
  setCookies: string[];
  text: string;
  bytes?: Uint8Array;
}

export interface MiHttpTransport {
  request(req: MiHttpRequest): Promise<MiHttpResponse>;
}

/**
 * Splits a combined comma-delimited `Set-Cookie` header string into individual cookie strings,
 * preserving commas inside `Expires=Day, DD Mon YYYY HH:MM:SS GMT` attributes.
 * Based on standard RFC-6265 header splitting rules.
 */
export function splitSetCookieHeaders(raw: string | string[] | undefined | null): string[] {
  if (!raw) return [];
  const inputs = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];

  for (const cookiesString of inputs) {
    if (!cookiesString) continue;
    let pos = 0;
    let start = 0;
    let lastComma = 0;
    let nextStart = 0;
    let cookiesSeparatorFound = false;

    const skipWhitespace = () => {
      while (pos < cookiesString.length && /\s/.test(cookiesString.charAt(pos))) {
        pos += 1;
      }
      return pos < cookiesString.length;
    };

    const notSpecialChar = () => {
      const ch = cookiesString.charAt(pos);
      return ch !== '=' && ch !== ';' && ch !== ',';
    };

    while (pos < cookiesString.length) {
      start = pos;
      cookiesSeparatorFound = false;

      while (skipWhitespace()) {
        const ch = cookiesString.charAt(pos);
        if (ch === ',') {
          lastComma = pos;
          pos += 1;
          skipWhitespace();
          nextStart = pos;

          while (pos < cookiesString.length && notSpecialChar()) {
            pos += 1;
          }

          if (pos < cookiesString.length && cookiesString.charAt(pos) === '=') {
            cookiesSeparatorFound = true;
            pos = nextStart;
            const part = cookiesString.substring(start, lastComma).trim();
            if (part) out.push(part);
            start = pos;
          } else {
            pos = lastComma + 1;
          }
        } else {
          pos += 1;
        }
      }

      if (!cookiesSeparatorFound || pos >= cookiesString.length) {
        const tail = cookiesString.substring(start).trim();
        if (tail) out.push(tail);
      }
    }
  }

  return out;
}

function getResponseSetCookies(res: Response): string[] {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return splitSetCookieHeaders(single);
}

/**
 * Default HTTP transport backed by the standard Fetch API (Node.js 22+ / browsers).
 */
export const fetchHttpTransport: MiHttpTransport = {
  async request(req: MiHttpRequest): Promise<MiHttpResponse> {
    const controller = req.timeoutMs ? new AbortController() : null;
    const timeout =
      controller && req.timeoutMs
        ? setTimeout(() => controller.abort(), req.timeoutMs)
        : null;

    try {
      const res = await fetch(req.url, {
        method: req.method ?? 'GET',
        headers: req.headers,
        body: req.body,
        redirect: req.redirect ?? 'follow',
        signal: controller?.signal,
      });

      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const setCookies = getResponseSetCookies(res);

      if (req.responseType === 'bytes') {
        const buf = new Uint8Array(await res.arrayBuffer());
        return {
          status: res.status,
          ok: res.ok,
          headers,
          setCookies,
          text: '',
          bytes: buf,
        };
      }

      const text = await res.text();
      return {
        status: res.status,
        ok: res.ok,
        headers,
        setCookies,
        text,
      };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  },
};
