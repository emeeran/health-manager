// Service worker for the Family Health Manager PWA.
//
// IMPORTANT: API responses (/api/*) are deliberately NEVER cached. This is a
// health-records app — serving stale lab results, medication lists, or AI
// insights would be actively harmful. Only the static app shell (HTML/JS/CSS)
// is cached, so the UI loads fast and survives a flaky network while every
// data request always hits the server.
// Bump to evict every older cache on activate (v1 kept a stale logo).
const CACHE_NAME = "fhm-shell-v2";
const PRECACHE_URLS = ["/", "/index.html"];

// Install — precache the app shell. We do NOT call skipWaiting() here: the
// page prompts the user ("Update available") and sends { type:
// "SKIP_WAITING" } when they accept, so an in-flight action isn't disrupted
// by the app swapping to a new version mid-session.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
});

// Activate — evict ALL caches that aren't the current version and take
// control of any open clients.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Allow the page to activate a waiting update on demand (after the user
// accepts the "Update available" toast).
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Only handle same-origin GETs.
  if (request.method !== "GET") return;
  if (!request.url.startsWith(self.location.origin)) return;

  // API requests: never intercept — always go to the network.
  if (request.url.includes("/api/")) return;

  // Navigation: network-first, fall back to the cached app shell offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches
          .match(request)
          .then((r) => r || caches.match("/") || caches.match("/index.html")),
      ),
    );
    return;
  }

  // Hashed build output (/assets/*): cache-first. Vite puts a content hash
  // in these names, so a cached hit is always the right version. Never cache
  // an HTML fallback as JS/CSS — that happens when a hashed chunk is gone
  // after a deploy; serve a 404 so the app can recover via a reload rather
  // than executing HTML as a script.
  const url = new URL(request.url);
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const contentType = response.headers.get("content-type") || "";
            if (
              request.url.match(/\.(js|css)$/) &&
              contentType.includes("text/html")
            ) {
              return new Response("Not Found", {
                status: 404,
                statusText: "Not Found",
              });
            }
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        });
      }),
    );
    return;
  }

  // Other static files (the logo, icons, manifest) keep the same name when
  // they change: network-first, so a new logo shows at once, with the cached
  // copy for offline use.
  if (url.pathname.match(/\.(png|jpg|jpeg|gif|svg|ico|webmanifest|json)$/)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then((r) => r || new Response("", { status: 504 })),
        ),
    );
  }
});
