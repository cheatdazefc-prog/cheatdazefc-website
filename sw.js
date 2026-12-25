const C = "cdfc";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(clients.claim()));
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
  e.respondWith(fetch(r, { cache: "no-cache" }).then(a => {
    if (a.ok) { const b = a.clone(); e.waitUntil(caches.open(C).then(c => c.put(r, b))); }
    return a;
  }).catch(async x => { const m = await caches.match(r, { ignoreSearch: r.mode === "navigate" }); if (m) return m; throw x; }));
});
