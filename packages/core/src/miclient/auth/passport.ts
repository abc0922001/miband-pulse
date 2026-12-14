import { bytesToBase64, generateDeviceId, md5HexUpper } from '../crypto.js';
import { fetchHttpTransport, type MiHttpTransport } from '../http.js';
import {
  type AuthSessionScopeOptions,
  defaultAuthChallengeStore,
  type OtpChannel,
  type PasswordLoginOutcome,
  type PendingSession,
} from './challengeStore.js';
import {
  absAccountUrl,
  ACCOUNT_DOMAIN,
  DEFAULT_SID,
  parsePassportJson,
  stripXiaomiJsonPrefix,
} from './constants.js';
import { fetchWithJar, getHeader, SimpleCookieJar } from './cookieJar.js';
import {
  flagToChannel,
  formatOtpCaptchaMessage,
  formatOtpSentMessage,
  sendEmailOtp,
} from './otp.js';
import { exchangeAuthObject, fetchMetaLoginData, isAllowedXiaomiHost } from './sts.js';

/**
 * Email/phone + password login directly to Xiaomi Passport (with Captcha & Email/Phone SMS OTP support).
 */
export async function loginWithPassword(
  email: string,
  password: string,
  existingDeviceId?: string,
  captcha?: { challengeId: string; code: string },
  transport?: MiHttpTransport,
  options: AuthSessionScopeOptions = {},
): Promise<PasswordLoginOutcome> {
  const store = options.store ?? defaultAuthChallengeStore;
  store.prune();

  let jar: SimpleCookieJar;
  let deviceId: string;
  let meta: { sign: string; qs: string; callback: string };
  let effectiveEmail = email.trim();
  let effectivePasswordHash = md5HexUpper(password);
  let activeTransport: MiHttpTransport = transport ?? fetchHttpTransport;
  let effectiveOwnerId = options.ownerId;

  if (captcha) {
    const prev = store.get(captcha.challengeId);
    if (!prev || (prev.ownerId ?? null) !== (options.ownerId ?? null)) {
      throw new Error('Captcha session expired. Please try signing in again.');
    }
    jar = prev.jar;
    deviceId = prev.deviceId;
    meta = prev.meta;
    effectiveEmail = prev.email;
    effectivePasswordHash = prev.passwordHash;
    effectiveOwnerId = effectiveOwnerId ?? prev.ownerId;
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
    store.delete(captcha.challengeId);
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
    if (!isAllowedXiaomiHost(capUrl)) {
      throw new Error('Blocked unexpected captcha URL host.');
    }
    const imgRes = await fetchWithJar(activeTransport, jar, capUrl, {
      method: 'GET',
      responseType: 'bytes',
    });
    const imgBytes = imgRes.bytes ?? new Uint8Array(0);
    const captchaIck = getHeader(imgRes, 'ick') ?? jar.find('ick');
    const challengeId = generateDeviceId();
    store.set(challengeId, {
      jar,
      transport: activeTransport,
      email: effectiveEmail,
      passwordHash: effectivePasswordHash,
      deviceId,
      meta,
      ownerId: effectiveOwnerId,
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
    const pending: PendingSession = {
      jar,
      transport: activeTransport,
      email: effectiveEmail,
      passwordHash: effectivePasswordHash,
      deviceId,
      meta,
      ownerId: effectiveOwnerId,
      userId: obj.userId ? String(obj.userId) : undefined,
      notificationUrl: absAccountUrl(String(obj.notificationUrl)),
      createdAt: Date.now(),
    };
    store.set(challengeId, pending);

    let channel: OtpChannel = 'email';
    let availableChannels: OtpChannel[] = ['email'];
    let maskedTarget = '';
    let otpSentNote = '';
    let captchaImageBase64: string | undefined;
    let otpSendNeedsCaptcha = false;
    try {
      const sent = await sendEmailOtp(challengeId, activeTransport, {
        allowChannelFallback: true,
        ownerId: effectiveOwnerId,
        store,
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
