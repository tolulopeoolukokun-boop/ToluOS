// ═══════════════════════════════════════════════════════
// TOLU OS — SERVICE WORKER v1.0
// Handles: offline cache, background sync, push notifications, scheduled scans
// ═══════════════════════════════════════════════════════

const CACHE_NAME = 'tolu-os-v1';
const SCAN_ALARM_KEY = 'tolu_next_scan';

// ── INSTALL: cache the app shell ──────────────────────
self.addEventListener('install', e => {
  self.skipWaiting();
});

// ── ACTIVATE: claim clients immediately ──────────────
self.addEventListener('activate', e => {
  e.waitUntil(clients.claim());
});

// ── FETCH: serve from cache, fall back to network ────
self.addEventListener('fetch', e => {
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});

// ── PUSH: show notification ──────────────────────────
self.addEventListener('push', e => {
  const data = e.data ? e.data.json() : { title: 'Tolu OS', body: 'You have pending items.' };
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: data.icon || '/icon-192.png',
      badge: data.badge || '/icon-96.png',
      tag: data.tag || 'tolu-os',
      requireInteraction: data.urgent || false,
      data: { url: data.url || '/' }
    })
  );
});

// ── NOTIFICATION CLICK: open or focus app ───────────
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(all => {
      const existing = all.find(c => c.url.includes('tolu-ops'));
      if (existing) { existing.focus(); existing.navigate(url); }
      else clients.openWindow(url);
    })
  );
});

// ── MESSAGE: handle commands from the app ───────────
self.addEventListener('message', e => {
  if (e.data.type === 'SCHEDULE_SCAN') scheduleDailyScan(e.data.hour || 8);
  if (e.data.type === 'RUN_SCAN_NOW') runExpiryScan(e.data.data);
  if (e.data.type === 'CACHE_APP') cacheAppFile(e.data.url);
});

// ── BACKGROUND SYNC ──────────────────────────────────
self.addEventListener('sync', e => {
  if (e.tag === 'expiry-scan') e.waitUntil(runExpiryScanFromStorage());
});

// ── PERIODIC BACKGROUND SYNC (where supported) ───────
self.addEventListener('periodicsync', e => {
  if (e.tag === 'daily-scan') e.waitUntil(runExpiryScanFromStorage());
});

// ═══════════════════════════════════════════════════════
// SCAN LOGIC
// ═══════════════════════════════════════════════════════

async function runExpiryScanFromStorage() {
  // Read data from IndexedDB (set by the app)
  try {
    const data = await getStoredScanData();
    if (data) await runExpiryScan(data);
  } catch(e) { console.log('SW scan error:', e); }
}

async function runExpiryScan(data) {
  const { vaults = [], tasks = [] } = data;
  const now = new Date();
  const alerts = [];

  // Check expiring assets
  vaults.forEach(v => {
    if (!v.renewalDate) return;
    const days = Math.ceil((new Date(v.renewalDate) - now) / 864e5);
    if (days < 0) alerts.push({ urgent: true, title: '🔴 EXPIRED: ' + v.name, body: v.name + ' expired ' + Math.abs(days) + ' day' + (Math.abs(days) !== 1 ? 's' : '') + ' ago. Renew immediately.', tag: 'expired-' + v.id });
    else if (days === 0) alerts.push({ urgent: true, title: '🔴 Expires TODAY: ' + v.name, body: v.name + ' expires today! Open Tolu OS to renew.', tag: 'today-' + v.id });
    else if (days <= 3) alerts.push({ urgent: true, title: '⚠️ ' + days + 'd left: ' + v.name, body: v.name + ' expires in ' + days + ' day' + (days !== 1 ? 's' : '') + '. Renew now.', tag: 'urgent-' + v.id });
    else if (days <= 7) alerts.push({ urgent: false, title: '📅 ' + days + 'd: ' + v.name, body: v.name + ' expires in ' + days + ' days. Plan to renew.', tag: 'soon-' + v.id });
    else if (days <= 14) alerts.push({ urgent: false, title: '📅 2 weeks: ' + v.name, body: v.name + ' expires in ' + days + ' days.', tag: 'twoweek-' + v.id });
  });

  // Check overdue tasks
  const overdueTasks = tasks.filter(t => !t.done && t.due && Math.ceil((new Date(t.due) - now) / 864e5) < 0);
  if (overdueTasks.length > 0) {
    alerts.push({
      urgent: overdueTasks.some(t => t.priority === '🔴 Critical'),
      title: overdueTasks.length + ' overdue task' + (overdueTasks.length > 1 ? 's' : ''),
      body: overdueTasks.slice(0, 2).map(t => t.title).join(', ') + (overdueTasks.length > 2 ? ' +' + (overdueTasks.length - 2) + ' more' : ''),
      tag: 'overdue-tasks'
    });
  }

  // Check critical tasks due today
  const todayTasks = tasks.filter(t => {
    if (t.done) return false;
    const d = Math.ceil((new Date(t.due) - now) / 864e5);
    return d === 0 && t.priority === '🔴 Critical';
  });
  if (todayTasks.length > 0) {
    alerts.push({ urgent: true, title: '🔴 Critical due today', body: todayTasks[0].title, tag: 'critical-today' });
  }

  // Show notifications (most urgent first, max 3 at a time)
  const toShow = alerts.sort((a, b) => (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0)).slice(0, 3);
  for (const alert of toShow) {
    await self.registration.showNotification(alert.title, {
      body: alert.body, tag: alert.tag, requireInteraction: alert.urgent,
      icon: '/icon-192.png', badge: '/icon-96.png', data: { url: '/' }
    });
  }

  // Morning briefing summary (if 8am scan)
  const hour = now.getHours();
  if (hour >= 7 && hour <= 9 && alerts.length === 0) {
    await self.registration.showNotification('☀️ Good morning, Tolu', {
      body: 'All clear — no expiries or overdue tasks. Have a great day.', tag: 'morning-clear',
      icon: '/icon-192.png', data: { url: '/' }
    });
  }
}

async function scheduleDailyScan(hour) {
  // Store next scan time in IndexedDB
  const now = new Date();
  const next = new Date();
  next.setHours(hour, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  await storeValue('next_scan_time', next.toISOString());
  await storeValue('scan_hour', hour);
}

async function cacheAppFile(url) {
  const cache = await caches.open(CACHE_NAME);
  await cache.add(url);
}

// ── Simple IndexedDB helpers ─────────────────────────
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('tolu-sw-db', 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore('kv', { keyPath: 'k' });
    req.onsuccess = e => resolve(e.target.result);
    req.onerror = reject;
  });
}
async function storeValue(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({ k: key, v: value });
    tx.oncomplete = resolve; tx.onerror = reject;
  });
}
async function getValue(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readonly');
    const req = tx.objectStore('kv').get(key);
    req.onsuccess = e => resolve(e.target.result?.v);
    req.onerror = reject;
  });
}
async function getStoredScanData() {
  const data = await getValue('scan_data');
  return data ? JSON.parse(data) : null;
}
