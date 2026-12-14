import { bytesToBase64 } from '../crypto.js';
import type { MiHttpResponse, MiHttpTransport } from '../http.js';
import { type MiCredentials, normalizeMiRegion } from '../types.js';
import {
  type AuthSessionScopeOptions,
  defaultAuthChallengeStore,
  type OtpChannel,
  type OtpFlag,
  type PendingSession,
  type SendOtpOptions,
  type SendOtpResult,
} from './challengeStore.js';
import {
  absAccountUrl,
  ACCOUNT_DOMAIN,
  DEFAULT_SID,
  DEFAULT_STS_CALLBACK,
  isValidTokenValue,
  parsePassportJson,
  stripXiaomiJsonPrefix,
} from './constants.js';
import {
  extractHeaderOrCookie,
  fetchWithJar,
  getHeader,
  type SimpleCookieJar,
} from './cookieJar.js';
import {
  exchangeAuthObject,
  fetchFollowingRedirects,
  followStsRedirects,
  isAllowedXiaomiHost,
  refreshSession,
} from './sts.js';

export function flagToChannel(flag: OtpFlag): OtpChannel {
  return flag === 4 ? 'phone' : 'email';
}

export function channelToFlag(channel: OtpChannel): OtpFlag {
  return channel === 'phone' ? 4 : 8;
}

function flagApiSuffix(flag: OtpFlag): 'Phone' | 'Email' {
  return flag === 4 ? 'Phone' : 'Email';
}

export function looksLikePhoneIdentifier(identifier: string): boolean {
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

export async function warmOtpSession(
  session: PendingSession,
  transport: MiHttpTransport,
): Promise<void> {
  if (!session.notificationUrl) return;
  // Never re-run `/identity/list` after the identity_session cookie is established;
  // re-requesting `/identity/list` rotates `identity_session` and invalidates any sent OTP.
  if (session.sessionWarmed) return;

  let finalNotificationUrl = session.notificationUrl;
  try {
    const started = await fetchFollowingRedirects(transport, session.jar, session.notificationUrl, 6);
    finalNotificationUrl = started.finalUrl || session.notificationUrl;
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

    const listUrl = listUrlObj.toString();
    if (!isAllowedXiaomiHost(listUrl)) {
      throw new Error('Blocked unexpected identity/list host.');
    }
    const listRes = await fetchWithJar(transport, session.jar, listUrl, {
      method: 'GET',
      headers: { Referer: finalNotificationUrl },
    });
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
  // Mark warmed only once `/identity/list` returned valid JSON or an `identity_session`
  // cookie was established; otherwise allow retries on transient 502/network failures.
  if (listObj !== null || Boolean(session.jar.find('identity_session'))) {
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
  | {
      ok: false;
      needsCaptcha: true;
      flag: OtpFlag;
      maskedTarget: string;
      captchaImageBase64: string;
      captchaIck?: string;
    }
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
    if (!isAllowedXiaomiHost(capUrl)) {
      throw new Error('Blocked unexpected OTP captcha URL host.');
    }
    const imgRes = await fetchWithJar(transport, session.jar, capUrl, {
      method: 'GET',
      responseType: 'bytes',
      headers: { Referer: referer },
    });
    const imgBytes = imgRes.bytes ?? new Uint8Array(0);
    const captchaIck = getHeader(imgRes, 'ick') ?? session.jar.find('ick');
    session.otpCaptchaIck = captchaIck;
    session.activeFlag = flag;
    session.maskedTarget = probe.maskedTarget;
    return {
      ok: false,
      needsCaptcha: true,
      flag,
      maskedTarget: probe.maskedTarget,
      captchaImageBase64: `data:image/jpeg;base64,${bytesToBase64(imgBytes)}`,
      captchaIck,
    };
  }

  session.otpCaptchaIck = undefined;
  const desc = String(obj.desc ?? obj.description ?? `Failed to send OTP (code ${code})`);
  return { ok: false, flag, code, desc };
}

export function formatOtpSentMessage(channel: OtpChannel, maskedTarget: string): string {
  if (channel === 'phone') {
    return maskedTarget
      ? `SMS verification code sent to ${maskedTarget}. Enter the 6-digit code below.`
      : 'SMS verification code sent to your Mi account phone. Enter the 6-digit code below.';
  }
  return maskedTarget
    ? `Verification code sent to ${maskedTarget}. Enter the 6-digit code below.`
    : 'Verification code sent to your Mi account email. Enter the 6-digit code below.';
}

export function formatOtpCaptchaMessage(channel: OtpChannel, maskedTarget: string): string {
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
  const store = options.store ?? defaultAuthChallengeStore;
  const session = store.get(challengeId);
  if (
    !session ||
    !session.notificationUrl ||
    (session.ownerId ?? null) !== (options.ownerId ?? null)
  ) {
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
    captchaIck?: string;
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
      // Save the first captcha challenge (including its ick token); if auto-sending with a second
      // channel available, try the other channel first in case it can send without captcha.
      if (!captchaFallback) {
        captchaFallback = {
          flag: attempt.flag,
          maskedTarget: attempt.maskedTarget,
          captchaImageBase64: attempt.captchaImageBase64,
          captchaIck: attempt.captchaIck,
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
    session.otpCaptchaIck = captchaFallback.captchaIck;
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
  options: AuthSessionScopeOptions = {},
): Promise<MiCredentials> {
  const store = options.store ?? defaultAuthChallengeStore;
  const session = store.get(challengeId);
  if (
    !session ||
    !session.notificationUrl ||
    (session.ownerId ?? null) !== (options.ownerId ?? null)
  ) {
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

  const inlineUserId = obj.userId ? String(obj.userId).trim() : '';
  const rawInlinePass = obj.passToken ? String(obj.passToken).trim() : '';
  const validInlinePass = isValidTokenValue(rawInlinePass) ? rawInlinePass : '';
  if (inlineUserId && validInlinePass) {
    session.jar.setOverride('userId', inlineUserId, '.xiaomi.com');
    session.jar.setOverride('passToken', validInlinePass, '.xiaomi.com');
  }

  // Attempt 0: Direct Auth2/end capture (`extension-pragma` ssecurity + STS serviceToken)
  if (finishSts?.ssecurity && finishSts.serviceToken) {
    const resolvedUserId =
      finishSts.userId || inlineUserId || session.jar.find('userId') || session.userId || '';
    const resolvedPassToken =
      finishSts.passToken || validInlinePass || session.jar.find('passToken') || '';
    const resolvedCUserId = finishSts.cUserId || session.jar.find('cUserId') || '';
    if (resolvedUserId || resolvedCUserId) {
      store.delete(challengeId);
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
        store.delete(challengeId);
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
    store.delete(challengeId);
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
    store.delete(challengeId);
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
    store.delete(challengeId);
    return creds;
  }

  store.delete(challengeId);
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
