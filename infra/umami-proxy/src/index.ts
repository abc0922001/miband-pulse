const UPSTREAM_SCRIPT_URL = 'https://cloud.umami.is/script.js';
const UPSTREAM_COLLECT_URL = 'https://gateway.umami.is/api/send';
const MAX_PAYLOAD_BYTES = 32 * 1024;
const ALLOWED_WEBSITE_IDS = new Set([
  'ce747077-7657-4d7a-bb01-34db0f8cce28',
]);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, x-umami-cache, x-umami-website-id, x-umami-hostname',
  'Access-Control-Max-Age': '86400',
};

function withCors(headers: Headers): Headers {
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return headers;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // 1. Neutral tracker script endpoint: GET/HEAD /np/x.js
    if (url.pathname === '/np/x.js' && (request.method === 'GET' || request.method === 'HEAD')) {
      try {
        const upstream = await fetch(UPSTREAM_SCRIPT_URL, {
          method: 'GET',
          cf: {
            cacheTtlByStatus: { '200-299': 3600, '400-599': 0 },
            cacheEverything: true,
          },
        });

        const headers = new Headers();
        headers.set('Content-Type', 'application/javascript; charset=utf-8');
        headers.set('Access-Control-Allow-Origin', '*');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set(
          'Cache-Control',
          upstream.ok
            ? 'public, max-age=3600, stale-while-revalidate=86400, stale-if-error=86400'
            : 'no-store',
        );

        return new Response(request.method === 'HEAD' ? null : upstream.body, {
          status: upstream.status,
          headers,
        });
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'proxy_script_error',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return new Response('/* upstream unavailable */', {
          status: 502,
          headers: {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
          },
        });
      }
    }

    // 2. CORS preflight for collector endpoint (needed by Capacitor WebView, self-hosted & workers.dev)
    if (url.pathname === '/np/api/send' && request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
      });
    }

    // 3. Collector proxy endpoint: POST /np/api/send
    if (url.pathname === '/np/api/send' && request.method === 'POST') {
      const contentType = request.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('application/json')) {
        return new Response(JSON.stringify({ error: 'unsupported media type' }), {
          status: 415,
          headers: withCors(new Headers({ 'Content-Type': 'application/json' })),
        });
      }

      const contentLength = Number(request.headers.get('content-length') || '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_PAYLOAD_BYTES) {
        return new Response(JSON.stringify({ error: 'payload too large' }), {
          status: 413,
          headers: withCors(new Headers({ 'Content-Type': 'application/json' })),
        });
      }

      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > MAX_PAYLOAD_BYTES) {
        return new Response(JSON.stringify({ error: 'payload too large' }), {
          status: 413,
          headers: withCors(new Headers({ 'Content-Type': 'application/json' })),
        });
      }

      let websiteId: string | undefined;
      try {
        const parsed = JSON.parse(rawBody) as { payload?: { website?: unknown } };
        if (typeof parsed?.payload?.website === 'string') {
          websiteId = parsed.payload.website;
        }
      } catch {
        return new Response(JSON.stringify({ error: 'invalid json' }), {
          status: 400,
          headers: withCors(new Headers({ 'Content-Type': 'application/json' })),
        });
      }

      const headerWebsiteId = request.headers.get('x-umami-website-id');
      if (
        !websiteId ||
        !ALLOWED_WEBSITE_IDS.has(websiteId) ||
        (headerWebsiteId && headerWebsiteId !== websiteId)
      ) {
        return new Response(JSON.stringify({ error: 'forbidden' }), {
          status: 403,
          headers: withCors(
            new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
          ),
        });
      }

      const forwardHeaders = new Headers();
      forwardHeaders.set('content-type', contentType);
      const userAgent = request.headers.get('user-agent');
      if (userAgent) forwardHeaders.set('user-agent', userAgent);
      const acceptLanguage = request.headers.get('accept-language');
      if (acceptLanguage) forwardHeaders.set('accept-language', acceptLanguage);
      const umamiCache = request.headers.get('x-umami-cache');
      if (umamiCache) forwardHeaders.set('x-umami-cache', umamiCache);
      if (headerWebsiteId) forwardHeaders.set('x-umami-website-id', headerWebsiteId);
      const umamiHostname = request.headers.get('x-umami-hostname');
      if (umamiHostname) forwardHeaders.set('x-umami-hostname', umamiHostname);
      const clientIp = request.headers.get('cf-connecting-ip');
      if (clientIp) forwardHeaders.set('x-forwarded-for', clientIp);

      try {
        const upstream = await fetch(UPSTREAM_COLLECT_URL, {
          method: 'POST',
          headers: forwardHeaders,
          body: rawBody,
        });

        const respHeaders = new Headers();
        const upstreamCt = upstream.headers.get('content-type');
        if (upstreamCt) respHeaders.set('content-type', upstreamCt);
        respHeaders.set('cache-control', 'no-store');
        withCors(respHeaders);

        return new Response(upstream.body, {
          status: upstream.status,
          headers: respHeaders,
        });
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'proxy_collect_error',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        return new Response(JSON.stringify({ error: 'upstream unavailable' }), {
          status: 502,
          headers: withCors(
            new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
          ),
        });
      }
    }

    return new Response('not found', {
      status: 404,
      headers: { 'Cache-Control': 'no-store' },
    });
  },
} satisfies ExportedHandler;
