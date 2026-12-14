import type { MiHttpResponse } from '../http.js';

export const DEFAULT_SID = 'miothealth';
export const DEFAULT_STS_CALLBACK = 'https://sts-hlth.io.mi.com/healthapp/sts';
export const ACCOUNT_DOMAIN = 'https://account.xiaomi.com';
export const DEFAULT_PASSPORT_UA =
  'APP/com.xiaomi.miwatch.pro APPV/3.49.1 iosPassportSDK/4.2.64 iOS/18.7.8 ' +
  'MK/aVBob25lMTQsMw== DEVT/aVBob25l DEVS/aU9T BRA/QXBwbGU= L/en_US miHSTS';

const XIAOMI_JSON_PREFIX = '&&&START&&&';

export function stripXiaomiJsonPrefix(text: string): string {
  const trimmed = text.trim();
  return trimmed.startsWith(XIAOMI_JSON_PREFIX)
    ? trimmed.slice(XIAOMI_JSON_PREFIX.length).trim()
    : trimmed;
}

export function extractRawNonce(rawJsonText: string): string {
  return rawJsonText.match(/"nonce"\s*:\s*"?(-?\d+)"?/)?.[1] ?? '';
}

export function absAccountUrl(url: string): string {
  return url.startsWith('http://') || url.startsWith('https://')
    ? url
    : `${ACCOUNT_DOMAIN}${url.startsWith('/') ? '' : '/'}${url}`;
}

export function normalizeCookieDomain(domain: string): string {
  const d = domain.trim().toLowerCase();
  return d.startsWith('.') ? d.slice(1) : d;
}

export function isValidTokenValue(val?: string | null): boolean {
  const trimmed = (val ?? '').trim();
  return trimmed.length > 0 && trimmed.toUpperCase() !== 'EXPIRED';
}

export function parsePassportJson(res: MiHttpResponse, context: string): Record<string, unknown> {
  const raw = stripXiaomiJsonPrefix(res.text);
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('non-object JSON');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(
      `Xiaomi Passport returned unexpected response for ${context} (HTTP ${res.status}): ${raw.slice(0, 120)}`,
    );
  }
}
