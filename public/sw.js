const CACHE_NAME = "desenrola-ai-shell-v4";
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

// ── Web Push Notification Receiver ──
self.addEventListener("push", (event) => {
  let payload = {
    title: "Desenrola AI",
    body: "Você tem um novo lembrete no aplicativo.",
    url: "/#/transacoes",
    tag: "desenrola-push",
    type: "custom",
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        ...payload,
        ...parsed,
      };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  const targetUrl = payload.url || payload.target_url || "/#/transacoes";
  const options = {
    body: payload.body,
    icon: "./pwa-192x192.png",
    badge: "./pwa-192x192.png",
    tag: payload.tag || `desenrola-${payload.type || "notice"}-${Date.now()}`,
    renotify: true,
    vibrate: [180, 80, 180],
    requireInteraction: payload.type === "due_date",
    data: {
      url: targetUrl,
      notificationId: payload.notificationId || null,
      type: payload.type || "custom",
    },
    actions: [
      {
        action: "open",
        title: payload.type === "due_date" ? "Ver Pagamentos" : "Abrir App",
      },
    ],
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

// ── Notification Click: Focus existing PWA window or open target route ──
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const rawTarget = (event.notification.data && event.notification.data.url) || "/#/transacoes";
  const targetUrl = new URL(rawTarget, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (new URL(client.url).origin === self.location.origin && "focus" in client) {
            await client.focus();
            if ("navigate" in client) {
              try {
                await client.navigate(targetUrl);
              } catch {
                client.postMessage({ type: "PUSH_NAVIGATE", url: rawTarget });
              }
            } else {
              client.postMessage({ type: "PUSH_NAVIGATE", url: rawTarget });
            }
            return;
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});
