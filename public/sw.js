/* Swift Command Desk — PWA Service Worker (Web Push + Deep-Link Focus) */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Minimal pass-through fetch handler so Chromium treats this app as a fully installable PWA
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Swift Command Desk',
    body: 'New agency update',
    url: '/',
    activityId: '',
  };
  if (event.data) {
    try {
      payload = { ...payload, ...event.data.json() };
    } catch {
      payload.body = event.data.text();
    }
  }
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title || 'Swift Command Desk', {
        body: payload.body || '',
        icon: '/media/swift-notif-icon-192.png',
        badge: '/media/swift-badge-96.png',
        tag: payload.id || `swift-ops-${Date.now()}`,
        data: { url: payload.url || '/', activityId: payload.activityId || '' },
      }),
      self.navigator?.setAppBadge ? self.navigator.setAppBadge(1).catch(() => {}) : Promise.resolve(),
    ])
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'SHOW_LOCAL_NOTIFICATION') {
    event.waitUntil(self.registration.showNotification(msg.title || 'Swift Command Desk', {
      body: msg.body || '',
      icon: '/media/swift-notif-icon-192.png',
      badge: '/media/swift-badge-96.png',
      tag: msg.tag || `swift-local-${Date.now()}`,
      data: { url: msg.url || '/', activityId: msg.activityId || '' },
    }));
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  const activityId = event.notification.data?.activityId || '';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.postMessage({ type: 'OPEN_NOTIFICATION', url: targetUrl, activityId });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
