# Umami Fallback Edge Proxy (Cloudflare Worker)

Standalone Cloudflare Worker (`mp-edge`) used **only as a fallback** when direct requests to Umami Cloud (`cloud.umami.is` / `gateway.umami.is`) are blocked by browser ad blockers or DNS filters. Normal unblocked traffic goes straight to Umami Cloud with zero Worker usage.

## Endpoints

- `GET /np/x.js` — Edge-cached proxy for `https://cloud.umami.is/script.js` (`1h` cache + `24h` `stale-while-revalidate` / `stale-if-error`)
- `POST /np/api/send` — Validates JSON payload (≤ 32 KB) and `ALLOWED_WEBSITE_IDS`, forwards visitor IP (`cf-connecting-ip` → `x-forwarded-for`), `User-Agent`, `Accept-Language`, and Umami headers to `https://gateway.umami.is/api/send`
- `OPTIONS /np/api/send` — CORS preflight for web / Capacitor WebView clients

## Deploy

This directory is intentionally kept outside the root npm `workspaces` so the main app, tests, and Docker build stay untouched.

```bash
cd infra/umami-proxy
npm install
npx cf auth login   # once per machine
npm run dry-run     # verify build & config
npm run deploy      # deploy to Cloudflare Workers
```

If your Cloudflare account has multiple accounts, pass `CLOUDFLARE_ACCOUNT_ID=<account-id>`.
