// DecExam service worker -- exists for exactly one purpose: a student
// taking an exam can reload or reopen the browser while genuinely
// offline and still see the exam page, instead of the browser's own
// "no internet" error.
//
// Registered at scope "/" (see ../src/registerServiceWorker.ts for why
// narrower registration isn't achievable given this app's routes), but
// the actual caching behavior below only ever applies to three specific,
// individually-justified cases -- everything else passes through to a
// plain, unintercepted fetch. Registration breadth and behavioral scope
// are deliberately different things here.
// Bump this to purge every cached asset on the next activation. The
// `activate` handler below deletes any cache whose name isn't this one,
// so changing the name is the only way a stale chunk ever leaves the
// cache -- and stale chunks are reachable: `/assets/*.js` below is
// cache-first, so a browser that serves a stale `index.html` from its own
// HTTP cache (which happens when revalidation fails on a bad connection)
// gets the old chunk hashes, finds them all here, and runs an entire old
// build with no network involved. v2 clears the CNIC-era builds.
const CACHE_NAME = "decexam-cache-v2";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name)))
    )
  );
  self.clients.claim();
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function networkFirstWithCacheFallback(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // never intercept a write

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // Content-hashed JS/CSS chunks -- immutable by construction (a given
  // hash's content never changes), so cache-first is safe from ANY page,
  // not just the exam-take route. This is what makes the app shell
  // fallback below actually renderable offline: by the time a student
  // has loaded /take once online, every chunk it needs is already here.
  if (sameOrigin && /^\/assets\/.+\.(js|css)$/.test(url.pathname)) {
    event.respondWith(cacheFirst(req));
    return;
  }

  // The encrypted question-paper fetch -- also content-addressed
  // (storage.ts/api/storage/[key].ts key by a SHA-256 of the bytes), so
  // the same cache-first reasoning applies.
  if (sameOrigin && /^\/api\/storage\//.test(url.pathname)) {
    event.respondWith(cacheFirst(req));
    return;
  }

  // The exam-taking page's own navigation, and ONLY that exact path --
  // network-first (so a normal online reload always gets the current
  // build, and the cached copy is refreshed on every successful visit),
  // falling back to whatever shell was last cached only when the network
  // request itself fails. Every sibling route under the same /session/:pda
  // prefix (dashboard, register, audit, results, certificate) does NOT
  // match this and is never cached -- this regex, not registration
  // scope, is what keeps this feature confined to the exam-take page.
  if (req.mode === "navigate" && /^\/session\/[^/]+\/take$/.test(url.pathname)) {
    event.respondWith(networkFirstWithCacheFallback(req));
    return;
  }

  // Everything else: untouched. No precaching, no offline fallback --
  // this service worker is deliberately narrow, not a full-site
  // offline-first cache.
});
