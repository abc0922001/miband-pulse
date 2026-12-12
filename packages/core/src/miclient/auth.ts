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

function isAllowedXiaomiHost(url: string): boolean {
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

async function fetchFollowingRedirects(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  startUrl: string,
  maxHops = 6,
): Promise<{ res: MiHttpResponse; finalUrl: string }> {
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

async function followStsRedirects(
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
      const stsMatch = res.text.match(/https:\/\/[a-z0-9.-]*(?:hlth\.io\.mi\.com|sts[^\s"'<>]*)[^\s"'<>]*/i);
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

export type OtpChannel = 'email' | 'phone';
type OtpFlag = 4 | 8;

function flagToChannel(flag: OtpFlag): OtpChannel {
  return flag === 4 ? 'phone' : 'email';
}

function channelToFlag(channel: OtpChannel): OtpFlag {
  return channel === 'phone' ? 4 : 8;
}

function flagApiSuffix(flag: OtpFlag): 'Phone' | 'Email' {
  return flag === 4 ? 'Phone' : 'Email';
}

export interface PendingLoginChallenge {
  type: 'otp' | 'captcha';
  message: string;
  challengeId: string;
  channel?: OtpChannel;
  availableChannels?: OtpChannel[];
  maskedTarget?: string;
  notificationUrl?: string;
  captchaImageBase64?: string;
  /** True when Xiaomi requires solving an image captcha before dispatching the OTP code (code 87001). */
  otpSendNeedsCaptcha?: boolean;
}

export interface SendOtpOptions {
  channel?: OtpChannel;
  captchaCode?: string;
  /** When true (initial login auto-send), fall back to another available channel on failure or captcha. */
  allowChannelFallback?: boolean;
}

export interface SendOtpResult {
  channel: OtpChannel;
  availableChannels: OtpChannel[];
  maskedTarget: string;
  sent: boolean;
  captchaImageBase64?: string;
  otpSendNeedsCaptcha?: boolean;
  message?: string;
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
  finalNotificationUrl?: string;
  identityContext?: string;
  verifyPageUrl?: string;
  sessionWarmed?: boolean;
  availableFlags?: OtpFlag[];
  activeFlag?: OtpFlag;
  channelTargets?: Partial<Record<OtpFlag, string>>;
  maskedTarget?: string;
  ticketSent?: boolean;
  otpSendCount?: number;
  otpCaptchaIck?: string;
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

function looksLikePhoneIdentifier(identifier: string): boolean {
  const trimmed = identifier.trim();
  return !trimmed.includes('@') && /^\+?[\d][\d\s-]{6,18}$/.test(trimmed);
}

function isSecuritySetupInterstitialUrl(url: string): boolean {
  return /\/(?:fe\/service\/setEmail|pass2\/userinfo\/start|identity\/set\/security\/info)/i.test(
    url,
  );
}

function parseSupportedOtpFlags(
  listObj: Record<string, unknown> | null,
  notificationUrl: string,
  loginIdentifier = '',
): OtpFlag[] {
  const ordered: OtpFlag[] = [];
  const pushUnique = (val: unknown) => {
    const n = Number(val);
    if ((n === 4 || n === 8) && !ordered.includes(n)) {
      ordered.push(n);
    }
  };

  if (listObj) {
    // Xiaomi's `/identity/list` returns `{ flag: 4|8, option?: 4|8, options: [4, 8] }`.
    // Put Xiaomi's preferred `flag` first, then any additional supported channels from `options`/`option`.
    pushUnique(listObj.flag);
    pushUnique(listObj.option);
    if (Array.isArray(listObj.options)) {
      for (const opt of listObj.options) {
        pushUnique(opt);
      }
    }
  }

  if (ordered.length > 0) return ordered;

  // Fallback when `/identity/list` returned empty options (e.g. phone-login bind check):
  // check URL hint or phone-shaped login identifier so SMS is tried first.
  try {
    const u = new URL(notificationUrl);
    const hint = u.searchParams.get('flag') ?? u.searchParams.get('_flag');
    if (hint === '4') return [4, 8];
  } catch {
    // ignore malformed URL
  }
  if (looksLikePhoneIdentifier(loginIdentifier)) {
    return [4, 8];
  }
  return [8, 4];
}

function buildVerifyPageUrl(notificationUrl: string, flag: OtpFlag): string {
  const suffix = flagApiSuffix(flag);
  return notificationUrl
    .replace('/identity/authStart', `/identity/verify${suffix}`)
    .replace('/fe/service/identity/authStart', `/fe/service/identity/verify${suffix}`);
}

async function warmOtpSession(session: PendingSession, transport: MiHttpTransport): Promise<void> {
  if (!session.notificationUrl) return;
  // Never re-run `/identity/list` after the identity_session cookie is established;
  // re-requesting `/identity/list` rotates `identity_session` and invalidates any sent OTP.
  if (session.sessionWarmed) return;

  let finalNotificationUrl = session.notificationUrl;
  let warmedAny = false;
  try {
    const started = await fetchFollowingRedirects(transport, session.jar, session.notificationUrl, 6);
    finalNotificationUrl = started.finalUrl || session.notificationUrl;
    warmedAny = true;
  } catch {
    // continue
  }
  session.finalNotificationUrl = finalNotificationUrl;

  let listObj: Record<string, unknown> | null = null;
  try {
    const listUrlObj = new URL(finalNotificationUrl);
    listUrlObj.pathname = '/identity/list';
    if (!listUrlObj.searchParams.has('sid')) listUrlObj.searchParams.set('sid', DEFAULT_SID);
    if (!listUrlObj.searchParams.has('_locale')) listUrlObj.searchParams.set('_locale', 'en_US');
    session.identityContext = listUrlObj.searchParams.get('context') ?? '';

    const listRes = await fetchWithJar(transport, session.jar, listUrlObj.toString(), {
      method: 'GET',
      headers: { Referer: finalNotificationUrl },
    });
    warmedAny = true;
    try {
      listObj = parsePassportJson(listRes, 'identity/list');
    } catch {
      listObj = null;
    }
  } catch {
    try {
      session.identityContext = new URL(finalNotificationUrl).searchParams.get('context') ?? '';
    } catch {
      session.identityContext = '';
    }
  }

  const flags = parseSupportedOtpFlags(listObj, finalNotificationUrl, session.email);
  session.availableFlags = flags;
  if (!session.activeFlag || !flags.includes(session.activeFlag)) {
    session.activeFlag = flags[0];
  }
  session.channelTargets = session.channelTargets ?? {};
  if (warmedAny) {
    session.sessionWarmed = true;
  }
}

async function probeOtpChannel(
  session: PendingSession,
  transport: MiHttpTransport,
  flag: OtpFlag,
): Promise<{ ok: boolean; maskedTarget: string; unavailable?: boolean; code?: number; desc?: string }> {
  const suffix = flagApiSuffix(flag);
  const referer = session.finalNotificationUrl || session.notificationUrl || ACCOUNT_DOMAIN;
  try {
    const probeRes = await fetchWithJar(
      transport,
      session.jar,
      `${ACCOUNT_DOMAIN}/identity/auth/verify${suffix}?_flag=${flag}&_json=true`,
      { method: 'GET', headers: { Referer: referer } },
    );
    const probeObj = parsePassportJson(probeRes, `verify${suffix} probe`);
    const hasCode = probeObj.code !== undefined && probeObj.code !== null;
    const code = hasCode ? Number(probeObj.code) : 0;
    const rawTarget =
      flag === 4
        ? (probeObj.maskedPhone ?? probeObj.phone)
        : (probeObj.maskedEmail ?? probeObj.email);
    const maskedTarget = rawTarget ? String(rawTarget) : session.channelTargets?.[flag] ?? '';
    if (maskedTarget) {
      session.channelTargets = { ...(session.channelTargets ?? {}), [flag]: maskedTarget };
    }
    if (hasCode && code !== 0) {
      return {
        ok: false,
        maskedTarget,
        unavailable: true,
        code,
        desc: String(probeObj.desc ?? probeObj.description ?? `Verification channel unavailable (code ${code})`),
      };
    }
    session.verifyPageUrl = buildVerifyPageUrl(referer, flag);
    return { ok: true, maskedTarget };
  } catch {
    session.verifyPageUrl = buildVerifyPageUrl(referer, flag);
    return { ok: true, maskedTarget: session.channelTargets?.[flag] ?? '' };
  }
}

async function sendOtpTicketForFlag(
  session: PendingSession,
  transport: MiHttpTransport,
  flag: OtpFlag,
  captchaCode?: string,
): Promise<
  | { ok: true; flag: OtpFlag; maskedTarget: string }
  | { ok: false; needsCaptcha: true; flag: OtpFlag; maskedTarget: string; captchaImageBase64: string }
  | { ok: false; needsCaptcha?: false; unavailable?: boolean; flag: OtpFlag; code: number; desc: string }
> {
  const probe = await probeOtpChannel(session, transport, flag);
  if (!probe.ok) {
    return {
      ok: false,
      unavailable: probe.unavailable,
      flag,
      code: probe.code ?? -1,
      desc: probe.desc ?? 'Verification channel unavailable.',
    };
  }

  const suffix = flagApiSuffix(flag);
  const retry = String(session.otpSendCount ?? 0);
  const sendParams = new URLSearchParams({ _dc: String(Date.now()) });
  if (session.identityContext) {
    sendParams.set('sid', DEFAULT_SID);
    sendParams.set('context', session.identityContext);
    sendParams.set('mask', '0');
    sendParams.set('_locale', 'en_US');
  }
  const endpoint = `${ACCOUNT_DOMAIN}/identity/auth/send${suffix}Ticket?${sendParams.toString()}`;

  if (captchaCode?.trim() && session.otpCaptchaIck) {
    session.jar.setOverride('ick', session.otpCaptchaIck, '.xiaomi.com');
  }
  const ick = session.jar.find('ick') ?? '';
  const form = new URLSearchParams({
    _flag: String(flag),
    retry,
    icode: captchaCode?.trim() ?? '',
    _json: 'true',
  });
  if (ick) form.set('ick', ick);

  const referer = session.verifyPageUrl || session.finalNotificationUrl || session.notificationUrl || ACCOUNT_DOMAIN;
  const res = await fetchWithJar(transport, session.jar, endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: referer,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: form.toString(),
  });
  const obj = parsePassportJson(res, `send${suffix}Ticket`);
  const code = Number(obj.code ?? -1);

  if (code === 0) {
    session.otpSendCount = (session.otpSendCount ?? 0) + 1;
    session.activeFlag = flag;
    session.ticketSent = true;
    session.maskedTarget = probe.maskedTarget;
    session.otpCaptchaIck = undefined;
    return { ok: true, flag, maskedTarget: probe.maskedTarget };
  }

  // Xiaomi frequently asks for a graphic captcha (code 87001) before sending SMS/resend tickets.
  if (code === 87001 && obj.captchaUrl) {
    const capUrl = absAccountUrl(String(obj.captchaUrl));
    const imgRes = await fetchWithJar(transport, session.jar, capUrl, {
      method: 'GET',
      responseType: 'bytes',
      headers: { Referer: referer },
    });
    const imgBytes = imgRes.bytes ?? new Uint8Array(0);
    session.otpCaptchaIck = getHeader(imgRes, 'ick') ?? session.jar.find('ick');
    session.activeFlag = flag;
    session.maskedTarget = probe.maskedTarget;
    return {
      ok: false,
      needsCaptcha: true,
      flag,
      maskedTarget: probe.maskedTarget,
      captchaImageBase64: `data:image/jpeg;base64,${bytesToBase64(imgBytes)}`,
    };
  }

  session.otpCaptchaIck = undefined;
  const desc = String(obj.desc ?? obj.description ?? `Failed to send OTP (code ${code})`);
  return { ok: false, flag, code, desc };
}

function formatOtpSentMessage(channel: OtpChannel, maskedTarget: string): string {
  if (channel === 'phone') {
    return maskedTarget
      ? `SMS verification code sent to ${maskedTarget}. Enter the 6-digit code below.`
      : 'SMS verification code sent to your Mi account phone. Enter the 6-digit code below.';
  }
  return maskedTarget
    ? `Verification code sent to ${maskedTarget}. Enter the 6-digit code below.`
    : 'Verification code sent to your Mi account email. Enter the 6-digit code below.';
}

function formatOtpCaptchaMessage(channel: OtpChannel, maskedTarget: string): string {
  const channelName = channel === 'phone' ? 'SMS' : 'email';
  return maskedTarget
    ? `Enter the captcha below to send the ${channelName} code to ${maskedTarget}.`
    : `Enter the captcha below to send the ${channelName} verification code.`;
}

export async function sendEmailOtp(
  challengeId: string,
  transportOverride?: MiHttpTransport,
  options: SendOtpOptions = {},
): Promise<SendOtpResult> {
  prunePendingSessions();
  const session = pendingSessions.get(challengeId);
  if (!session || !session.notificationUrl) {
    throw new Error('Verification session expired. Please sign in again.');
  }
  const transport = transportOverride ?? session.transport;

  await warmOtpSession(session, transport);
  const availableFlags: OtpFlag[] =
    session.availableFlags && session.availableFlags.length > 0 ? [...session.availableFlags] : [8, 4];

  let candidates: OtpFlag[];
  if (options.channel) {
    candidates = [channelToFlag(options.channel)];
  } else if (options.allowChannelFallback) {
    candidates = availableFlags;
  } else {
    candidates = [session.activeFlag ?? availableFlags[0]];
  }

  let captchaFallback: {
    flag: OtpFlag;
    maskedTarget: string;
    captchaImageBase64: string;
  } | null = null;
  let lastError = 'Failed to send verification code.';

  for (const flag of candidates) {
    const attempt = await sendOtpTicketForFlag(session, transport, flag, options.captchaCode);
    if (attempt.ok) {
      const remainingFlags = session.availableFlags ?? availableFlags;
      const availableChannels = remainingFlags.map(flagToChannel);
      const channel = flagToChannel(flag);
      return {
        channel,
        availableChannels,
        maskedTarget: attempt.maskedTarget,
        sent: true,
        message: formatOtpSentMessage(channel, attempt.maskedTarget),
      };
    }

    if (attempt.needsCaptcha) {
      // Save the first captcha challenge; if auto-sending with a second channel available,
      // try the other channel first in case it can send without captcha.
      if (!captchaFallback) {
        captchaFallback = {
          flag: attempt.flag,
          maskedTarget: attempt.maskedTarget,
          captchaImageBase64: attempt.captchaImageBase64,
        };
      }
      if (!options.allowChannelFallback) {
        break;
      }
      continue;
    }

    lastError = attempt.desc;
    const channelUnusable = attempt.unavailable || attempt.code === 66108;
    if (channelUnusable && session.availableFlags && session.availableFlags.length > 1) {
      session.availableFlags = session.availableFlags.filter((f) => f !== flag);
    }
  }

  if (captchaFallback) {
    session.activeFlag = captchaFallback.flag;
    session.maskedTarget = captchaFallback.maskedTarget;
    const remainingFlags = session.availableFlags ?? availableFlags;
    const availableChannels = remainingFlags.map(flagToChannel);
    const channel = flagToChannel(captchaFallback.flag);
    return {
      channel,
      availableChannels,
      maskedTarget: captchaFallback.maskedTarget,
      sent: false,
      captchaImageBase64: captchaFallback.captchaImageBase64,
      otpSendNeedsCaptcha: true,
      message: formatOtpCaptchaMessage(channel, captchaFallback.maskedTarget),
    };
  }

  throw new Error(lastError);
}

/** Alias for `sendEmailOtp` supporting both Email and Phone SMS verification channels. */
export const sendOtp = sendEmailOtp;

async function postLoginStep2(
  transport: MiHttpTransport,
  jar: SimpleCookieJar,
  userId: string,
  code: string,
  step1Token: string,
  meta: { sign: string; qs: string; callback: string },
  deviceId: string,
): Promise<{ res: MiHttpResponse; obj: Record<string, unknown>; rawText: string }> {
  jar.setOverride('deviceId', deviceId, '.xiaomi.com');
  jar.setOverride('step1Token', step1Token, '.xiaomi.com');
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

function formatVerifyOtpError(code: number, obj: Record<string, unknown>): string {
  const rawDesc =
    (typeof obj.desc === 'string' && obj.desc.trim()) ||
    (typeof obj.description === 'string' && obj.description.trim()) ||
    '';
  if (code === 70014) {
    return rawDesc
      ? `${rawDesc} (code 70014)`
      : 'Incorrect or expired verification code (code 70014). Please check the code or click Resend.';
  }
  if (code === 2) {
    return rawDesc
      ? `${rawDesc} (code 2)`
      : 'Verification code rejected or session expired (code 2). Please click Resend to request a new code, or cancel and sign in again.';
  }
  if (code === 87001) {
    return rawDesc
      ? `${rawDesc} (code 87001)`
      : 'Additional captcha verification required (code 87001). Please click Resend.';
  }
  return rawDesc || `OTP verification failed (code ${code})`;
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
  if (!session.ticketSent) {
    throw new Error(
      'No verification code has been sent for this session yet. Please click Resend (or complete the captcha to send a code) first.',
    );
  }

  const flag: OtpFlag = session.activeFlag ?? session.availableFlags?.[0] ?? 8;
  const suffix = flagApiSuffix(flag);
  const verifyParams = new URLSearchParams({ _dc: String(Date.now()) });
  if (session.identityContext) {
    verifyParams.set('_flag', String(flag));
    verifyParams.set('_json', 'true');
    verifyParams.set('sid', DEFAULT_SID);
    verifyParams.set('context', session.identityContext);
    verifyParams.set('mask', '0');
    verifyParams.set('_locale', 'en_US');
  }
  const endpoint = `${ACCOUNT_DOMAIN}/identity/auth/verify${suffix}?${verifyParams.toString()}`;
  const trimmedCode = otpCode.trim();
  const ick = session.jar.find('ick') ?? '';
  const form = new URLSearchParams({
    _flag: String(flag),
    ticket: trimmedCode,
    trust: 'true',
    _json: 'true',
  });
  if (ick) form.set('ick', ick);

  const referer = session.verifyPageUrl || session.finalNotificationUrl || session.notificationUrl;
  const res = await fetchWithJar(transport, session.jar, endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: referer,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: form.toString(),
  });
  const obj = parsePassportJson(res, `verify${suffix}`);
  const code = Number(obj.code ?? -1);
  if (code !== 0) {
    throw new Error(formatVerifyOtpError(code, obj));
  }

  let finishSts: {
    serviceToken: string;
    ssecurity: string;
    region: string;
    cUserId: string;
    userId: string;
    passToken: string;
    finalUrl: string;
  } | null = null;

  const finishUrl = obj.location
    ? absAccountUrl(String(obj.location))
    : session.identityContext
      ? `${ACCOUNT_DOMAIN}/identity/result/check?sid=${encodeURIComponent(DEFAULT_SID)}&context=${encodeURIComponent(session.identityContext)}&_locale=en_US`
      : '';

  if (finishUrl) {
    try {
      finishSts = await followStsRedirects(transport, session.jar, finishUrl, 12, false);
    } catch {
      // continue to fallback attempts
    }
  }

  const inlineUserId = obj.userId ? String(obj.userId) : '';
  const inlinePass = obj.passToken ? String(obj.passToken) : '';
  if (inlineUserId && inlinePass && inlinePass.toUpperCase() !== 'EXPIRED') {
    session.jar.setOverride('userId', inlineUserId, '.xiaomi.com');
    session.jar.setOverride('passToken', inlinePass, '.xiaomi.com');
  }

  // Attempt 0: Direct Auth2/end capture (`extension-pragma` ssecurity + STS serviceToken)
  if (finishSts?.ssecurity && finishSts.serviceToken) {
    const resolvedUserId =
      finishSts.userId || inlineUserId || session.jar.find('userId') || session.userId || '';
    const resolvedPassToken = finishSts.passToken || inlinePass || session.jar.find('passToken') || '';
    const resolvedCUserId = finishSts.cUserId || session.jar.find('cUserId') || '';
    pendingSessions.delete(challengeId);
    return {
      userId: resolvedUserId,
      ssecurity: finishSts.ssecurity,
      serviceToken: finishSts.serviceToken,
      passToken: resolvedPassToken,
      deviceId: session.deviceId,
      region: normalizeMiRegion(finishSts.region),
      cUserId: resolvedCUserId,
    };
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
  session.jar.setOverride('deviceId', session.deviceId, '.xiaomi.com');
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
  if (
    isSecuritySetupInterstitialUrl(finishUrl) ||
    (finishSts?.finalUrl && isSecuritySetupInterstitialUrl(finishSts.finalUrl))
  ) {
    throw new Error(
      'Xiaomi requires completing account security setup (such as binding a recovery email) before signing in. Please sign in once at account.xiaomi.com, finish the prompt, and then sign in here again.',
    );
  }
  throw new Error(
    `OTP verified, but final login returned code ${authCode} (${String(authObj.desc ?? authObj.description ?? '')}). Please try signing in again.`,
  );
}

/** Alias for `verifyEmailOtp` supporting both Email and Phone SMS verification channels. */
export const verifyOtp = verifyEmailOtp;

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
      jar.setOverride('ick', prev.captchaIck, '.xiaomi.com');
    }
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
  if (captcha) {
    pendingSessions.delete(captcha.challengeId);
  }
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

  // 2FA / Email or Phone SMS OTP verification required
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

    let channel: OtpChannel = 'email';
    let availableChannels: OtpChannel[] = ['email'];
    let maskedTarget = '';
    let otpSentNote = '';
    let captchaImageBase64: string | undefined;
    let otpSendNeedsCaptcha = false;
    try {
      const sent = await sendEmailOtp(challengeId, activeTransport, {
        allowChannelFallback: true,
      });
      channel = sent.channel;
      availableChannels = sent.availableChannels;
      maskedTarget = sent.maskedTarget;
      captchaImageBase64 = sent.captchaImageBase64;
      otpSendNeedsCaptcha = Boolean(sent.otpSendNeedsCaptcha);
      otpSentNote =
        sent.message ??
        (otpSendNeedsCaptcha
          ? formatOtpCaptchaMessage(channel, maskedTarget)
          : formatOtpSentMessage(channel, maskedTarget));
    } catch (err) {
      if (pending.availableFlags && pending.availableFlags.length > 0) {
        availableChannels = pending.availableFlags.map(flagToChannel);
        channel = flagToChannel(pending.activeFlag ?? pending.availableFlags[0]);
      }
      otpSentNote = `Could not auto-send verification code (${(err as Error).message}). Please click Resend or try another verification method.`;
    }

    return {
      status: 'challenge',
      challenge: {
        type: 'otp',
        challengeId,
        channel,
        availableChannels,
        maskedTarget,
        notificationUrl: pending.notificationUrl,
        captchaImageBase64,
        otpSendNeedsCaptcha: otpSendNeedsCaptcha || undefined,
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
    cUserId: refreshed.cUserId || current.cUserId,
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
