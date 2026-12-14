export type AnalyticsErrorCode =
  | 'network'
  | 'timeout'
  | 'rate_limited'
  | 'invalid_credentials'
  | 'otp_invalid'
  | 'captcha'
  | 'auth_expired'
  | 'region'
  | 'server_error'
  | 'other';

export function classifyErrorMessage(message: string | null | undefined): AnalyticsErrorCode {
  const m = (message ?? '').toLowerCase();
  if (!m) return 'other';
  if (/timed? ?out|timeout|etimedout|abort/.test(m)) return 'timeout';
  if (/failed to fetch|network|enotfound|econnre|econnrefused|offline|load failed|socket/.test(m)) {
    return 'network';
  }
  if (/429|too many|rate.?limit|frequent|频繁|頻繁/.test(m)) return 'rate_limited';
  if (/captcha|87001|图形验证|圖形驗證|图片验证|圖片驗證/.test(m)) return 'captcha';
  if (/otp|verification code|ticket|70014|code 2\b|验证码|驗證碼|短信|简讯|簡訊|校验失败|校驗失敗|验证失败|驗證失敗/.test(m)) {
    return 'otp_invalid';
  }
  if (/password|credential|70016|incorrect|wrong|invalid user|密码|密碼|用户名|帳號|账号/.test(m)) {
    return 'invalid_credentials';
  }
  if (/401|403|unauthori|expired|token|login again|re-?login|servicetoken|ssecurity|过期|過期|失效/.test(m)) {
    return 'auth_expired';
  }
  if (/region|host/.test(m)) return 'region';
  if (/\b5\d\d\b|internal server|bad gateway|unavailable/.test(m)) return 'server_error';
  return 'other';
}

const PUBLIC_WEARABLE_MODEL_RE =
  /^[a-z][a-z0-9_-]{1,20}\.[a-z][a-z0-9_-]{1,20}\.[a-z0-9_-]{1,32}$/;
const KNOWN_WEARABLE_NAME_RE = /^(?:Xiaomi|Redmi|Mi|POCO) [A-Za-z0-9][A-Za-z0-9 .+-]{1,40}$/;

/**
 * Ensures only a verified Xiaomi/Redmi wearable marketing name (e.g. `Xiaomi Smart Band 11 NFC`)
 * or a clean public model slug (`miwear.watch.*`) — never SN, MAC, DID, phone mirror, or
 * free-form user alias — can ever be transmitted to Umami.
 */
export function sanitizeAnalyticsDeviceModel(raw: string | null | undefined): string {
  if (!raw) return 'unknown';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 48) return 'unknown';
  if (KNOWN_WEARABLE_NAME_RE.test(trimmed)) return trimmed;

  const cleaned = trimmed.toLowerCase();
  if (
    cleaned.startsWith('mihlth.xiaomi.fitness.') ||
    cleaned.startsWith('hlth.gen_') ||
    cleaned.endsWith('.phone') ||
    cleaned.endsWith('.app') ||
    cleaned.endsWith('.manually') ||
    !PUBLIC_WEARABLE_MODEL_RE.test(cleaned)
  ) {
    return 'unknown';
  }
  return cleaned;
}
