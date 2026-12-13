import { IS_DEMO_MODE } from './demoMode';
import { getLocalApiAdapter } from './localAdapter';
import {
  AccountInfoResponse,
  AuthUser,
  DailyOverview,
  FamilyMemberSummary,
  MiStatusResponse,
  TrendsResponse,
  UserProfileSettings,
  UserRole,
} from './types';

export class ApiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiAuthError';
  }
}

export interface PingResult {
  ok: boolean;
  service: string;
  authRequired: boolean;
  hasPasswordAuth: boolean;
  authenticated: boolean;
  multiUser: boolean;
  userCount: number;
  user: AuthUser | null;
}

export async function pingServer(token = ''): Promise<PingResult> {
  const local = getLocalApiAdapter();
  if (local) {
    return local.ping();
  }
  if (IS_DEMO_MODE) {
    const { demoPingServer } = await import('./demoData');
    return demoPingServer();
  }
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 10_000) : null;
  let res: Response;
  try {
    res = await fetch('/api/auth/ping', {
      headers,
      signal: controller?.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Server connection timed out.');
    }
    throw err;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }

  if (!res.ok) {
    throw new Error(`Server responded with HTTP ${res.status}`);
  }
  let data: PingResult;
  try {
    data = (await res.json()) as PingResult;
  } catch {
    throw new Error('Unexpected non-JSON response from MiBand Pulse backend.');
  }
  if (data.service !== 'miband-pulse') {
    throw new Error('Unexpected response from MiBand Pulse backend.');
  }
  return data;
}

