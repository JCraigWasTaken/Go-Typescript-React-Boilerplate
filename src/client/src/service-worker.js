// The app's own service worker (issue #31 option 3) - no imports, no
// build-time libraries. plugin/emit-service-worker.ts replaces the two
// placeholder comments below with the precache manifest (the emitted,
// content-hashed assets plus index.html) and a build id derived from
// index.html's bytes, then writes this file to build/service-worker.js.
//
// Kept from the workbox version it replaces: the SKIP_WAITING message
// contract (registration.waiting.postMessage({type:'SKIP_WAITING'})) and
// App-Shell navigation (offline loads serve the cached index.html).
/* eslint-disable no-undef -- service-worker global scope (self, caches,
   clients, fetch); the file must stay plain JS with no imports, so there
   are no module declarations to lean on. */

const PRECACHE_MANIFEST = /*__PRECACHE_MANIFEST__*/ [];
const BUILD_ID = '/*__BUILD_ID__*/';
const CACHE_NAME = `app-shell-${BUILD_ID}`;

// Precache the build, but do NOT skipWaiting here: a waiting worker is
// activated only when the app posts SKIP_WAITING (see above), so open tabs
// finish on the old build before the new one takes over.
self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_MANIFEST.map(entry => entry.url)))
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(
          keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
        )
      )
      .then(() => clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== self.location.origin) {
    return; // never touch POSTs (the /api mutations) or cross-origin requests
  }

  // App-Shell navigations: serve the cached index.html (offline entry point),
  // same exemptions as the workbox route had: /_ paths and file-like paths.
  const looksLikeFile = /\/[^/?]+\.[^/]+$/.test(url.pathname);
  if (
    request.mode === 'navigate' &&
    !url.pathname.startsWith('/_') &&
    !looksLikeFile
  ) {
    event.respondWith(
      caches.match('/index.html').then(cached => cached || fetch(request))
    );
    return;
  }

  // Everything else same-origin: cache-first for precached assets, network
  // fallback for the rest (/api, runtime-fetched files). Not filling the
  // cache from the network on purpose: only build-keyed entries live in the
  // build cache, so activate's old-cache sweep really means "old build".
  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request))
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
