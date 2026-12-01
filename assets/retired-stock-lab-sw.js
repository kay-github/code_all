if (new URL(self.registration.scope).pathname === '/tools/stock-rebound-lab/') {
  self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
  self.addEventListener('activate', event => event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('rebound-lab-')).map(key => caches.delete(key)));
    await self.registration.unregister();
  })()));
}