export async function loginToServer(credentials: {
  username?: string;
  password?: string;
  token?: string;
}): Promise<{ token: string; expiresAt: number | null; user: AuthUser | null }> {
  const local = getLocalApiAdapter();
  if (local) {
    return { token: '', expiresAt: null, user: null };
  }
  if (IS_DEMO_MODE) {
    const { demoLoginToServer } = await import('./demoData');
    return demoLoginToServer();
  }
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    expiresAt?: number | null;
    user?: AuthUser | null;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Login failed (HTTP ${res.status})`);
  }
  return {
    token: data.token ?? '',
    expiresAt: data.expiresAt ?? null,
    user: data.user ?? null,
  };
}

export class PulseApiClient {
  private readonly token: string;

  constructor(token = '') {
    this.token = token;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const local = getLocalApiAdapter();
    if (local) {
      return local.request<T>(path, init);
    }
    if (IS_DEMO_MODE) {
      const { demoApiRequest } = await import('./demoData');
      return demoApiRequest<T>(path, init);
    }
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    const res = await fetch(path, { ...init, headers });
    if (res.status === 401) {
      throw new ApiAuthError('Session expired or unauthorized.');
    }
    if (res.status === 204) {
      return {} as T;
    }

    const contentType = res.headers.get('content-type') ?? '';
    let data: (T & { error?: string }) | null = null;
    try {
      data = (await res.json()) as T & { error?: string };
    } catch {
      data = null;
    }

    if (!res.ok && res.status !== 202) {
      throw new Error(data?.error || `Request failed (HTTP ${res.status})`);
    }
    if (data === null) {
      throw new Error(
        `Unexpected non-JSON response from server (HTTP ${res.status}${contentType ? `, ${contentType.split(';')[0]}` : ''}).`,
      );
    }
    return data;
  }

  getToday(signal?: AbortSignal): Promise<DailyOverview> {
    return this.request('/api/dashboard/today', signal ? { signal } : {});
  }

  getDay(date: string, signal?: AbortSignal): Promise<DailyOverview> {
    return this.request(`/api/dashboard/day/${date}`, signal ? { signal } : {});
  }

  getTrends(days = 30, signal?: AbortSignal): Promise<TrendsResponse> {
    return this.request(`/api/dashboard/trends?days=${days}`, signal ? { signal } : {});
  }

  getMiStatus(signal?: AbortSignal): Promise<MiStatusResponse> {
    return this.request('/api/mi/status', signal ? { signal } : {});
  }

  updateMiRegion(region: string): Promise<{ ok: boolean; region: string; healthHost: string }> {
    return this.request('/api/mi/region', {
      method: 'PUT',
      body: JSON.stringify({ region }),
    });
  }

  loginMiPassword(payload: {
    email?: string;
    password?: string;
    challengeId?: string;
    captchaCode?: string;
  }): Promise<{
    ok: boolean;
    userId?: string;
    region?: string;
    challenge?: {
      type: 'otp' | 'captcha';
      challengeId: string;
      message: string;
      channel?: 'email' | 'phone';
      availableChannels?: Array<'email' | 'phone'>;
      maskedTarget?: string;
      notificationUrl?: string;
      captchaImageBase64?: string;
      otpSendNeedsCaptcha?: boolean;
    };
  }> {
    return this.request('/api/mi/login/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  verifyMiOtp(
    challengeId: string,
    code: string,
  ): Promise<{ ok: boolean; userId: string; region: string }> {
    return this.request('/api/mi/login/otp', {
      method: 'POST',
      body: JSON.stringify({ challengeId, code }),
    });
  }

  resendMiOtp(
    challengeId: string,
    options?: { channel?: 'email' | 'phone'; captchaCode?: string },
  ): Promise<{
    ok: boolean;
    sent?: boolean;
    channel?: 'email' | 'phone';
    availableChannels?: Array<'email' | 'phone'>;
    maskedTarget: string;
    captchaImageBase64?: string;
    otpSendNeedsCaptcha?: boolean;
    message?: string;
  }> {
    return this.request('/api/mi/login/otp/resend', {
      method: 'POST',
      body: JSON.stringify({
        challengeId,
        ...(options?.channel ? { channel: options.channel } : {}),
        ...(options?.captchaCode ? { captchaCode: options.captchaCode } : {}),
      }),
    });
  }

  logoutMi(): Promise<{ ok: boolean }> {
    return this.request('/api/mi/logout', { method: 'POST' });
  }

  syncNow(days = 7): Promise<{ ok: boolean; result: Record<string, number> }> {
    return this.request('/api/sync/now', {
      method: 'POST',
      body: JSON.stringify({ days }),
    });
  }

  getSettings(): Promise<{ profile: UserProfileSettings; timeZone: string }> {
    return this.request('/api/settings');
  }

  updateSettings(profile: Partial<UserProfileSettings>): Promise<{ profile: UserProfileSettings }> {
    return this.request('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(profile),
    });
  }

  getAccount(): Promise<AccountInfoResponse> {
    return this.request('/api/account');
  }

  updateAccount(patch: {
    displayName?: string;
    username?: string;
    currentPassword?: string;
    newPassword?: string;
  }): Promise<{ ok: boolean; user: AuthUser; token?: string }> {
    return this.request('/api/account', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  rotatePersonalToken(): Promise<{ ok: boolean; personalApiToken: string }> {
    return this.request('/api/account/token/rotate', { method: 'POST' });
  }

  listUsers(): Promise<{ users: FamilyMemberSummary[] }> {
    return this.request('/api/users');
  }

  createUser(payload: {
    username: string;
    displayName: string;
    password?: string;
    role?: UserRole;
  }): Promise<{ ok: boolean; user: AuthUser }> {
    return this.request('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateUser(
    id: string,
    payload: {
      username?: string;
      displayName?: string;
      password?: string;
      role?: UserRole;
    },
  ): Promise<{ ok: boolean; user: AuthUser; token?: string }> {
    return this.request(`/api/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteUser(id: string): Promise<{ ok: boolean }> {
    return this.request(`/api/users/${id}`, { method: 'DELETE' });
  }

  switchUser(userId: string): Promise<{ ok: boolean; token: string; user: AuthUser }> {
    return this.request('/api/auth/switch', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  }
}
