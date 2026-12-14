import {
  type MiHttpRequest,
  type MiHttpResponse,
  type MiHttpTransport,
  splitSetCookieHeaders,
} from '../http.js';
import {
  DEFAULT_PASSPORT_UA,
  DEFAULT_SID,
  isValidTokenValue,
  normalizeCookieDomain,
} from './constants.js';

export class SimpleCookieJar {
  private readonly cookies = new Map<
    string,
    { name: string; value: string; domain: string; hostOnly: boolean; seq: number }
  >();
  private nextSeq = 1;

  /**
   * Single-valued Xiaomi Passport auth/identity cookies where a newly issued value
   * on `.xiaomi.com` or `account.xiaomi.com` must supersede any older value on sibling
   * Xiaomi domains rather than being shadowed by an older host-only entry.
   */
  private static readonly SINGLE_VALUED_AUTH_COOKIES = new Set([
    'identity_session',
    'ick',
    'step1Token',
    'passToken',
    'userId',
    'cUserId',
  ]);

  private static cookieKey(domain: string, hostOnly: boolean, name: string): string {
    return `${domain}|${hostOnly ? 'H' : 'D'}|${name}`;
  }

  set(name: string, value: string, domain = '.xiaomi.com', hostOnly = false): void {
    const clean = value.replace(/^"(.*)"$/, '$1').trim();
    const normDomain = normalizeCookieDomain(domain);
    if (!clean || clean.toUpperCase() === 'EXPIRED') {
      this.delete(name, normDomain, hostOnly);
      return;
    }
    this.cookies.set(SimpleCookieJar.cookieKey(normDomain, hostOnly, name), {
      name,
      value: clean,
      domain: normDomain,
      hostOnly,
      seq: this.nextSeq++,
    });
  }

  /**
   * Sets a domain cookie and removes any stale host-only or subdomain cookie of the same name
   * under that domain (e.g. an older `ick`, `step1Token`, or `identity_session` on
   * `account.xiaomi.com` that would otherwise shadow a refreshed `.xiaomi.com` value).
   */
  setOverride(name: string, value: string, domain = '.xiaomi.com'): void {
    const normDomain = normalizeCookieDomain(domain);
    for (const [key, entry] of this.cookies.entries()) {
      if (
        entry.name === name &&
        (entry.domain === normDomain || entry.domain.endsWith(`.${normDomain}`))
      ) {
        this.cookies.delete(key);
      }
    }
    this.set(name, value, domain, false);
  }

  delete(name: string, domain?: string, hostOnly?: boolean): void {
    if (domain) {
      const target = normalizeCookieDomain(domain);
      if (hostOnly !== undefined) {
        this.cookies.delete(SimpleCookieJar.cookieKey(target, hostOnly, name));
      } else {
        this.cookies.delete(SimpleCookieJar.cookieKey(target, true, name));
        this.cookies.delete(SimpleCookieJar.cookieKey(target, false, name));
      }
      return;
    }
    for (const [key, entry] of this.cookies.entries()) {
      if (entry.name === name) {
        this.cookies.delete(key);
      }
    }
  }

