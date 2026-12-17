// Календарь жизни — service worker.
// Оболочка (страница, скрипты, стили, иконки) — из кеша сразу, свежая версия докачивается в фоне
// (stale-while-revalidate): повторное открытие не ждёт медленный туннель.
// Файлы с ?v=<хэш> не меняются никогда — только из кеша. API — сначала сеть, без сети — последний ответ.
// Запись (POST) мимо кеша.
'use strict';
// версия: поднять — телефон выбросит старый кеш оболочки и API (lc-2: 17.12.2026, высота на iOS и смена адреса туннеля;
// lc-3: 17.12.2026, постоянный адрес API — Tailscale Funnel; lc-4: 18.12.2026, смены v4 — сразу новая оболочка;
// lc-5: 18.12.2026, стиль смен v5 — день и ночь в форме «дороги»; lc-6: 18.12.2026, счётчики генералов и весь экран; lc-7: 18.12.2026, рекорды — чистые дни, trusted для табака/сахара; lc-8: 18.12.2026, v6.2 — счётчики под сеткой месяца;
// lc-9: 18.12.2026, v7 — дизайн-система «Годжо», тёмно-фиолетовая палитра; lc-10: 18.12.2026, v7.1 — ночная смена штриховкой;
// lc-11: 20.12.2026, v8 — Кодекс, бафф 🎼 Когерентность, триггеры срывов)
const V = 'lc-11';
const SHELL = V + '-shell', API = V + '-api';
const ROOT = new URL('./', self.registration.scope).href;
const STATIC = /\.(?:js|css|png|webmanifest)$/;
// страница своя, а не заглушка туннеля (serveo / localhost.run показывают свои HTML-страницы)
const isApp = html => html.includes('id="stage"');

async function putPage(c, r) {
  const html = await r.text();
  if (!r.ok || !isApp(html)) return null;
  // новый ответ без флага «был редирект» — iOS не отдаёт такие на переход по ссылке
  const res = new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  await c.put(ROOT, res.clone());
  return { html, res };
}

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    const p = await putPage(c, await fetch(ROOT, { cache: 'no-cache', credentials: 'same-origin' }));
    if (!p) return;
    const urls = [...p.html.matchAll(/(?:src|href)="([^"#:]+)"/g)].map(m => m[1]).filter(u => STATIC.test(u.split('?')[0]));
    await Promise.all(urls.map(u => c.add(new URL(u, ROOT).href).catch(() => {})));
  })().catch(() => {}));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!k.startsWith(V + '-')) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function page(req, e) {
  const c = await caches.open(SHELL);
  const hit = await c.match(ROOT);
  const fresh = fetch(ROOT, { cache: 'no-cache', credentials: 'same-origin' }).then(r => putPage(c, r)).catch(() => null);
  if (hit) { e.waitUntil(fresh); return hit; }
  const p = await fresh;
  return p ? p.res : fetch(req);
}

async function asset(req, url, e) {
  const c = await caches.open(SHELL);
  const hit = await c.match(req, { ignoreVary: true });
  if (hit && url.searchParams.has('v')) return hit; // хэш в адресе — файл не меняется
  const fresh = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; });
  if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
  return fresh;
}

// ключ кеша API без адреса туннеля (он меняется), чтобы старые ответы годились и с нового адреса
const apiKey = url => self.location.origin + '/__api' + url.pathname.slice(url.pathname.indexOf('/api/')) + url.search;
async function api(req, url) {
  const c = await caches.open(API);
  try {
    const r = await fetch(req);
    if (r.ok) { c.put(apiKey(url), r.clone()); return r; }
    if (r.status < 500 && r.status !== 404) return r; // 401/400 — честно отдаём странице
    const hit = await c.match(apiKey(url));
    return hit ? withMark(hit) : r;
  } catch (err) {
    const hit = await c.match(apiKey(url));
    if (hit) return withMark(hit);
    throw err;
  }
}
// пометка «ответ из кеша» — страница покажет, что данные не свежие
async function withMark(r) {
  const h = new Headers(r.headers);
  h.set('X-LC-Cached', '1');
  return new Response(await r.blob(), { status: 200, headers: h });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.includes('/api/')) return e.respondWith(api(req, url));
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') return e.respondWith(page(req, e));
  if (STATIC.test(url.pathname) && !url.pathname.endsWith('/sw.js')) return e.respondWith(asset(req, url, e));
});
