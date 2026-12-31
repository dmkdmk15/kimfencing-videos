const SHELL_CACHE = "bout-analyzer-shell-v2";
const PRECACHE_URLS = [
  "/",
  "/loading-lunge-natalie.webp",
  "/loading-lunge-rylie.webp",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/forbidden") return;

  // Navigation requests: fast 200ms network race so warm starts get the latest HTML,
  // while cold starts immediately serve the cached fencer-animation shell while Cloud Run wakes up.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const cached = await cache.match("/");

        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === "basic") {
              cache.put("/", response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);

        if (!cached) {
          const networkResp = await networkPromise;
          return networkResp || Response.error();
        }

        const fastWinner = await Promise.race([
          networkPromise,
          new Promise((resolve) => setTimeout(() => resolve(null), 200)),
        ]);

        if (fastWinner) {
          return fastWinner;
        }

        // Keep updating the cached shell in the background while returning cached immediately.
        event.waitUntil(networkPromise);
        return cached;
      })()
    );
    return;
  }

  // Hashed Vite assets and loading animations: cache-first for instant startup.
  const isCacheableStatic =
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/loading-lunge-");

  if (isCacheableStatic) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok && response.type === "basic") {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })
    );
  }
});
