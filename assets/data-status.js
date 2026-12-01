/* Shared data freshness badge. Pages opt in with data-status-url. */
(function () {
  const COLORS = {
    current: '#16845d',
    refreshing: '#996308',
    source_pending: '#996308',
    failed: '#d8404d',
  };
  const TEXT = {
    current: '已更新',
    refreshing: '更新中',
    source_pending: '源未发布',
    failed: '更新失败',
  };

  function shortDate(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? match[2] + '-' + match[3] : String(value || '');
  }

  async function load(url) {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }

  function paint(element, payload) {
    const status = payload.status || (payload.ok ? 'current' : 'failed');
    element.hidden = false;
    element.dataset.state = status;
    element.textContent = (TEXT[status] || status) + (payload.asOf ? ' · ' + shortDate(payload.asOf) : '');
    element.style.cssText = 'display:inline-flex;align-items:center;gap:4px;font-size:11px;' +
      'line-height:1.4;padding:2px 8px;border-radius:999px;border:1px solid currentColor;' +
      'margin-left:8px;white-space:nowrap;color:' + (COLORS[status] || '#64748b');
    element.title = [payload.error, payload.expected ? '应更新到 ' + payload.expected : '']
      .filter(Boolean).join(' · ');
  }

  async function mount(element) {
    try {
      paint(element, await load(element.dataset.statusUrl));
    } catch (error) {
      element.hidden = true;
    }
  }

  function boot() {
    document.querySelectorAll('[data-status-url]').forEach(mount);
    if (location.pathname.startsWith('/tools/fund-dragon-recovery')) {
      const host = document.querySelector('.eyebrow');
      if (host && !host.querySelector('[data-status-url]')) {
        const element = document.createElement('span');
        element.className = 'data-status';
        element.dataset.statusUrl = '/tools/fund-dragon-recovery/data/status.json';
        element.hidden = true;
        host.appendChild(element);
        mount(element);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.DataStatus = { load: load, paint: paint, mount: mount };
})();
