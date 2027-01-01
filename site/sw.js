const root = new URL(self.registration.scope);
const prefix = 'yexi-' + root.pathname + '-';
const cacheName = prefix + '__SHELL_VERSION__';
const shell = [
  './',
  'index.html',
  'course.html',
  'shelf.html',
  'assets/style.css',
  'assets/discovery.css',
  'assets/shelf.css',
  'assets/logo.png',
  'assets/app.mjs',
  'assets/search.mjs',
  'assets/query.mjs',
  'assets/pinyin-table.mjs',
  'assets/review.mjs',
  'assets/discovery.mjs',
  'assets/shelf.mjs',
  'assets/shelf-store.mjs',
  'assets/shelf-review.mjs',
  'assets/shelf-page.mjs',
  'assets/mode.mjs',
  'assets/announcements.mjs',
  'assets/offline.mjs',
  'assets/health-evidence.mjs',
  'assets/course-aliases.mjs',
  'data/site/index.json',
  'data/site/resources.json',
];
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const c = await caches.open(cacheName);
      await c.addAll(shell.map((p) => new URL(p, root)));
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith(prefix) && name !== cacheName) {
          const old = await caches.open(name);
          const fresh = await caches.open(cacheName);
          for (const r of await old.keys())
            if (new URL(r.url).pathname.startsWith(root.pathname + 'data/site/courses/'))
              await fresh.put(r, await old.match(r));
          await caches.delete(name);
        }
      await self.clients.claim();
    })(),
  ),
);
let disabled = false;
self.addEventListener('message', (e) => {
  if (e.data === 'disable') disabled = true;
});
self.addEventListener('fetch', (event) => {
  const request = event.request,
    url = new URL(request.url);
  if (
    disabled ||
    request.method !== 'GET' ||
    url.origin !== root.origin ||
    !url.pathname.startsWith(root.pathname)
  )
    return;
  const path = url.pathname.slice(root.pathname.length);
  if (
    !shell.includes(path || './') &&
    !/^data\/site\/courses\/[^/]+\.json$/.test(path) &&
    !/^assets\/fonts\/[^/]+\.woff2$/.test(path)
  )
    return;
  url.search = '';
  url.hash = '';
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      let response;
      try {
        response = await fetch(request);
      } catch (e) {
        const saved = await cache.match(url);
        if (saved) return saved;
        throw e;
      }
      if (response.ok && response.type === 'basic' && !response.redirected && !disabled) {
        try {
          await cache.put(url, response.clone());
        } catch (e) {
          console.warn('无法缓存页面', e);
        }
      } else if (response.status === 404) await cache.delete(url);
      return response;
    })(),
  );
});
