import { MiAuthExpiredError } from '../client.js';
import { computeClientSign, generateDeviceId, md5HexUpper } from '../crypto.js';
import {
  fetchHttpTransport,
  type MiHttpResponse,
  type MiHttpTransport,
} from '../http.js';
import { ALL_MI_REGIONS, type MiCredentials, normalizeMiRegion } from '../types.js';
import {
  absAccountUrl,
  ACCOUNT_DOMAIN,
  DEFAULT_SID,
  DEFAULT_STS_CALLBACK,
  extractRawNonce,
  isValidTokenValue,
  parsePassportJson,
  stripXiaomiJsonPrefix,
} from './constants.js';
import {
  extractHeaderOrCookie,
  fetchWithJar,
  getHeader,
  SimpleCookieJar,
} from './cookieJar.js';

export function extractRegionFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    // Prefer actual datacenter (`p_idc`) over registration country (`p_ur`).
    const pIdc = u.searchParams.get('p_idc');
    if (pIdc) {
      const lower = pIdc.toLowerCase();
      if (lower.includes('china')) return 'cn';
      if (lower.includes('singapore')) return 'sg';
      if (lower.includes('germany') || lower.includes('europe')) return 'de';
      if (lower.includes('russia')) return 'ru';
      if (lower.includes('india')) return 'i2';
      if (/\bus\b|united\s*states|america|oregon/.test(lower)) return 'us';
    }
    const pUr = u.searchParams.get('p_ur');
    if (pUr) return pUr;
    const host = u.hostname.toLowerCase();
    if (host === 'hlth.io.mi.com') return 'cn';
    const match = host.match(/^([a-z0-9]+)\.hlth\.io\.mi\.com$/);
    if (match && (ALL_MI_REGIONS as readonly string[]).includes(match[1])) {
      return match[1];
    }
    return null;
  } catch {
    return null;
  }
}

export function isAllowedXiaomiHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'xiaomi.com' ||
      host.endsWith('.xiaomi.com') ||
      host === 'mi.com' ||
      host.endsWith('.mi.com')
    );
  } catch {
    return false;
  }
}

export async function fetchFollowingRedirects(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  startUrl: string,
  maxHops = 6,
): Promise<{ res: MiHttpResponse; finalUrl: string }> {
  if (!isAllowedXiaomiHost(startUrl)) {
    throw new Error('Blocked unexpected Xiaomi auth URL host.');
  }
  let currentUrl = startUrl;
  let res = await fetchWithJar(transport, jar, currentUrl, { method: 'GET' });
  for (let hop = 0; hop < maxHops; hop++) {
    const location = getHeader(res, 'location');
    if (res.status >= 300 && res.status < 400 && location) {
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isAllowedXiaomiHost(nextUrl)) break;
      currentUrl = nextUrl;
      res = await fetchWithJar(transport, jar, currentUrl, { method: 'GET' });
      continue;
    }
    break;
  }
  return { res, finalUrl: currentUrl };
}

function parseExtensionPragmaSsecurity(res: MiHttpResponse): string {
  const raw = getHeader(res, 'extension-pragma');
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as { ssecurity?: unknown };
    return typeof parsed.ssecurity === 'string' && parsed.ssecurity.trim()
      ? parsed.ssecurity.trim()
      : '';
  } catch {
    return '';
  }
}

