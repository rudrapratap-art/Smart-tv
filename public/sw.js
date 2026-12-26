const CACHE = "smart-classroom-shell-v5";
const SHELL = ["/", "/index.html", "/quiz.html", "/style.css", "/app.js", "/quiz.js", "/quiz.css", "/manifest.webmanifest", "/advanced-classroom.js", "/ai-format.js", "/offline.html", "/offline.js", "/battle.html", "/battle.js"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(request).then(hit => hit || caches.match("/index.html"))));
    return;
  }
  event.respondWith(caches.match(request).then(hit => hit || fetch(request).then(response => {
    if (response.ok && (request.destination === "script" || request.destination === "style" || request.destination === "document")) {
      const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(request, copy));
    }
    return response;
  })));
});
