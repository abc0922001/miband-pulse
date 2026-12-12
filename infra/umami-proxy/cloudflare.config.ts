import { defineConfig } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();

export default defineConfig({
  ...(accountId ? { accountId } : {}),
  worker: {
    name: 'mp-edge',
    entrypoint,
    compatibilityDate: '2026-12-12',
    compatibilityFlags: ['nodejs_compat'],
    workersDev: true,
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
  },
});
