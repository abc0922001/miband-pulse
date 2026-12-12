import {
  bytesToBase64,
  computeClientSign,
  generateDeviceId,
  md5HexUpper,
} from './crypto.js';
import {
  fetchHttpTransport,
  MiHttpRequest,
  MiHttpResponse,
  MiHttpTransport,
  splitSetCookieHeaders,
} from './http.js';
import {
  ALL_MI_REGIONS,
  MiCredentials,
  normalizeMiRegion,
} from './types.js';
import { MiAuthExpiredError, MiDataClient } from './client.js';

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

function normalizeCookieDomain(domain: string): string {
  const d = domain.trim().toLowerCase();
  return d.startsWith('.') ? d.slice(1) : d;
}

function isValidTokenValue(val?: string | null): boolean {
  const trimmed = (val ?? '').trim();
  return trimmed.length > 0 && trimmed.toUpperCase() !== 'EXPIRED';
}

function parsePassportJson(res: MiHttpResponse, context: string): Record<string, unknown> {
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

export class SimpleCookieJar {
  private readonly cookies = new Map<
    string,
    { name: string; value: string; domain: string; hostOnly: boolean; seq: number }
  >();
  private nextSeq = 1;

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

      let domain = normalizeCookieDomain(requestHost);
      let hostOnly = true;
      let expired = cleanValue === '' || cleanValue.toUpperCase() === 'EXPIRED';

      for (const attr of parts.slice(1)) {
        const lower = attr.toLowerCase();
        if (lower.startsWith('domain=')) {
          const specified = normalizeCookieDomain(attr.slice(7));
          if (specified) {
            domain = specified;
            hostOnly = false;
          }
        } else if (lower.startsWith('max-age=')) {
          const maxAge = Number(attr.slice(8).trim());
          if (Number.isFinite(maxAge) && maxAge <= 0) expired = true;
        } else if (lower.startsWith('expires=')) {
          const expMs = Date.parse(attr.slice(8).trim());
          if (Number.isFinite(expMs) && expMs <= Date.now()) expired = true;
        }
      }

      if (expired) {
        this.delete(name, domain, hostOnly);
      } else {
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

  find(name: string): string | undefined {
    let best: { value: string; seq: number } | null = null;
    for (const entry of this.cookies.values()) {
      if (entry.name === name && isValidTokenValue(entry.value)) {
        if (!best || entry.seq > best.seq) {
          best = { value: entry.value, seq: entry.seq };
        }
      }
    }
    return best?.value;
  }

  findServiceToken(sid = DEFAULT_SID): string | undefined {
    return this.find(`${sid}_serviceToken`) ?? this.find('serviceToken');
  }
}

function getHeader(res: MiHttpResponse, name: string): string | undefined {
  return res.headers[name.toLowerCase()];
}

function extractHeaderOrCookie(res: MiHttpResponse, jar: SimpleCookieJar, name: string): string {
  const hdr = getHeader(res, name)?.trim();
  if (isValidTokenValue(hdr)) return hdr!;
  return jar.find(name) || '';
}

async function fetchWithJar(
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

function extractRegionFromUrl(url: string): string | null {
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

async function followStsRedirects(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  startUrl: string,
  maxHops = 12,
): Promise<{ serviceToken: string; region: string; cUserId: string; userId: string; passToken: string }> {
  let currentUrl = startUrl;
  let region = extractRegionFromUrl(startUrl) ?? '';
  let serviceToken = '';
  let cUserId = '';
  let userId = '';
  let passToken = '';

  for (let hop = 0; hop < maxHops; hop++) {
    const res = await fetchWithJar(transport, jar, currentUrl, { method: 'GET' });
    const detected = extractRegionFromUrl(currentUrl);
    if (detected && !region) region = detected;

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
      const locRegion = extractRegionFromUrl(nextUrl);
      if (locRegion) region = locRegion;
      if (serviceToken) break;
      currentUrl = nextUrl;
      continue;
    }

    if (serviceToken) break;
    break;
  }

  return { serviceToken, region, cUserId, userId, passToken };
}

export interface PendingLoginChallenge {
  type: 'otp' | 'captcha';
  message: string;
  challengeId: string;
  maskedTarget?: string;
  notificationUrl?: string;
  captchaImageBase64?: string;
}

export type PasswordLoginOutcome =
  | { status: 'success'; credentials: MiCredentials }
  | { status: 'challenge'; challenge: PendingLoginChallenge };

interface PendingSession {
  jar: SimpleCookieJar;
  transport: MiHttpTransport;
  email: string;
  passwordHash: string;
  deviceId: string;
  meta: { sign: string; qs: string; callback: string };
  userId?: string;
  notificationUrl?: string;
  verifyPageUrl?: string;
  sessionWarmed?: boolean;
  maskedTarget?: string;
  otpSendCount?: number;
  captchaIck?: string;
  createdAt: number;
}

const MAX_PENDING_SESSIONS = 256;
const pendingSessions = new Map<string, PendingSession>();

function prunePendingSessions(): void {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, session] of pendingSessions.entries()) {
    if (session.createdAt < cutoff) pendingSessions.delete(id);
  }
  while (pendingSessions.size >= MAX_PENDING_SESSIONS) {
    const oldestKey = pendingSessions.keys().next().value;
    if (!oldestKey) break;
    pendingSessions.delete(oldestKey);
  }
}

async function fetchMetaLoginData(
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

async function exchangeAuthObject(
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

  return {
    userId: userId || sts.userId,
    ssecurity,
    serviceToken: sts.serviceToken,
    passToken: passToken || sts.passToken,
    deviceId,
    region: normalizeMiRegion(sts.region),
    cUserId: String(obj.cUserId ?? obj.encryptedUserId ?? sts.cUserId ?? ''),
  };
}

async function warmOtpSession(session: PendingSession, transport: MiHttpTransport): Promise<string> {
  if (!session.notificationUrl) return '';
  if (session.sessionWarmed) return session.maskedTarget ?? '';

  let maskedTarget = session.maskedTarget ?? '';
  let warmedAny = false;
  try {
    await fetchWithJar(transport, session.jar, session.notificationUrl, { method: 'GET' });
    warmedAny = true;
  } catch {
    // continue
  }

  try {
    const u = new URL(session.notificationUrl);
    const context = u.searchParams.get('context') ?? '';
    if (context) {
      await fetchWithJar(
        transport,
        session.jar,
        `${ACCOUNT_DOMAIN}/identity/list?sid=${DEFAULT_SID}&supportedMask=0&_locale=en_US&context=${encodeURIComponent(context)}`,
        { method: 'GET', headers: { Referer: session.notificationUrl } },
      );
      warmedAny = true;
    }
  } catch {
    // continue
  }

  try {
    const maskRes = await fetchWithJar(
      transport,
      session.jar,
      `${ACCOUNT_DOMAIN}/identity/auth/verifyEmail?_flag=8&_json=true`,
      { method: 'GET', headers: { Referer: session.notificationUrl } },
    );
    const maskObj = parsePassportJson(maskRes, 'verifyEmail mask');
    if (maskObj.email) maskedTarget = String(maskObj.email);
    warmedAny = true;
  } catch {
    // continue
  }

  session.verifyPageUrl = session.notificationUrl
    .replace('/identity/authStart', '/identity/verifyEmail')
    .replace('/fe/service/identity/authStart', '/fe/service/identity/verifyEmail');
  session.maskedTarget = maskedTarget;
  if (warmedAny) {
    session.sessionWarmed = true;
  }

  return maskedTarget;
}

export async function sendEmailOtp(
  challengeId: string,
  transportOverride?: MiHttpTransport,
): Promise<{ maskedTarget: string }> {
  prunePendingSessions();
  const session = pendingSessions.get(challengeId);
  if (!session || !session.notificationUrl) {
    throw new Error('Verification session expired. Please sign in again.');
  }
  const transport = transportOverride ?? session.transport;

  const maskedTarget = await warmOtpSession(session, transport);
  const retry = String(session.otpSendCount ?? 0);
  const endpoint = `${ACCOUNT_DOMAIN}/identity/auth/sendEmailTicket?_dc=${Date.now()}`;
  const form = new URLSearchParams({ retry, icode: '', _json: 'true' });
  const res = await fetchWithJar(transport, session.jar, endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: session.verifyPageUrl || session.notificationUrl,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: form.toString(),
  });
  const obj = parsePassportJson(res, 'sendEmailTicket');
  const code = Number(obj.code ?? -1);
  if (code !== 0) {
    const desc = String(obj.desc ?? obj.description ?? `Failed to send OTP (code ${code})`);
    throw new Error(desc);
  }
  session.otpSendCount = (session.otpSendCount ?? 0) + 1;
  return { maskedTarget };
}

async function postLoginStep2(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  userId: string,
  code: string,
  step1Token: string,
  meta: { sign: string; qs: string; callback: string },
  deviceId: string,
): Promise<{ res: MiHttpResponse; obj: Record<string, unknown>; rawText: string }> {
  jar.set('deviceId', deviceId, '.xiaomi.com');
  jar.set('step1Token', step1Token, '.xiaomi.com');
  const form = new URLSearchParams({
    user: userId,
    code,
    _sign: meta.sign,
    qs: meta.qs,
    callback: meta.callback,
    trust: 'true',
    sid: DEFAULT_SID,
    _json: 'true',
    _locale: 'en',
  });
  const res = await fetchWithJar(transport, jar, `${ACCOUNT_DOMAIN}/pass/loginStep2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const rawText = stripXiaomiJsonPrefix(res.text);
  const obj = parsePassportJson(res, 'loginStep2');
  return { res, obj, rawText };
}

export async function verifyEmailOtp(
  challengeId: string,
  otpCode: string,
  transportOverride?: MiHttpTransport,
): Promise<MiCredentials> {
  prunePendingSessions();
  const session = pendingSessions.get(challengeId);
  if (!session || !session.notificationUrl) {
    throw new Error('Verification session expired. Please sign in again.');
  }
  const transport = transportOverride ?? session.transport;

  await warmOtpSession(session, transport);
  const endpoint = `${ACCOUNT_DOMAIN}/identity/auth/verifyEmail?_dc=${Date.now()}`;
  const trimmedCode = otpCode.trim();
  const form = new URLSearchParams({
    _flag: '8',
    ticket: trimmedCode,
    trust: 'true',
    _json: 'true',
  });
  const res = await fetchWithJar(transport, session.jar, endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: session.verifyPageUrl || session.notificationUrl,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: form.toString(),
  });
  const obj = parsePassportJson(res, 'verifyEmail');
  const code = Number(obj.code ?? -1);
  if (code !== 0) {
    const desc = String(obj.desc ?? obj.description ?? `OTP verification failed (code ${code})`);
    throw new Error(desc);
  }

  if (obj.location) {
    try {
      await followStsRedirects(transport, session.jar, absAccountUrl(String(obj.location)));
    } catch {
      // continue
    }
  } else {
    try {
      const context = new URL(session.notificationUrl).searchParams.get('context') ?? '';
      if (context) {
        await fetchWithJar(
          transport,
          session.jar,
          `${ACCOUNT_DOMAIN}/identity/list?sid=${DEFAULT_SID}&supportedMask=0&_locale=en_US&context=${encodeURIComponent(context)}`,
          { method: 'GET', headers: { Referer: session.notificationUrl } },
        );
      }
    } catch {
      // continue
    }
  }

  const inlineUserId = obj.userId ? String(obj.userId) : '';
  const inlinePass = obj.passToken ? String(obj.passToken) : '';
  if (inlineUserId && inlinePass && inlinePass.toUpperCase() !== 'EXPIRED') {
    session.jar.set('userId', inlineUserId, '.xiaomi.com');
    session.jar.set('passToken', inlinePass, '.xiaomi.com');
  }

  const step1Token = extractHeaderOrCookie(res, session.jar, 'step1Token');
  const step2Meta =
    obj._sign && obj.qs && obj.callback
      ? { sign: String(obj._sign), qs: String(obj.qs), callback: String(obj.callback) }
      : null;

  // Attempt 1: Passport loginStep2 trust binding
  if (step1Token && step2Meta) {
    try {
      const { res: step2Res, obj: step2Obj, rawText: step2Raw } = await postLoginStep2(
        transport,
        session.jar,
        inlineUserId || session.userId || session.email,
        trimmedCode,
        step1Token,
        step2Meta,
        session.deviceId,
      );
      if (Number(step2Obj.code ?? -1) === 0 && step2Obj.location && step2Obj.ssecurity) {
        const creds = await exchangeAuthObject(
          transport,
          session.jar,
          step2Res,
          step2Obj,
          session.deviceId,
          '',
          step2Raw,
        );
        pendingSessions.delete(challengeId);
        return creds;
      }
    } catch {
      // fall through
    }
  }

  // Attempt 2: Check /pass/serviceLogin on the trusted cookie jar directly
  session.jar.set('deviceId', session.deviceId, '.xiaomi.com');
  const slUrl =
    `${ACCOUNT_DOMAIN}/pass/serviceLogin?sid=${encodeURIComponent(DEFAULT_SID)}` +
    `&_json=true&callback=${encodeURIComponent(DEFAULT_STS_CALLBACK)}` +
    `&d=${encodeURIComponent(session.deviceId)}`;
  const slRes = await fetchWithJar(transport, session.jar, slUrl, { method: 'GET' });
  const slRaw = stripXiaomiJsonPrefix(slRes.text);
  const slObj = parsePassportJson(slRes, 'post-OTP serviceLogin');

  if (Number(slObj.code ?? -1) === 0 && slObj.location && slObj.ssecurity) {
    const creds = await exchangeAuthObject(transport, session.jar, slRes, slObj, session.deviceId, '', slRaw);
    pendingSessions.delete(challengeId);
    return creds;
  }

  // Attempt 3: Re-authenticate via /pass/serviceLoginAuth2 using fresh triplet from slObj
  const freshMeta = {
    sign: String(slObj._sign ?? ''),
    qs: String(slObj.qs ?? `?sid=${DEFAULT_SID}&_json=true`),
    callback: String(slObj.callback ?? DEFAULT_STS_CALLBACK),
  };
  const authForm = new URLSearchParams({
    sid: DEFAULT_SID,
    hash: session.passwordHash,
    callback: freshMeta.callback,
    qs: freshMeta.qs,
    user: session.email,
    _json: 'true',
    _locale: 'en',
  });
  if (freshMeta.sign) authForm.set('_sign', freshMeta.sign);

  const authRes = await fetchWithJar(transport, session.jar, `${ACCOUNT_DOMAIN}/pass/serviceLoginAuth2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: authForm.toString(),
  });
  const authRaw = stripXiaomiJsonPrefix(authRes.text);
  const authObj = parsePassportJson(authRes, 'post-OTP serviceLoginAuth2');
  const authCode = Number(authObj.code ?? -1);

  if (authCode === 0 && authObj.location && authObj.ssecurity) {
    const creds = await exchangeAuthObject(transport, session.jar, authRes, authObj, session.deviceId, '', authRaw);
    pendingSessions.delete(challengeId);
    return creds;
  }

  // Attempt 4: If a valid passToken cookie is present, refresh directly
  const passToken = session.jar.find('passToken');
  const userId = inlineUserId || session.jar.find('userId') || session.userId || '';
  if (passToken && userId) {
    const creds = await refreshSession(
      {
        userId,
        ssecurity: '',
        serviceToken: '',
        passToken,
        deviceId: session.deviceId,
        region: '',
      },
      transport,
    );
    pendingSessions.delete(challengeId);
    return creds;
  }

  pendingSessions.delete(challengeId);
  throw new Error(
    `OTP verified, but final login returned code ${authCode} (${String(authObj.desc ?? authObj.description ?? '')}). Please try signing in again.`,
  );
}

