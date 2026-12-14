import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  timeZone: string;
  apiAuthPassword: string;
  apiAccessToken: string;
  appSecret: string;
  corsOrigin: string;
  trustProxy?: boolean;
  syncIntervalMinutes: number;
}

function validateTimeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return tz;
  } catch {
    throw new Error(`Invalid TZ environment variable "${tz}". Expected a valid IANA timezone (e.g. Asia/Taipei, UTC).`);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.PORT ?? 3000) || 3000;
  const syncRaw = env.SYNC_INTERVAL_MINUTES;
  const syncIntervalMinutes =
    syncRaw !== undefined && syncRaw !== '' ? Math.max(0, Number(syncRaw) || 0) : 60;
  const timeZone = validateTimeZone(env.TZ?.trim() || 'Asia/Taipei');

  return {
    port,
    host: env.HOST?.trim() || '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR?.trim() || './data'),
    timeZone,
    apiAuthPassword: env.API_AUTH_PASSWORD ?? '',
    apiAccessToken: env.API_ACCESS_TOKEN?.trim() || '',
    appSecret: env.APP_SECRET?.trim() || '',
    // Disabled (same-origin only) by default; explicitly set CORS_ORIGIN to opt in.
    corsOrigin: env.CORS_ORIGIN?.trim() ?? '',
    trustProxy: /^(1|true|yes)$/i.test(env.TRUST_PROXY?.trim() ?? ''),
    syncIntervalMinutes,
  };
}
