import type { MiHttpTransport } from '../http.js';
import type { MiCredentials } from '../types.js';
import type { SimpleCookieJar } from './cookieJar.js';

export type OtpChannel = 'email' | 'phone';
export type OtpFlag = 4 | 8;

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
  /** Optional owner identifier (e.g. multi-user server account ID) to enforce challenge isolation. */
  ownerId?: string;
  /** Optional injectable challenge store (defaults to `defaultAuthChallengeStore`). */
  store?: AuthChallengeStore;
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

export interface AuthSessionScopeOptions {
  ownerId?: string;
  store?: AuthChallengeStore;
}

export interface PendingSession {
  jar: SimpleCookieJar;
  transport: MiHttpTransport;
  email: string;
  passwordHash: string;
  deviceId: string;
  meta: { sign: string; qs: string; callback: string };
  ownerId?: string;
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

export interface AuthChallengeStore {
  get(challengeId: string): PendingSession | undefined;
  set(challengeId: string, session: PendingSession): void;
  delete(challengeId: string): boolean;
  deleteByOwner(ownerId: string): number;
  getOwner(challengeId: string): string | undefined;
  prune(nowMs?: number): void;
  readonly size: number;
}

const DEFAULT_MAX_PENDING_SESSIONS = 256;
const DEFAULT_TTL_MS = 15 * 60 * 1000;

export class InMemoryAuthChallengeStore implements AuthChallengeStore {
  private readonly sessions = new Map<string, PendingSession>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(options: { maxEntries?: number; ttlMs?: number } = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_PENDING_SESSIONS;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  get size(): number {
    return this.sessions.size;
  }

  prune(nowMs = Date.now()): void {
    const cutoff = nowMs - this.ttlMs;
    for (const [id, session] of this.sessions.entries()) {
      if (session.createdAt < cutoff) {
        this.sessions.delete(id);
      }
    }
    while (this.sessions.size > this.maxEntries) {
      const oldestKey = this.sessions.keys().next().value;
      if (!oldestKey) break;
      this.sessions.delete(oldestKey);
    }
  }

  get(challengeId: string): PendingSession | undefined {
    this.prune();
    return this.sessions.get(challengeId);
  }

  set(challengeId: string, session: PendingSession): void {
    this.prune();
    if (!this.sessions.has(challengeId)) {
      while (this.sessions.size >= this.maxEntries) {
        const oldestKey = this.sessions.keys().next().value;
        if (!oldestKey) break;
        this.sessions.delete(oldestKey);
      }
    }
    this.sessions.set(challengeId, session);
  }

  delete(challengeId: string): boolean {
    return this.sessions.delete(challengeId);
  }

  deleteByOwner(ownerId: string): number {
    let removed = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (session.ownerId === ownerId) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  getOwner(challengeId: string): string | undefined {
    return this.get(challengeId)?.ownerId;
  }
}

export const defaultAuthChallengeStore = new InMemoryAuthChallengeStore();

export function cancelAuthChallenge(
  challengeId: string,
  store: AuthChallengeStore = defaultAuthChallengeStore,
): boolean {
  return store.delete(challengeId);
}

export function cancelAuthChallengesForOwner(
  ownerId: string,
  store: AuthChallengeStore = defaultAuthChallengeStore,
): number {
  return store.deleteByOwner(ownerId);
}

export function getAuthChallengeOwner(
  challengeId: string,
  store: AuthChallengeStore = defaultAuthChallengeStore,
): string | undefined {
  return store.getOwner(challengeId);
}
