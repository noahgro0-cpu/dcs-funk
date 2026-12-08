// Offline support. The app shell is cached on install; the speech runtime
// (jsDelivr) and fonts are cached the first time they load. The model files
// from Hugging Face are cached by Transformers.js itself, so they pass through.
const SHELL_PREFIX = 'funk-shell-';
const SHELL = `${SHELL_PREFIX}v7`;
const RUNTIME = 'funk-runtime-v1';
const FILES = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/radio.js', 'js/spoken.js', 'js/audio-io.js',
  'js/tts-worker.js', 'js/piper.js', 'js/dcs-profile.js', 'js/script.js', 'js/originals.js', 'vendor/kokoro.web.js', 'vendor/wasm-media-encoders.mjs',
  'vendor/ort.wasm.min.mjs', 'vendor/phonemizer.js', 'manifest.webmanifest',
  'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL)
    .then((c) => c.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith(SHELL_PREFIX) && k !== SHELL).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin === location.origin) {
    // Network first for the app itself, so updates arrive; cache when offline.
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })));
    return;
  }
  if (/^(cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(url.hostname)) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(RUNTIME).then((c) => c.put(e.request, copy)); }
      return r;
    })));
  }
});
