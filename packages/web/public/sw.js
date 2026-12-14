const CACHE_NAME = 'miband-pulse-shell-v7';

function getScopeBaseUrl() {
  const scope = (self.registration && self.registration.scope) || self.location.href;
  return scope.endsWith('/') ? scope : `${scope}/`;
}

function getPrecacheUrls() {
  const base = getScopeBaseUrl();
  return ['./', './index.html', './manifest.webmanifest', './apple-touch-icon.png', './icon-192.png', './icon.svg'].map(
    (rel) => new URL(rel, base).href,
  );
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(getPrecacheUrls()).catch(() => undefined)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('miband-pulse-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      ),
      self.clients.claim(),
    ]),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never intercept cross-origin requests (e.g. GitHub Releases API) or live backend API calls
  if (
    url.origin !== self.location.origin ||
    url.pathname.includes('/api/') ||
    event.request.method !== 'GET'
  ) {
    return;
  }
  const isHashedAsset = url.pathname.includes('/assets/');
  if (isHashedAsset) {
    // Cache-first for Vite content-hashed immutable bundles (/assets/*)
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        try {
          const res = await fetch(event.request);
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          // Never cache SPA HTML fallback pages under JS/CSS asset URLs.
          if (res.status === 200 && res.type === 'basic' && !ct.includes('text/html')) {
            event.waitUntil(cache.put(event.request, res.clone()).catch(() => undefined));
          }
          return res;
        } catch {
          return Response.error();
        }
      }),
    );
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        // Cache only full HTTP 200 same-origin responses (never 206 partial content)
        if (res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          event.waitUntil(
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(event.request, copy))
              .catch(() => undefined),
          );
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(event.request, { cacheName: CACHE_NAME });
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          const base = getScopeBaseUrl();
          const shell =
            (await caches.match(new URL('./', base).href, { cacheName: CACHE_NAME })) ||
            (await caches.match(new URL('./index.html', base).href, { cacheName: CACHE_NAME }));
          if (shell) return shell;
        }
        return Response.error();
      }),
  );
});
