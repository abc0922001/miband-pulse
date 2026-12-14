import { MiDataClient } from '../client.js';
import { fetchHttpTransport, type MiHttpTransport } from '../http.js';
import { ALL_MI_REGIONS, type MiCredentials, normalizeMiRegion } from '../types.js';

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
