/* Keyfall Service Worker: macht die App offline nutzbar und setzt die Header für
   Cross-Origin-Isolation (erlaubt der Erkennung, mehrere Rechenkerne zu nutzen). */
const CACHE = 'keyfall-v1';
const BIG = /\.(onnx|wasm|woff2|txt|png)$/;            // groß und unveränderlich: zuerst aus dem Speicher

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const fresh = async () => { const r = await fetch(req); if (r.ok) cache.put(req, r.clone()); return r; };
    let res;
    if (BIG.test(url.pathname)) res = (await cache.match(req)) || (await fresh());
    else { try { res = await fresh(); } catch (err) { res = await cache.match(req); if (!res) throw err; } }   // App-Code: zuerst aus dem Netz
    return isolate(res);
  })());
});

function isolate(res) {
  if (!res || res.type === 'opaque' || res.status === 0) return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