/**
 * Email/phone + password login directly to Xiaomi Passport (with Captcha & Email OTP support).
 */
export async function loginWithPassword(
  email: string,
  password: string,
  existingDeviceId?: string,
  captcha?: { challengeId: string; code: string },
  transport?: MiHttpTransport,
): Promise<PasswordLoginOutcome> {
  prunePendingSessions();

  let jar: SimpleCookieJar;
  let deviceId: string;
  let meta: { sign: string; qs: string; callback: string };
  let effectiveEmail = email.trim();
  let effectivePasswordHash = md5HexUpper(password);
  let activeTransport: MiHttpTransport = transport ?? fetchHttpTransport;

  if (captcha) {
    const prev = pendingSessions.get(captcha.challengeId);
    if (!prev) {
      throw new Error('Captcha session expired. Please try signing in again.');
    }
    jar = prev.jar;
    deviceId = prev.deviceId;
    meta = prev.meta;
    effectiveEmail = prev.email;
    effectivePasswordHash = prev.passwordHash;
    activeTransport = transport ?? prev.transport ?? fetchHttpTransport;
    if (prev.captchaIck) {
      jar.set('ick', prev.captchaIck, '.xiaomi.com');
    }
    pendingSessions.delete(captcha.challengeId);
  } else {
    jar = new SimpleCookieJar();
    deviceId = existingDeviceId?.trim() || generateDeviceId();
    meta = await fetchMetaLoginData(activeTransport, jar, deviceId);
  }

  const form = new URLSearchParams({
    sid: DEFAULT_SID,
    hash: effectivePasswordHash,
    callback: meta.callback,
    qs: meta.qs,
    user: effectiveEmail,
    _json: 'true',
    _locale: 'en',
  });
  if (meta.sign) form.set('_sign', meta.sign);
  if (captcha?.code) form.set('captCode', captcha.code.trim());

  const res = await fetchWithJar(activeTransport, jar, `${ACCOUNT_DOMAIN}/pass/serviceLoginAuth2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const rawAuthText = stripXiaomiJsonPrefix(res.text);
  const obj = parsePassportJson(res, 'serviceLoginAuth2');
  const code = Number(obj.code ?? -1);

  if (code === 0 && obj.location && obj.ssecurity) {
    const credentials = await exchangeAuthObject(
      activeTransport,
      jar,
      res,
      obj,
      deviceId,
      '',
      rawAuthText,
    );
    return { status: 'success', credentials };
  }

  // Captcha required (87001)
  if (obj.captchaUrl) {
    const capUrl = absAccountUrl(String(obj.captchaUrl));
    const imgRes = await fetchWithJar(activeTransport, jar, capUrl, {
      method: 'GET',
      responseType: 'bytes',
    });
    const imgBytes = imgRes.bytes ?? new Uint8Array(0);
    const captchaIck = getHeader(imgRes, 'ick') ?? jar.find('ick');
    const challengeId = generateDeviceId();
    prunePendingSessions();
    pendingSessions.set(challengeId, {
      jar,
      transport: activeTransport,
      email: effectiveEmail,
      passwordHash: effectivePasswordHash,
      deviceId,
      meta,
      captchaIck,
      createdAt: Date.now(),
    });
    return {
      status: 'challenge',
      challenge: {
        type: 'captcha',
        challengeId,
        message: 'Xiaomi requires a captcha verification.',
        captchaImageBase64: `data:image/jpeg;base64,${bytesToBase64(imgBytes)}`,
      },
    };
  }

  // 2FA / Email OTP verification required
  if (obj.notificationUrl) {
    const challengeId = generateDeviceId();
    prunePendingSessions();
    const pending: PendingSession = {
      jar,
      transport: activeTransport,
      email: effectiveEmail,
      passwordHash: effectivePasswordHash,
      deviceId,
      meta,
      userId: obj.userId ? String(obj.userId) : undefined,
      notificationUrl: absAccountUrl(String(obj.notificationUrl)),
      createdAt: Date.now(),
    };
    pendingSessions.set(challengeId, pending);

    let maskedTarget = '';
    let otpSentNote = '';
    try {
      const sent = await sendEmailOtp(challengeId, activeTransport);
      maskedTarget = sent.maskedTarget;
      otpSentNote = maskedTarget
        ? `Verification code sent to ${maskedTarget}. Enter the 6-digit code below.`
        : 'Verification code sent to your Mi account email. Enter the 6-digit code below.';
    } catch (err) {
      otpSentNote = `Could not auto-send email code (${(err as Error).message}). You can click Resend or open the Xiaomi verification link.`;
    }

    return {
      status: 'challenge',
      challenge: {
        type: 'otp',
        challengeId,
        maskedTarget,
        notificationUrl: pending.notificationUrl,
        message: otpSentNote,
      },
    };
  }

  const desc = String(obj.desc ?? obj.description ?? `Xiaomi login failed (code ${code})`);
  throw new Error(desc);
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
    throw new MiAuthExpiredError(`Mi session refresh rejected (code ${code}). Please sign in again.`);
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
  };
}

const REGION_PROBE_TIMEOUT_MS = 5_000;
const REGION_FRESH_WINDOW_SEC = 7 * 24 * 60 * 60;
const REGION_FRESH_GRACE_MS = 1_000;

export interface DiscoverRegionOptions {
  /** Override current unix timestamp (seconds) for deterministic testing. */
  nowSec?: number;
  /** Grace window (ms) after first fresh shard hit to let other fast shards finish. */
  freshGraceMs?: number;
  /** Per-shard HTTP timeout (ms). */
  timeoutMs?: number;
}

async function probeRegionShard(
  credentials: MiCredentials,
  region: string,
  transport: MiHttpTransport,
  timeoutMs: number,
): Promise<{ region: string; reachable: boolean; maxTime: number }> {
  try {
    const client = new MiDataClient({ ...credentials, region }, transport, timeoutMs);
    const latest = await client.fetchLatest(['sleep', 'heart_rate', 'steps'], 3);
    const maxTime = latest.reduce((acc, row) => Math.max(acc, row.time || 0), 0);
    return { region, reachable: true, maxTime };
  } catch {
    return { region, reachable: false, maxTime: 0 };
  }
}

/**
 * Probes all Mi regional shards in parallel to find which server holds the user's
 * most recent health data.
 *
 * Importantly, Xiaomi Passport login often returns `cn` as the account registration
 * hint even for Taiwan/global users whose active Mi Fitness shard is `sg` (and whose
 * `cn` shard may still contain stale legacy records). Probing all shards in parallel
 * with a short per-shard timeout and a brief grace window after a fresh hit ensures we
 * always pick the shard with the newest data without stalling on unreachable shards.
 */
export async function discoverRegion(
  credentials: MiCredentials,
  transport: MiHttpTransport = fetchHttpTransport,
  options: DiscoverRegionOptions = {},
): Promise<string> {
  const loginRegion = normalizeMiRegion(credentials.region);
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const freshCutoff = nowSec - REGION_FRESH_WINDOW_SEC;
  const freshGraceMs = options.freshGraceMs ?? REGION_FRESH_GRACE_MS;
  const timeoutMs = options.timeoutMs ?? REGION_PROBE_TIMEOUT_MS;

  const results = await new Promise<Array<{ region: string; reachable: boolean; maxTime: number }>>(
    (resolve) => {
      const collected: Array<{ region: string; reachable: boolean; maxTime: number }> = [];
      let settled = false;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (graceTimer) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        resolve(collected);
      };

      for (const region of ALL_MI_REGIONS) {
        void probeRegionShard(credentials, region, transport, timeoutMs).then((res) => {
          if (settled) return;
          collected.push(res);

          if (collected.length === ALL_MI_REGIONS.length) {
            finish();
            return;
          }

          if (res.reachable && res.maxTime >= freshCutoff && !graceTimer) {
            graceTimer = setTimeout(finish, freshGraceMs);
          }
        });
      }
    },
  );

  const withData = results.filter((r) => r.reachable && r.maxTime > 0);
  if (withData.length > 0) {
    withData.sort((a, b) => b.maxTime - a.maxTime);
    return withData[0].region;
  }

  // Never migrate to an arbitrary empty reachable shard when the active shard transiently timed out.
  return loginRegion;
}
