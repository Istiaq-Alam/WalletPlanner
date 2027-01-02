/* WalletPlanner service worker.
   Static shell: network first, cached response when offline, so updated
   scripts and styles arrive on the next load without a version change.
   API: network first, cached response when offline. */

const VERSION = 'wallet-planner-v1.3.1';
const SHELL_CACHE = `${VERSION}-shell`;
const DATA_CACHE = `${VERSION}-data`;

// `/index.html` is not listed: Pages redirects it to `/`, and a redirected
// response cannot be cached. `/` is the app shell.
const SHELL = [
  '/',
  '/info',
  '/privacy',
  '/terms',
  '/css/info.css',
  '/js/info.js',
  '/js/legal.js',
  '/vendor/three.module.js',
  '/vendor/three.core.js',
  '/img/qr-info.svg',
  '/img/walletner-avatar.jpeg',
  '/manifest.webmanifest',
  '/css/theme.css',
  '/css/animations.css',
  '/css/app.css',
  '/css/skins.css',
  '/css/performance.css',
  '/css/splash.css',
  '/css/tour.css',
  '/css/walletner.css',
  '/js/accent.js',
  '/js/boot.js',
  '/js/app.js',
  '/js/splash.js',
  '/js/version.js',
  '/js/google-photo.js',
  '/js/motion.js',
  '/js/gestures.js',
  '/js/perf.js',
  '/js/tour.js',
  '/js/animate.js',
  '/js/router.js',
  '/js/ui.js',
  '/js/api.js',
  '/js/db-offline.js',
  '/js/store.js',
  '/js/walletner-client.js',
  '/js/family-store.js',
  '/js/family-actions.js',
  '/js/trip-store.js',
  '/js/trip-ws.js',
  '/js/trip-chat-global.js',
  '/js/chat-viewport.js',
  '/js/chat-reactions.js',
  '/js/trip-report.js',
  '/js/report-pdf.js',
  '/js/export-utils.js',
  '/js/automation.js',
  '/js/mrt.js',
  '/js/mrt-fare.js',
  '/js/mrt-nfc-bridge.js',
  '/js/sms-tx-parser.js',
  '/js/clipboard-tx.js',
  '/js/notifications.js',
  '/js/updates.js',
  '/js/i18n.js',
  '/js/locales/en.js',
  '/js/locales/bn.js',
  '/js/views/auth.js',
  '/js/views/onboarding.js',
  '/js/views/dashboard.js',
  '/js/views/transactions.js',
  '/js/views/entry-sheet.js',
  '/js/views/budgets.js',
  '/js/views/analytics.js',
  '/js/views/family.js',
  '/js/views/trips.js',
  '/js/views/trip-detail.js',
  '/js/views/settings.js',
  '/js/views/walletner.js',
  '/js/views/clipboard-tx-modal.js',
  '/js/views/mrt-sheets.js',
  '/js/views/not-found.js',
  '/fonts/manrope-latin.woff2',
  '/fonts/manrope-latin-ext.woff2',
  '/icons/favicon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/logo-128.png',
  '/icons/favicon.svg',
  '/icons/favicon-32.png',
  '/icons/icon-premium-gold.png',
  '/img/wallet-bank.png',
  '/img/wallet-bkash.png',
  '/img/wallet-card.png',
  '/img/wallet-cash.png',
  '/img/wallet-nagad.png',
  '/img/wallet-savings.png',
  '/img/developer.jpg',
  '/img/goal-icon.png',
  '/img/metro-card.webp',
  '/img/metro.svg',
];

// Cache each file on its own. `cache.addAll` fails as a whole when one file
// is missing, and then the worker never installs and nothing works offline.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => Promise.all(SHELL.map((url) =>
        cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

// Web Push from the Cloudflare scheduler. The content is one
// "What stands out" phrase and opens Insights when tapped.
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }
  const title = payload.title || 'What stands out';
  const options = {
    body: payload.body || '',
    icon: payload.icon || '/icons/icon-192.png',
    badge: payload.badge || '/icons/favicon-32.png',
    tag: payload.tag || 'walletplanner-insight',
    renotify: true,
    data: { url: payload.url || '/analytics' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/analytics', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      await client.focus();
      if ('navigate' in client) {
        try { await client.navigate(target); } catch { /* focus is enough */ }
      }
      return;
    }
    await self.clients.openWindow(target);
  })());
});

function isPrivatePath(pathname) {
  // Admin pages are gated documents, not part of the public shell.
  return pathname === '/admin' || pathname.startsWith('/admin/');
}

function isStatic(request) {
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  if (isPrivatePath(url.pathname)) return false;
  return ['style', 'script', 'font', 'image', 'manifest'].includes(request.destination)
    || url.pathname === '/' || url.pathname.endsWith('.html')
    || url.pathname === '/manifest.webmanifest';
}

async function cacheFirst(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const copy = response.clone();
      caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
      return response;
    }
    return (await caches.match(request)) || response;
  } catch {
    return (await caches.match(request)) || Response.error();
  }
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      caches.open(DATA_CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ ok: false, error: { code: 'offline', message: 'No connection' } }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(networkFirst(request));
    return;
  }

  if (request.mode === 'navigate') {
    // The landing page (/info) and legal pages are separate documents. Each
    // falls back to its own cached copy, never to the app shell.
    const docPath = url.pathname === '/info' || url.pathname.startsWith('/info/') ? '/info'
      : url.pathname === '/privacy' || url.pathname.startsWith('/privacy/') ? '/privacy'
      : url.pathname === '/terms' || url.pathname.startsWith('/terms/') ? '/terms'
      : '';
    const fallback = docPath || '/';
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        // Keep the app shell fresh, but never cache a private admin document.
        if (response.ok && !docPath && !isPrivatePath(url.pathname)) {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy));
        }
        return response;
      } catch {
        return (await caches.match(fallback)) || (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }

  if (isStatic(request)) event.respondWith(cacheFirst(request));
});