  ingestSetCookies(setCookieHeaders: string[], requestHost: string): void {
    const split = splitSetCookieHeaders(setCookieHeaders);
    for (const raw of split) {
      const parts = raw.split(';').map((p) => p.trim());
      if (parts.length === 0) continue;
      const eq = parts[0].indexOf('=');
      if (eq <= 0) continue;
      const name = parts[0].slice(0, eq).trim();
      const rawValue = parts[0].slice(eq + 1).trim();
      const cleanValue = rawValue.replace(/^"(.*)"$/, '$1').trim();

      const reqHost = normalizeCookieDomain(requestHost);
      let domain = reqHost;
      let hostOnly = true;
      let domainRejected = false;
      let expired = cleanValue === '' || cleanValue.toUpperCase() === 'EXPIRED';

      const isTrustedXiaomiDomain = (d: string): boolean =>
        d === 'xiaomi.com' || d.endsWith('.xiaomi.com') || d === 'mi.com' || d.endsWith('.mi.com');

      for (const attr of parts.slice(1)) {
        const lower = attr.toLowerCase();
        if (lower.startsWith('domain=')) {
          const specified = normalizeCookieDomain(attr.slice(7));
          if (specified) {
            const directMatch = reqHost === specified || reqHost.endsWith(`.${specified}`);
            // Xiaomi STS (`sts-hlth.io.mi.com`) issues `miothealth_serviceToken` with
            // `Domain=.hlth.io.mi.com` (and sibling Passport cookies); allow sibling cookies
            // strictly when BOTH requestHost and Domain are Xiaomi/Mi hosts, while rejecting
            // any off-domain injection per RFC 6265 §5.3.
            const xiaomiSiblingMatch =
              isTrustedXiaomiDomain(reqHost) && isTrustedXiaomiDomain(specified);
            if (directMatch || xiaomiSiblingMatch) {
              domain = specified;
              hostOnly = false;
            } else {
              domainRejected = true;
            }
          }
        } else if (lower.startsWith('max-age=')) {
          const maxAge = Number(attr.slice(8).trim());
          if (Number.isFinite(maxAge) && maxAge <= 0) expired = true;
        } else if (lower.startsWith('expires=')) {
          const expMs = Date.parse(attr.slice(8).trim());
          if (Number.isFinite(expMs) && expMs <= Date.now()) expired = true;
        }
      }
      if (domainRejected) continue;

      if (expired) {
        this.delete(name, domain, hostOnly);
      } else {
        if (
          SimpleCookieJar.SINGLE_VALUED_AUTH_COOKIES.has(name) &&
          (domain === 'xiaomi.com' || domain.endsWith('.xiaomi.com'))
        ) {
          for (const [key, entry] of this.cookies.entries()) {
            if (
              entry.name === name &&
              (entry.domain === 'xiaomi.com' || entry.domain.endsWith('.xiaomi.com'))
            ) {
              this.cookies.delete(key);
            }
          }
        }
        this.cookies.set(SimpleCookieJar.cookieKey(domain, hostOnly, name), {
          name,
          value: cleanValue,
          domain,
          hostOnly,
          seq: this.nextSeq++,
        });
      }
    }
  }

  headerForHost(host: string): string {
    const h = normalizeCookieDomain(host);
    const candidates: Array<{
      name: string;
      value: string;
      domainLen: number;
      hostOnly: boolean;
      seq: number;
    }> = [];
    for (const entry of this.cookies.values()) {
      const matches = entry.hostOnly
        ? h === entry.domain
        : h === entry.domain || h.endsWith(`.${entry.domain}`);
      if (matches) {
        candidates.push({
          name: entry.name,
          value: entry.value,
          domainLen: entry.domain.length,
          hostOnly: entry.hostOnly,
          seq: entry.seq,
        });
      }
    }
    // RFC 6265: more specific domains (longer, then host-only) take precedence; newer updates win ties
    candidates.sort(
      (a, b) =>
        a.domainLen - b.domainLen ||
        (a.hostOnly ? 1 : 0) - (b.hostOnly ? 1 : 0) ||
        a.seq - b.seq,
    );
    const matched = new Map<string, string>();
    for (const c of candidates) {
      matched.set(c.name, c.value);
    }
    return [...matched.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  find(name: string, domainFilter?: (domain: string) => boolean): string | undefined {
    let best: { value: string; seq: number } | null = null;
    for (const entry of this.cookies.values()) {
      if (
        entry.name === name &&
        isValidTokenValue(entry.value) &&
        (!domainFilter || domainFilter(entry.domain))
      ) {
        if (!best || entry.seq > best.seq) {
          best = { value: entry.value, seq: entry.seq };
        }
      }
    }
    return best?.value;
  }

  findServiceToken(sid = DEFAULT_SID): string | undefined {
    return (
      this.find(`${sid}_serviceToken`) ??
      this.find('serviceToken', (d) => d === 'mi.com' || d.endsWith('.mi.com'))
    );
  }
}

export function getHeader(res: MiHttpResponse, name: string): string | undefined {
  return res.headers[name.toLowerCase()];
}

export function extractHeaderOrCookie(
  res: MiHttpResponse,
  jar: SimpleCookieJar,
  name: string,
): string {
  const hdr = getHeader(res, name)?.trim();
  if (isValidTokenValue(hdr)) return hdr!;
  return jar.find(name) || '';
}

export async function fetchWithJar(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  url: string,
  init: Omit<MiHttpRequest, 'url' | 'redirect'> = {},
): Promise<MiHttpResponse> {
  const parsed = new URL(url);
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  const hasUa = Object.keys(headers).some((k) => k.toLowerCase() === 'user-agent');
  if (!hasUa) {
    headers['User-Agent'] = DEFAULT_PASSPORT_UA;
  }
  const cookieHeader = jar.headerForHost(parsed.hostname);
  if (cookieHeader) {
    headers['Cookie'] = cookieHeader;
  }
  const res = await transport.request({
    ...init,
    url,
    headers,
    redirect: 'manual',
    timeoutMs: init.timeoutMs ?? 30_000,
  });
  jar.ingestSetCookies(res.setCookies, parsed.hostname);
  return res;
}
