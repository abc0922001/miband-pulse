import { describe, expect, it } from 'vitest';
import {
  loginWithPassword,
  MiHttpRequest,
  MiHttpResponse,
  MiHttpTransport,
  sendEmailOtp,
  SimpleCookieJar,
  verifyEmailOtp,
} from '../index.js';

function jsonRes(
  body: Record<string, unknown>,
  extra: Partial<MiHttpResponse> = {},
): MiHttpResponse {
  return {
    status: 200,
    ok: true,
    headers: {},
    setCookies: [],
    text: `&&&START&&&${JSON.stringify(body)}`,
    ...extra,
  };
}

describe('Xiaomi Passport OTP Login (Phone SMS & Email)', () => {
  it('supports phone-only (flag=4) accounts, follows notificationUrl redirects, preserves identity_session, and extracts extension-pragma ssecurity', async () => {
    const seenUrls: string[] = [];
    let identityListCalls = 0;
    let authEndCalls = 0;
    let verifyCookieHeader = '';
    let verifyBody = '';

    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        seenUrls.push(`${req.method ?? 'GET'} ${req.url}`);

        if (req.url.includes('/pass/serviceLogin?sid=miothealth')) {
          return jsonRes({
            _sign: 'sign_1',
            qs: '?sid=miothealth&_json=true',
            callback: 'https://sts-hlth.io.mi.com/healthapp/sts',
          });
        }

        if (req.url.includes('/pass/serviceLoginAuth2/end')) {
          authEndCalls += 1;
          if (authEndCalls === 1) {
            return {
              status: 200,
              ok: true,
              headers: {},
              setCookies: [],
              text: '<html><title>Xiaomi Account - Tips</title></html>',
            };
          }
          return {
            status: 302,
            ok: false,
            headers: {
              location: 'https://sts-hlth.io.mi.com/healthapp/sts?p_idc=China&ticket=1',
              'extension-pragma': JSON.stringify({ ssecurity: 'ssec_phone_ok' }),
            },
            setCookies: [
              'passToken=pt_phone_ok; Domain=.xiaomi.com',
              'userId=888001; Domain=.xiaomi.com',
              'cUserId=c_888001; Domain=.xiaomi.com',
            ],
            text: '',
          };
        }

        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return jsonRes({
            code: 0,
            userId: '888001',
            notificationUrl:
              'https://account.xiaomi.com/identity/authStart?context=ctx_phone_1&sid=miothealth&flag=4',
          });
        }

        if (req.url.includes('/fe/service/identity/authStart?')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['identity_session=sess_hop2; Domain=.xiaomi.com; Path=/'],
            text: '<html>authStart</html>',
          };
        }

        if (req.url.includes('/identity/authStart?')) {
          return {
            status: 302,
            ok: false,
            headers: {
              location:
                'https://account.xiaomi.com/fe/service/identity/authStart?context=ctx_phone_1&sid=miothealth&flag=4',
            },
            setCookies: ['identity_session=sess_hop1; Path=/; HttpOnly'],
            text: '',
          };
        }

        if (req.url.includes('/identity/list?')) {
          identityListCalls += 1;
          expect(req.url).toContain('context=ctx_phone_1');
          expect(req.url).toContain('flag=4');
          expect(req.headers?.['Cookie']).toContain('identity_session=sess_hop2');
          return jsonRes(
            { flag: 4, options: [4] },
            { setCookies: ['identity_session=sess_final; Domain=.xiaomi.com; Path=/'] },
          );
        }

        if (req.url.includes('/identity/auth/verifyPhone?_flag=4')) {
          expect(req.headers?.['Cookie']).toContain('identity_session=sess_final');
          return jsonRes({ code: 0, maskedPhone: '+86 138****8888' });
        }

        if (req.url.includes('/identity/auth/sendPhoneTicket')) {
          expect(req.headers?.['Cookie']).toContain('identity_session=sess_final');
          expect(req.body).toContain('_flag=4');
          return jsonRes({ code: 0 });
        }

        if (req.url.includes('/identity/auth/verifyPhone?')) {
          verifyCookieHeader = req.headers?.['Cookie'] ?? '';
          verifyBody = req.body ?? '';
          return jsonRes({
            code: 0,
            location: 'https://account.xiaomi.com/identity/result/check?context=ctx_phone_1',
          });
        }

        if (req.url.includes('/identity/result/check')) {
          return {
            status: 302,
            ok: false,
            headers: {
              location: 'https://account.xiaomi.com/pass/serviceLoginAuth2/end?ticket=ok',
            },
            setCookies: [],
            text: '',
          };
        }

        if (req.url.includes('sts-hlth.io.mi.com/healthapp/sts')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['miothealth_serviceToken=svc_phone_ok; Domain=.hlth.io.mi.com'],
            text: 'ok',
          };
        }

        throw new Error(`Unexpected request: ${req.method ?? 'GET'} ${req.url}`);
      },
    };

    const outcome = await loginWithPassword(
      '13800138000',
      'secret',
      'wb_phone_test',
      undefined,
      transport,
    );

    expect(outcome.status).toBe('challenge');
    if (outcome.status !== 'challenge') return;
    expect(outcome.challenge.type).toBe('otp');
    expect(outcome.challenge.channel).toBe('phone');
    expect(outcome.challenge.availableChannels).toEqual(['phone']);
    expect(outcome.challenge.maskedTarget).toBe('+86 138****8888');
    expect(seenUrls.some((u) => u.includes('verifyEmail') || u.includes('sendEmailTicket'))).toBe(
      false,
    );

    const creds = await verifyEmailOtp(outcome.challenge.challengeId, '654321', transport);
    expect(identityListCalls).toBe(1);
    expect(verifyCookieHeader).toContain('identity_session=sess_final');
    expect(verifyBody).toContain('_flag=4');
    expect(verifyBody).toContain('ticket=654321');
    expect(creds).toEqual({
      userId: '888001',
      ssecurity: 'ssec_phone_ok',
      serviceToken: 'svc_phone_ok',
      passToken: 'pt_phone_ok',
      deviceId: 'wb_phone_test',
      region: 'cn',
      cUserId: 'c_888001',
    });
  });

  it('auto-falls back to email when primary SMS requires captcha, and supports switching to SMS with send-captcha', async () => {
    let smsSendAttempts = 0;
    let smsSendWithCaptchaBody = '';
    let smsSendWithCaptchaCookie = '';

    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('/pass/serviceLogin?sid=miothealth')) {
          return jsonRes({
            _sign: 'sign_2',
            qs: '?sid=miothealth&_json=true',
            callback: 'https://sts-hlth.io.mi.com/healthapp/sts',
          });
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return jsonRes({
            code: 0,
            userId: '888002',
            notificationUrl:
              'https://account.xiaomi.com/fe/service/identity/authStart?context=ctx_dual',
          });
        }
        if (req.url.includes('/fe/service/identity/authStart')) {
          return { status: 200, ok: true, headers: {}, setCookies: [], text: 'ok' };
        }
        if (req.url.includes('/identity/list')) {
          return jsonRes(
            { flag: 4, options: [4, 8] },
            { setCookies: ['identity_session=sess_dual; Path=/'] },
          );
        }
        if (req.url.includes('/identity/auth/verifyPhone?_flag=4')) {
          return jsonRes({ code: 0, phone: '+886 912****345' });
        }
        if (req.url.includes('/identity/auth/verifyEmail?_flag=8')) {
          return jsonRes({ code: 0, maskedEmail: 'ru***@example.com' });
        }
        if (req.url.includes('/identity/auth/sendPhoneTicket')) {
          smsSendAttempts += 1;
          if (req.body?.includes('icode=WXYZ')) {
            smsSendWithCaptchaBody = req.body;
            smsSendWithCaptchaCookie = req.headers?.['Cookie'] ?? '';
            return jsonRes({ code: 0 });
          }
          return jsonRes({
            code: 87001,
            captchaUrl: '/pass/getCode?icodeType=identity',
          });
        }
        if (req.url.includes('/pass/getCode?icodeType=identity')) {
          return {
            status: 200,
            ok: true,
            headers: { ick: 'ick_sms_cap' },
            setCookies: ['ick=ick_sms_cap; Domain=.xiaomi.com'],
            text: '',
            bytes: new Uint8Array([1, 2, 3, 4]),
          };
        }
        if (req.url.includes('/identity/auth/sendEmailTicket')) {
          return jsonRes({ code: 0 });
        }
        if (req.url.includes('/identity/auth/verifyPhone?')) {
          return jsonRes({
            code: 0,
            location: 'https://account.xiaomi.com/identity/result/check?context=ctx_dual',
          });
        }
        if (req.url.includes('/identity/result/check')) {
          return {
            status: 302,
            ok: false,
            headers: {
              location: 'https://sts-hlth.io.mi.com/healthapp/sts?p_idc=Singapore',
              'extension-pragma': JSON.stringify({ ssecurity: 'ssec_dual' }),
            },
            setCookies: ['passToken=pt_dual; Domain=.xiaomi.com', 'userId=888002; Domain=.xiaomi.com'],
            text: '',
          };
        }
        if (req.url.includes('sts-hlth.io.mi.com/healthapp/sts')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['miothealth_serviceToken=svc_dual; Domain=.hlth.io.mi.com'],
            text: 'ok',
          };
        }
        throw new Error(`Unexpected request: ${req.method ?? 'GET'} ${req.url}`);
      },
    };

    const outcome = await loginWithPassword('dual@example.com', 'secret', 'wb_dual', undefined, transport);
    expect(outcome.status).toBe('challenge');
    if (outcome.status !== 'challenge') return;

    // Initial SMS hit 87001 captcha, so auto-fallback seamlessly sent Email instead!
    expect(outcome.challenge.channel).toBe('email');
    expect(outcome.challenge.availableChannels).toEqual(['phone', 'email']);
    expect(outcome.challenge.maskedTarget).toBe('ru***@example.com');
    expect(outcome.challenge.otpSendNeedsCaptcha).toBeUndefined();

    // User switches to SMS -> receives inline captcha image
    const smsCap = await sendEmailOtp(outcome.challenge.challengeId, transport, { channel: 'phone' });
    expect(smsCap.sent).toBe(false);
    expect(smsCap.otpSendNeedsCaptcha).toBe(true);
    expect(smsCap.channel).toBe('phone');
    expect(smsCap.captchaImageBase64).toMatch(/^data:image\/jpeg;base64,/);

    // User submits captcha -> SMS ticket dispatched with ick & icode
    const smsSent = await sendEmailOtp(outcome.challenge.challengeId, transport, {
      channel: 'phone',
      captchaCode: 'WXYZ',
    });
    expect(smsSent.sent).toBe(true);
    expect(smsSent.channel).toBe('phone');
    expect(smsSendAttempts).toBe(3);
    expect(smsSendWithCaptchaBody).toContain('icode=WXYZ');
    expect(smsSendWithCaptchaCookie).toContain('ick=ick_sms_cap');

    // Verify completes on verifyPhone
    const creds = await verifyEmailOtp(outcome.challenge.challengeId, '123456', transport);
    expect(creds.region).toBe('sg');
    expect(creds.serviceToken).toBe('svc_dual');
  });

  it('refuses blind verify when no ticket was sent and keeps session alive on code 2 / 70014 so user can retry', async () => {
    let allowSend = false;
    let verifyAttempt = 0;

    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('/pass/serviceLogin?sid=miothealth')) {
          return jsonRes({
            _sign: 'sign_3',
            qs: '?sid=miothealth&_json=true',
            callback: 'https://sts-hlth.io.mi.com/healthapp/sts',
          });
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return jsonRes({
            code: 0,
            userId: '888003',
            notificationUrl: 'https://account.xiaomi.com/identity/authStart?context=ctx_err',
          });
        }
        if (req.url.includes('/identity/authStart')) {
          return { status: 200, ok: true, headers: {}, setCookies: [], text: 'ok' };
        }
        if (req.url.includes('/identity/list')) {
          return jsonRes({ flag: 8, options: [8] }, { setCookies: ['identity_session=sess_err; Path=/'] });
        }
        if (req.url.includes('/identity/auth/verifyEmail?_flag=8')) {
          return jsonRes({ code: 0, email: 'a***@example.com' });
        }
        if (req.url.includes('/identity/auth/sendEmailTicket')) {
          if (!allowSend) {
            return jsonRes({ code: 2, desc: 'Rate limited' });
          }
          return jsonRes({ code: 0 });
        }
        if (req.url.includes('/identity/auth/verifyEmail?')) {
          verifyAttempt += 1;
          if (verifyAttempt === 1) return jsonRes({ code: 70014 });
          return jsonRes({ code: 2 });
        }
        throw new Error(`Unexpected request: ${req.method ?? 'GET'} ${req.url}`);
      },
    };

    const outcome = await loginWithPassword('err@example.com', 'secret', 'wb_err', undefined, transport);
    expect(outcome.status).toBe('challenge');
    if (outcome.status !== 'challenge') return;

    // Initial send failed -> verifyEmailOtp must reject locally instead of firing doomed verifyEmail
    await expect(verifyEmailOtp(outcome.challenge.challengeId, '000000', transport)).rejects.toThrow(
      /No verification code has been sent/i,
    );

    // Resend succeeds -> verify returns helpful errors and keeps session alive
    allowSend = true;
    const resent = await sendEmailOtp(outcome.challenge.challengeId, transport);
    expect(resent.sent).toBe(true);

    await expect(verifyEmailOtp(outcome.challenge.challengeId, '111111', transport)).rejects.toThrow(
      /code 70014/,
    );
    await expect(verifyEmailOtp(outcome.challenge.challengeId, '222222', transport)).rejects.toThrow(
      /code 2/,
    );
  });

  it('prioritizes phone when /identity/list returns empty options for a phone login and surfaces setEmail security-setup guidance', async () => {
    const seenUrls: string[] = [];

    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        seenUrls.push(req.url);
        if (req.url.includes('/pass/serviceLogin?sid=miothealth')) {
          return jsonRes({
            _sign: 'sign_bind',
            qs: '?sid=miothealth&_json=true',
            callback: 'https://sts-hlth.io.mi.com/healthapp/sts',
          });
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return jsonRes({
            code: 0,
            desc: '成功',
            notificationUrl:
              'https://account.xiaomi.com/fe/service/identity/authStart?context=ctx_bind&sid=miothealth',
          });
        }
        if (req.url.includes('/fe/service/identity/authStart')) {
          return { status: 200, ok: true, headers: {}, setCookies: [], text: 'html' };
        }
        if (req.url.includes('/identity/list')) {
          return jsonRes(
            {
              code: 0,
              flag: 0,
              option: 0,
              options: [],
              retrieveType: 'bind',
              location: 'https://account.xiaomi.com/identity/set/security/info/strat',
            },
            { setCookies: ['identity_session=sess_bind; Path=/'] },
          );
        }
        if (req.url.includes('/identity/auth/verifyPhone?_flag=4')) {
          return jsonRes({ code: 0, maskedPhone: '+886975****19' });
        }
        if (req.url.includes('/identity/auth/sendPhoneTicket')) {
          return jsonRes({ code: 0, desc: '成功' });
        }
        if (req.url.includes('/identity/auth/verifyPhone?')) {
          return jsonRes({
            code: 0,
            location: 'https://account.xiaomi.com/identity/set/security/info/strat',
          });
        }
        if (req.url.includes('/identity/set/security/info/strat')) {
          return {
            status: 302,
            ok: false,
            headers: { location: 'https://account.xiaomi.com/pass2/userinfo/start?userId=1' },
            setCookies: [],
            text: '',
          };
        }
        if (req.url.includes('/pass2/userinfo/start')) {
          return {
            status: 302,
            ok: false,
            headers: { location: 'https://account.xiaomi.com/fe/service/setEmail?userId=1' },
            setCookies: [],
            text: '',
          };
        }
        if (req.url.includes('/fe/service/setEmail')) {
          return { status: 200, ok: true, headers: {}, setCookies: [], text: '<html>setEmail</html>' };
        }
        throw new Error(`Unexpected request: ${req.method ?? 'GET'} ${req.url}`);
      },
    };

    const outcome = await loginWithPassword('+886975692219', 'secret', 'wb_bind', undefined, transport);
    expect(outcome.status).toBe('challenge');
    if (outcome.status !== 'challenge') return;

    // Phone was tried first without hitting sendEmailTicket
    expect(outcome.challenge.channel).toBe('phone');
    expect(outcome.challenge.maskedTarget).toBe('+886975****19');
    expect(seenUrls.some((u) => u.includes('sendEmailTicket'))).toBe(false);

    // Post-OTP redirect to /fe/service/setEmail produces clear actionable guidance
    await expect(verifyEmailOtp(outcome.challenge.challengeId, '088742', transport)).rejects.toThrow(
      /account\.xiaomi\.com/i,
    );
  });

  it('prevents stale host-only identity_session from shadowing refreshed .xiaomi.com cookie', () => {
    const jar = new SimpleCookieJar();
    jar.ingestSetCookies(['identity_session=stale_host_only; Path=/'], 'account.xiaomi.com');
    jar.ingestSetCookies(
      ['identity_session=fresh_domain; Domain=.xiaomi.com; Path=/'],
      'account.xiaomi.com',
    );
    const hdr = jar.headerForHost('account.xiaomi.com');
    expect(hdr).toContain('identity_session=fresh_domain');
    expect(hdr).not.toContain('stale_host_only');
  });
});
