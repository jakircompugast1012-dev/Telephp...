const CACHE_NAME = 'telephone-pwa-v10';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './telephone-192x192.png',
  './telephone-512x512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS_TO_CACHE))
  );
  self.skipWaiting();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
  );
});

self.addEventListener('push', (event) => {
  let raw = {};
  try {
    raw = event.data ? event.data.json() : {};
  } catch (e) {
    raw = { body: event.data ? event.data.text() : 'Incoming Call' };
  }

  const dataObj = (raw && typeof raw.data === 'object' && raw.data) ? raw.data : {};
  const notifObj = (raw && typeof raw.notification === 'object' && raw.notification) ? raw.notification : {};

  const callerName = dataObj.callerName || raw.callerName || notifObj.title || raw.title || 'TelePhone';
  const rawCallType = dataObj.callType || raw.callType || 'video';
  const callType = rawCallType === 'audio' ? 'Audio' : 'Video';
  const isCall = rawCallType === 'audio' || rawCallType === 'video' || !!(dataObj.callerName || raw.callerName || dataObj.toRoom || raw.toRoom);

  const title = notifObj.title || raw.title || (isCall ? `${callerName} · Incoming ${callType} Call` : 'TelePhone Alert');
  const body = notifObj.body || raw.body || dataObj.body || (isCall ? 'Tap to answer incoming call' : 'New notification');

  const options = {
    body,
    icon: './telephone-512x512.png',
    badge: './telephone-192x192.png',
    tag: isCall ? 'telephone-incoming-call' : (dataObj.tag || raw.tag || 'telephone-alert'),
    renotify: true,
    requireInteraction: isCall,
    silent: false,
    vibrate: isCall ? [700, 280, 700, 280, 700, 280, 700, 280, 700] : [250, 120, 250],
    timestamp: Date.now(),
    data: {
      url: dataObj.url || raw.url || './index.html',
      callType: rawCallType,
      callerName,
      callerPhone: dataObj.callerPhone || raw.callerPhone || dataObj.fromRoom || raw.fromRoom || '',
      signalKey: dataObj.signalKey || raw.signalKey || ''
    },
    actions: isCall
      ? [
          { action: 'accept', title: 'Answer' },
          { action: 'reject', title: 'Decline' }
        ]
      : []
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        clientList.forEach((client) => {
          try {
            client.postMessage({
              type: 'PUSH_CALL_SIGNAL',
              payload: options.data,
              title,
              body
            });
          } catch (e) {}
        });
      })
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const action = event.action || 'open';
  const payloadData = event.notification.data || {};
  const baseUrl = payloadData.url || './index.html';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({
            type: 'CALL_ACTION',
            action,
            payload: payloadData
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        const sep = baseUrl.includes('?') ? '&' : '?';
        const extra = `call_action=${encodeURIComponent(action)}&caller=${encodeURIComponent(payloadData.callerName || '')}&call_type=${encodeURIComponent(payloadData.callType || 'video')}&from_room=${encodeURIComponent(payloadData.callerPhone || '')}&signal_key=${encodeURIComponent(payloadData.signalKey || '')}`;
        const target = `${baseUrl}${sep}${extra}`;
        return self.clients.openWindow(target);
      }
    })
  );
});