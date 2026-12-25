const CACHE_NAME = "desenrola-ai-shell-v1";
const PRECACHE_URLS = [
  "./",
  "./manifest.webmanifest",
  "./favicon.svg",
  "./pwa-192x192.png",
  "./pwa-512x512.png",
  "./apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined)
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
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

  // Never intercept cross-origin requests (e.g., Supabase API/Auth, external fonts)
  if (url.origin !== self.location.origin) return;

  // Never intercept Vite dev server HMR / module endpoints
  if (
    url.pathname.includes("/@") ||
    url.pathname.includes("/src/") ||
    url.pathname.includes("/node_modules/")
  ) {
    return;
  }

  // Network-first with cache fallback so updates arrive immediately
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === "basic") {
          const responseClone = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(request, responseClone))
            .catch(() => undefined);
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const shell = await caches.match("./");
          if (shell) return shell;
        }
        return Response.error();
      })
  );
});
