/**
 * Service worker: push notifications, and the app itself without a connection.
 *
 * Only the app's own files are kept here, never family data: nothing under /api is
 * touched. What the pages showed last is saved by the app (src/offline/savedPages.ts).
 */

// eslint-disable-next-line no-restricted-globals
const sw = self;

// Install event
sw.addEventListener('install', (event) => {
  console.log('[SW] Service Worker installing...');
  // Skip waiting to activate immediately
  sw.skipWaiting();
});

// Activate event
sw.addEventListener('activate', (event) => {
  console.log('[SW] Service Worker activated');
  // Claim all clients immediately
  event.waitUntil(sw.clients.claim());
});

// Push event - handle incoming push notifications
sw.addEventListener('push', (event) => {
  console.log('[SW] Push received:', event);

  let data = {
    title: 'KidsChores',
    body: 'You have a new notification!',
    icon: '/icon-192.png',
    badge: '/badge-72.png',
    tag: 'default',
    data: {},
    url: '/',
  };

  // Parse push data if available
  if (event.data) {
    try {
      const payload = event.data.json();
      data = { ...data, ...payload };
    } catch (e) {
      console.error('[SW] Error parsing push data:', e);
    }
  }

  const options = {
    body: data.body,
    icon: data.icon,
    badge: data.badge,
    tag: data.tag,
    data: {
      ...data.data,
      url: data.url,
    },
    vibrate: [100, 50, 100],
    requireInteraction: false,
    actions: [
      {
        action: 'open',
        title: 'Open',
      },
      {
        action: 'dismiss',
        title: 'Dismiss',
      },
    ],
  };

  // How many requests wait for a parent, on the app icon.
  const number =
    typeof data.waiting === 'number' && sw.navigator.setAppBadge
      ? sw.navigator.setAppBadge(data.waiting).catch(() => {})
      : undefined;

  event.waitUntil(
    Promise.all([sw.registration.showNotification(data.title, options), number])
  );
});

// Notification click event
sw.addEventListener('notificationclick', (event) => {
  console.log('[SW] Notification clicked:', event);

  event.notification.close();

  const url = event.notification.data?.url || '/';

  // Handle action buttons
  if (event.action === 'dismiss') {
    return;
  }

  // Open or focus the app
  event.waitUntil(
    sw.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        // Check if app is already open
        for (const client of clients) {
          if (client.url.includes(sw.location.origin) && 'focus' in client) {
            // Navigate to the URL and focus
            client.navigate(url);
            return client.focus();
          }
        }

        // Open new window if app not open
        if (sw.clients.openWindow) {
          return sw.clients.openWindow(url);
        }
      })
  );
});

// Notification close event
sw.addEventListener('notificationclose', (event) => {
  console.log('[SW] Notification closed:', event);
});

// ---- the app without a connection ----

const SAVED = 'kc-app';
const SHELL = '/index.html';
const EXTRAS = ['/logo-horizontal-light.png', '/logo-horizontal-dark.png', '/favicon.svg', '/icon-192.png', '/manifest.json'];

/** The server answers an unknown address with the start page, so a file that is gone
 *  arrives as HTML. That must never be kept under the file's name. */
function isRealFile(response, path) {
  const html = (response.headers.get('content-type') || '').includes('text/html');
  return response.ok && !response.redirected && html === (path === SHELL);
}

/** Keep this version: its files first, the page that asks for them next, then drop older files. */
async function saveApp() {
  const cache = await caches.open(SAVED);
  const list = await fetch('/offline-files.json', { cache: 'no-store' });
  if (!list.ok) return;
  const files = [...(await list.json()), ...EXTRAS];
  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname));
  const shell = await fetch(SHELL, { cache: 'no-store' });
  if (!isRealFile(shell, SHELL)) return;
  await Promise.all(
    files.filter((f) => !have.has(f) || EXTRAS.includes(f)).map(async (f) => {
      const response = await fetch(f);
      if (!isRealFile(response, f)) throw new Error(`Not available: ${f}`);
      await cache.put(f, response);
    })
  );
  await cache.put(SHELL, shell);
  await Promise.all([...have].filter((f) => f !== SHELL && !files.includes(f)).map((f) => cache.delete(f)));
}

/** The newest page when the server answers; the saved one when it doesn't, or is slow. */
async function openPage(request) {
  const saved = await caches.match(SHELL, { cacheName: SAVED });
  const live = fetch(request);
  if (!saved) return live;
  live.catch(() => {});
  const slow = new Promise((resolve) => setTimeout(resolve, 4000, saved));
  return Promise.race([live, slow]).catch(() => saved);
}

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== sw.location.origin || url.pathname.startsWith('/api')) return;
  if (request.mode === 'navigate') {
    event.respondWith(openPage(request));
  } else if (url.pathname.startsWith('/assets/')) {
    // The name changes with the content, so a saved one is always right.
    event.respondWith(caches.match(request, { cacheName: SAVED }).then((saved) => saved || fetch(request)));
  } else if (EXTRAS.includes(url.pathname)) {
    event.respondWith(
      fetch(request).catch(async () => (await caches.match(request, { cacheName: SAVED })) || Response.error())
    );
  }
});

// Message event - for communication with main thread
sw.addEventListener('message', (event) => {
  console.log('[SW] Message received:', event.data);

  if (event.data.type === 'SKIP_WAITING') {
    sw.skipWaiting();
  }
  if (event.data.type === 'SAVE_APP') {
    event.waitUntil(saveApp().catch((e) => console.warn('[SW] Not saved for offline use:', e)));
  }
});