export async function followStsRedirects(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  startUrl: string,
  maxHops = 12,
  stopOnServiceToken = true,
): Promise<{
  serviceToken: string;
  ssecurity: string;
  region: string;
  cUserId: string;
  userId: string;
  passToken: string;
  finalUrl: string;
}> {
  if (!isAllowedXiaomiHost(startUrl)) {
    throw new Error('Blocked unexpected STS URL host.');
  }
  let currentUrl = startUrl;
  let region = extractRegionFromUrl(startUrl) ?? '';
  let serviceToken = '';
  let ssecurity = '';
  let cUserId = '';
  let userId = '';
  let passToken = '';
  let tipsRetried = false;

  for (let hop = 0; hop < maxHops; hop++) {
    const res = await fetchWithJar(transport, jar, currentUrl, { method: 'GET' });
    const detected = extractRegionFromUrl(currentUrl);
    if (detected && !region) region = detected;

    const pragmaSsec = parseExtensionPragmaSsecurity(res);
    if (pragmaSsec) ssecurity = pragmaSsec;

    const headerServiceToken =
      getHeader(res, `${DEFAULT_SID}_serviceToken`) || getHeader(res, 'serviceToken');
    if (headerServiceToken && isValidTokenValue(headerServiceToken)) {
      serviceToken = headerServiceToken.trim();
    }
    const jarToken = jar.findServiceToken(DEFAULT_SID);
    if (jarToken) serviceToken = jarToken;

    cUserId = extractHeaderOrCookie(res, jar, 'cUserId') || cUserId;
    userId = extractHeaderOrCookie(res, jar, 'userId') || userId;
    passToken = extractHeaderOrCookie(res, jar, 'passToken') || passToken;

    const location = getHeader(res, 'location');
    if (res.status >= 300 && res.status < 400 && location) {
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isAllowedXiaomiHost(nextUrl)) {
        throw new Error(`Blocked unexpected STS redirect host: ${new URL(nextUrl).hostname}`);
      }
      const locRegion = extractRegionFromUrl(nextUrl);
      if (locRegion) region = locRegion;
      if (stopOnServiceToken && serviceToken) break;
      currentUrl = nextUrl;
      continue;
    }

    // Xiaomi's Auth2/end occasionally responds with HTTP 200 HTML "Xiaomi Account - Tips"
    // on the first GET and returns the 302 + extension-pragma on the immediate second GET.
    if (
      !stopOnServiceToken &&
      !tipsRetried &&
      res.status === 200 &&
      res.text.includes('Xiaomi Account - Tips')
    ) {
      tipsRetried = true;
      continue;
    }

    // If Auth2/end returned ssecurity in extension-pragma with an inline STS URL in the body, follow it.
    if (!stopOnServiceToken && ssecurity && !serviceToken && res.text) {
      const stsMatch = res.text.match(
        /https:\/\/[a-z0-9.-]*(?:hlth\.io\.mi\.com|sts[^\s"'<>]*)[^\s"'<>]*/i,
      );
      if (stsMatch && isAllowedXiaomiHost(stsMatch[0]) && stsMatch[0] !== currentUrl) {
        currentUrl = stsMatch[0];
        continue;
      }
    }

    if (serviceToken) break;
    break;
  }

  return { serviceToken, ssecurity, region, cUserId, userId, passToken, finalUrl: currentUrl };
}

export async function fetchMetaLoginData(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  deviceId: string,
): Promise<{ sign: string; qs: string; callback: string }> {
  jar.set('deviceId', deviceId, '.xiaomi.com');
  const url = `${ACCOUNT_DOMAIN}/pass/serviceLogin?sid=${encodeURIComponent(DEFAULT_SID)}&_json=true`;
  const res = await fetchWithJar(transport, jar, url, { method: 'GET' });
  const obj = parsePassportJson(res, 'serviceLogin');
  const sign = String(obj._sign ?? '');
  const qs = String(obj.qs ?? `?sid=${DEFAULT_SID}&_json=true`);
  const callback = String(obj.callback ?? DEFAULT_STS_CALLBACK);
  return { sign, qs, callback };
}

export async function exchangeAuthObject(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  res: MiHttpResponse,
  obj: Record<string, unknown>,
  deviceId: string,
  oldPassToken = '',
  rawText = '',
  throwAuthExpired = false,
): Promise<MiCredentials> {
  const userId = String(obj.userId ?? extractHeaderOrCookie(res, jar, 'userId') ?? '');
  const ssecurity = String(obj.ssecurity ?? '');
  const nonce = extractRawNonce(rawText) || (obj.nonce != null ? String(obj.nonce) : '');
  const location = String(obj.location ?? '');
  const rawHeaderPass = getHeader(res, 'passToken')?.trim() ?? '';
  const headerPass = isValidTokenValue(rawHeaderPass) ? rawHeaderPass : '';
  const rawBodyPass = String(obj.passToken ?? '').trim();
  const bodyPassToken = isValidTokenValue(rawBodyPass) ? rawBodyPass : '';
  const cookiePassToken = jar.find('passToken') ?? '';
  let passToken = headerPass || bodyPassToken || cookiePassToken || oldPassToken;

  const rePassTokenHeader = getHeader(res, 're-pass-token');
  if (oldPassToken && bodyPassToken && bodyPassToken !== oldPassToken && rePassTokenHeader) {
    if (rePassTokenHeader.trim().toUpperCase() !== md5HexUpper(oldPassToken)) {
      passToken = oldPassToken;
    }
  }

  if (!location || !ssecurity) {
    const msg = 'Xiaomi login did not return STS location/ssecurity.';
    throw throwAuthExpired ? new MiAuthExpiredError(msg) : new Error(msg);
  }

  let stsUrl = absAccountUrl(location);
  if (nonce && !stsUrl.includes('clientSign=')) {
    const sign = encodeURIComponent(computeClientSign(nonce, ssecurity));
    const sep = stsUrl.includes('?') ? '&' : '?';
    stsUrl = `${stsUrl}${sep}clientSign=${sign}&_userIdNeedEncrypt=true`;
  }

  // Use a dedicated fresh cookie jar for the STS exchange so account.xiaomi.com
  // cookies never masquerade as a miothealth serviceToken.
  const stsJar = new SimpleCookieJar();
  stsJar.set('deviceId', deviceId, '.xiaomi.com');
  const sts = await followStsRedirects(transport, stsJar, stsUrl);
  if (!sts.serviceToken) {
    const msg = 'Failed to obtain serviceToken from Xiaomi STS redirect.';
    throw throwAuthExpired ? new MiAuthExpiredError(msg) : new Error(msg);
  }

  const cUserId =
    (typeof obj.cUserId === 'string' && obj.cUserId.trim()) ||
    (typeof obj.encryptedUserId === 'string' && obj.encryptedUserId.trim()) ||
    sts.cUserId ||
    '';

  return {
    userId: userId || sts.userId,
    ssecurity,
    serviceToken: sts.serviceToken,
    passToken: passToken || sts.passToken,
    deviceId,
    region: normalizeMiRegion(sts.region),
    cUserId,
  };
}

/**
 * Refreshes short-lived serviceToken + ssecurity using the long-lived passToken.
 */
export async function refreshSession(
  current: MiCredentials,
  transport: MiHttpTransport = fetchHttpTransport,
): Promise<MiCredentials> {
  if (!current.passToken || !current.userId) {
    throw new MiAuthExpiredError('Cannot refresh Mi session without passToken and userId.');
  }

  const deviceId = current.deviceId?.trim() || generateDeviceId();
  const jar = new SimpleCookieJar();
  jar.set('deviceId', deviceId, '.xiaomi.com');
  jar.set('userId', current.userId, '.xiaomi.com');
  jar.set('passToken', current.passToken, '.xiaomi.com');

  const params = new URLSearchParams({
    sid: DEFAULT_SID,
    _json: 'true',
    callback: DEFAULT_STS_CALLBACK,
    d: deviceId,
  });
  const res = await fetchWithJar(
    transport,
    jar,
    `${ACCOUNT_DOMAIN}/pass/serviceLogin?${params.toString()}`,
    { method: 'GET' },
  );
  const rawText = stripXiaomiJsonPrefix(res.text);
  const obj = parsePassportJson(res, 'refreshSession serviceLogin');
  const code = Number(obj.code ?? -1);

  if (code !== 0 || !obj.location || !obj.ssecurity) {
    throw new MiAuthExpiredError(
      `Mi session refresh rejected (code ${code}). Please sign in again.`,
    );
  }

  const refreshed = await exchangeAuthObject(
    transport,
    jar,
    res,
    obj,
    deviceId,
    current.passToken,
    rawText,
    true,
  );
  return {
    ...refreshed,
    region: current.region || refreshed.region,
    cUserId: refreshed.cUserId || current.cUserId,
  };
}
