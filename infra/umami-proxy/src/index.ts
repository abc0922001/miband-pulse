const UPSTREAM_SCRIPT_URL = 'https://cloud.umami.is/script.js';
const UPSTREAM_COLLECT_URL = 'https://gateway.umami.is/api/send';
const MAX_PAYLOAD_BYTES = 32 * 1024;
const UPSTREAM_TIMEOUT_MS = 8_000;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const ALLOWED_WEBSITE_IDS = new Set([
  'ce747077-7657-4d7a-bb01-34db0f8cce28',
]);

async function readTextWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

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
          redirect: 'manual',
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          cf: {
            cacheTtlByStatus: { '200-299': 3600, '400-599': 0 },
            cacheEverything: true,
          },
        });

        const headers = new Headers();
        headers.set('Content-Type', 'application/javascript; charset=utf-8');
        headers.set('Access-Control-Allow-Origin', '*');
        headers.set('X-Content-Type-Options', 'nosniff');
        const scriptOk = upstream.status === 200;
        headers.set(
          'Cache-Control',
          scriptOk
            ? 'public, max-age=3600, stale-while-revalidate=86400, stale-if-error=86400'
            : 'no-store',
        );

        if (!scriptOk) {
          await upstream.body?.cancel();
          return new Response(request.method === 'HEAD' ? null : '/* upstream unavailable */', {
            status: 502,
            headers,
          });
        }
        if (request.method === 'HEAD') {
          await upstream.body?.cancel();
          return new Response(null, { status: 200, headers });
        }

        return new Response(upstream.body, {
          status: 200,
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
            'X-Content-Type-Options': 'nosniff',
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
      const mimeEssence = contentType.split(';')[0].trim().toLowerCase();
      if (mimeEssence !== 'application/json') {
        return new Response(JSON.stringify({ error: 'unsupported media type' }), {
          status: 415,
          headers: withCors(
            new Headers({
              'Content-Type': 'application/json',
              'X-Content-Type-Options': 'nosniff',
            }),
          ),
        });
      }

      const contentLength = Number(request.headers.get('content-length') || '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_PAYLOAD_BYTES) {
        return new Response(JSON.stringify({ error: 'payload too large' }), {
          status: 413,
          headers: withCors(
            new Headers({
              'Content-Type': 'application/json',
              'X-Content-Type-Options': 'nosniff',
            }),
          ),
        });
      }

      const rawBody = await readTextWithLimit(request, MAX_PAYLOAD_BYTES);
      if (rawBody === null) {
        return new Response(JSON.stringify({ error: 'payload too large' }), {
          status: 413,
          headers: withCors(
            new Headers({
              'Content-Type': 'application/json',
              'X-Content-Type-Options': 'nosniff',
            }),
          ),
        });
      }

      let websiteId: string | undefined;
      let eventType: string | undefined;
      try {
        const parsed = JSON.parse(rawBody) as { type?: unknown; payload?: { website?: unknown } };
        if (typeof parsed?.type === 'string') {
          eventType = parsed.type;
        }
        if (typeof parsed?.payload?.website === 'string') {
          websiteId = parsed.payload.website;
        }
      } catch {
        return new Response(JSON.stringify({ error: 'invalid json' }), {
          status: 400,
          headers: withCors(
            new Headers({
              'Content-Type': 'application/json',
              'X-Content-Type-Options': 'nosniff',
            }),
          ),
        });
      }

      const headerWebsiteId = request.headers.get('x-umami-website-id');
      if (
        eventType !== 'event' ||
        !websiteId ||
        !ALLOWED_WEBSITE_IDS.has(websiteId) ||
        (headerWebsiteId && headerWebsiteId !== websiteId)
      ) {
        return new Response(JSON.stringify({ error: 'forbidden' }), {
          status: 403,
          headers: withCors(
            new Headers({
              'Content-Type': 'application/json',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store',
            }),
          ),
        });
      }

      const forwardHeaders = new Headers();
      forwardHeaders.set('content-type', 'application/json');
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
          redirect: 'manual',
          headers: forwardHeaders,
          body: rawBody,
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });

        const respHeaders = new Headers();
        respHeaders.set('content-type', 'application/json; charset=utf-8');
        respHeaders.set('cache-control', 'no-store');
        respHeaders.set('x-content-type-options', 'nosniff');
        withCors(respHeaders);

        if (upstream.status >= 300 && upstream.status < 400) {
          await upstream.body?.cancel();
          return new Response(JSON.stringify({ error: 'upstream redirect rejected' }), {
            status: 502,
            headers: respHeaders,
          });
        }
        if (NULL_BODY_STATUSES.has(upstream.status)) {
          await upstream.body?.cancel();
          return new Response(null, { status: upstream.status, headers: respHeaders });
        }
        if (!upstream.ok) {
          await upstream.body?.cancel();
          return new Response(JSON.stringify({ error: 'upstream rejected event' }), {
            status: upstream.status >= 500 ? 502 : upstream.status,
            headers: respHeaders,
          });
        }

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
            new Headers({
              'Content-Type': 'application/json',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store',
            }),
          ),
        });
      }
    }

    return new Response('not found', {
      status: 404,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  },
} satisfies ExportedHandler;
