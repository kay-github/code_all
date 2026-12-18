/* Shared data freshness badge. Pages opt in with data-status-url. */
(function () {
  const COLORS = {
    current: '#16845d',
    refreshing: '#996308',
    source_pending: '#996308',
    failed: '#d8404d',
    paused: '#64748b',
  };
  const TEXT = {
    current: '已更新',
    refreshing: '更新中',
    source_pending: '源未发布',
    failed: '更新失败',
    paused: '主动暂停',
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
    element.title = status === 'paused'
      ? (payload.note || '自动更新已暂停，改为手动；需要最新数据时请手动运行更新')
      : [payload.error, payload.expected ? '应更新到 ' + payload.expected : '']
        .filter(Boolean).join(' · ');
  }

  async function mount(element) {
    // data-status-paused：该页数据任务已主动暂停自动更新，只显示固定标记，不看 status.json
    if (element.hasAttribute('data-status-paused')) {
      paint(element, { status: 'paused' });
      return;
    }
    try {
      const payload = await load(element.dataset.statusUrl);
      if (payload.paused) payload.status = 'paused';
      paint(element, payload);
    } catch (error) {
      element.hidden = true;
    }
  }

  function boot() {
    document.querySelectorAll('[data-status-url],[data-status-paused]').forEach(mount);
    if (location.pathname.startsWith('/tools/fund-dragon-recovery')) {
      const host = document.querySelector('.eyebrow');
      if (host && !host.querySelector('[data-status-paused]')) {
        const element = document.createElement('span');
        element.className = 'data-status';
        element.setAttribute('data-status-paused', '');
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
