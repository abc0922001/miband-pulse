import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { BearerAuthManager } from './auth/bearer.js';
import { PulseDatabase } from './storage/db.js';
import { resolveMasterKey } from './storage/secret.js';
import { SyncScheduler } from './sync/scheduler.js';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveStaticWebDir(): string | undefined {
  const candidates = [
    path.resolve(__dirname, '../../web/dist'),
    path.resolve(process.cwd(), 'packages/web/dist'),
    path.resolve(process.cwd(), '../web/dist'),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
}

function main(): void {
  const config = loadConfig();
  const masterKey = resolveMasterKey(config.dataDir, config.appSecret);
  const dbPath = path.join(config.dataDir, 'miband-pulse.db');
  const db = new PulseDatabase(dbPath, masterKey);
  const auth = new BearerAuthManager({
    password: config.apiAuthPassword,
    staticAccessToken: config.apiAccessToken,
    signingKey: masterKey,
    db,
  });
  const scheduler = new SyncScheduler(db, config.timeZone, config.syncIntervalMinutes);
  scheduler.start();

  const staticWebDir = resolveStaticWebDir();
  const app = createApp({ config, db, auth, scheduler, staticWebDir });

  const server = serve(
    {
      fetch: app.fetch,
      port: config.port,
      hostname: config.host,
    },
    (info) => {
      console.log(`[MiBand Pulse] Server running on http://${info.address}:${info.port}`);
      console.log(`[MiBand Pulse] Data directory: ${config.dataDir}`);
      console.log(
        `[MiBand Pulse] Auth protection: ${auth.isAuthRequired() ? 'ENABLED (Bearer)' : 'DISABLED (set API_AUTH_PASSWORD for remote access)'}`,
      );
      if (config.host === '0.0.0.0' && !auth.isAuthRequired()) {
        console.warn(
          '[MiBand Pulse] WARNING: Server is listening on 0.0.0.0 with authentication DISABLED! Set API_AUTH_PASSWORD or bind to 127.0.0.1 before exposing to a network.',
        );
      }
      if (staticWebDir) {
        console.log(`[MiBand Pulse] Serving built PWA from ${staticWebDir}`);
      }
    },
  );

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    scheduler.stop();
    scheduler.invalidateAllSyncs();
    const forceTimer = setTimeout(() => {
      try {
        db.close();
      } catch {
        // ignore close error on forced exit
      }
      process.exit(0);
    }, 5000);
    forceTimer.unref?.();
    server.close(() => {
      clearTimeout(forceTimer);
      try {
        db.close();
      } catch {
        // ignore close error
      }
      process.exit(0);
    });
    (server as { closeIdleConnections?: () => void }).closeIdleConnections?.();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
