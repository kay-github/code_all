(async function () {
  // Only embed reviewed tools. Admin-configured links to other pages keep their link behavior.
  const RETIRED_TOOL_IDS = new Set(['ssqTracker', 'stocks', 'waveTracker', 'opticalCycle']);
  // Also filter legacy custom URLs so a saved catalog cannot restore archived cards.
  const archived = new Set(['dualEtf', 'dualETF', 'aiPullback', 'marketOpinions', 'industryHeat', 'cycleMirror', 'indexTurn', 'sectorRotationTrial']);
  function standaloneHidden(item) {
    if (RETIRED_TOOL_IDS.has(item.id) || archived.has(item.id)) return true;
    let url;
    try { url = new URL(item.url, location.origin); } catch { return true; }
    if (url.origin !== location.origin && url.hostname !== '1.688680.xyz') return false;
    const path = url.pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
    return /^\/(?:bianpan|tools\/index-turn|tools\/optical-cycle)(?:\/|$)/i.test(path)
      || /^\/(?:(?:tools|apps)\/)?(?:ai-pullback|pullback|market-opinions|industry-heat|cycle-mirror|mirror|dual-etf|sector-rotation-trial)$/i.test(path)
      || (!path && (archived.has(url.searchParams.get('tool')) || RETIRED_TOOL_IDS.has(url.searchParams.get('tool'))))
      || (path === '/tools/sector-rotation' && url.hash === '#forward-trial');
  }
  const toolPaths = {
    taoding: '/taoding',
    investment: '/tools/investment-theory/',
    notes: '/notes',
    grid: '/tools/grid-trading-manager/',
    volume: '/tools/volume-lab/',
    optical: '/tools/optical-decline-board/',
    fundRecovery: '/tools/fund-dragon-recovery/',
    marketPulse: '/pulse',
    marketPulseHistory: '/pulse/history',
    industryHeat: '/industry-heat',
    aiPullback: '/pullback',
    cycleMirror: '/mirror',
    trendSignals: '/trend',
    waveDiscovery: '/wave',
    tTrade: '/zuot',
  };
  const aliases = new Map([['/txdp/', 'optical'], ['/jjhc/', 'fundRecovery'], ['/taoding', 'taoding'], ['/taoding/', 'taoding'], ['/pulse', 'marketPulse'], ['/pulse/', 'marketPulse'], ['/pulse/history', 'marketPulseHistory'], ['/pulse/history/', 'marketPulseHistory'], ['/mirror', 'cycleMirror'], ['/mirror/', 'cycleMirror'], ['/industry-heat', 'industryHeat'], ['/industry-heat/', 'industryHeat'], ['/cycle-mirror', 'cycleMirror'], ['/cycle-mirror/', 'cycleMirror'], ['/trend/', 'trendSignals'], ['/trends', 'trendSignals'], ['/trends/', 'trendSignals'], ['/wave', 'waveDiscovery'], ['/wave/', 'waveDiscovery'], ['/main-wave', 'waveDiscovery'], ['/main-wave/', 'waveDiscovery']]);
  const normalizedPath = path => path.replace(/\/index\.html$/, '/').replace(/\/?$/, '/');
  for (const [id, path] of Object.entries(toolPaths)) aliases.set(normalizedPath(path), id);

  const byId = id => document.getElementById(id);
  const menu = byId('tool-menu');
  const menuButton = byId('menu-open');
  const panels = byId('tool-panels');
  const home = byId('home');
  const search = byId('tool-search');
  const countLabel = byId('tool-count');
  const frames = new Map();
  let tools = new Map();
  let cards = [];
  let siteTitle;
  let activeFrame;
  let homeNeedsPaint = true;
  let menuNeedsPaint = true;

  function updateThemeButton() {
    const label = document.documentElement.dataset.siteTheme === 'dark' ? '浅色' : '深色';
    byId('theme-label').textContent = label;
    byId('theme-toggle').setAttribute('aria-label', '切换到' + label);
  }
  byId('theme-toggle').addEventListener('click', () => window.ToolSiteTheme.toggle());
  document.addEventListener('sitethemechange', updateThemeButton);
  updateThemeButton();

  // 站内工具使用代码目录，显隐、置顶和外部入口可以在后台设置。
  // 这样新加的功能页不会因为后台配置陈旧而从首页消失。
  function normalize(config) {
    const base = window.ToolSiteDefaults;
    const configured = Array.isArray(config?.items) ? config.items : [];
    const hidden = new Set(config?.hiddenBuiltInIds);
    const key = value => String(value || '').replace(/\/+$/, '');
    const byUrl = new Map(configured.filter(item => item && item.url).map(item => [key(item.url), item]));
    const items = base.items.filter(item => !standaloneHidden(item)).map(item => {
      const remote = byUrl.get(key(item.url));
      return { ...item, visible: !hidden.has(item.id) && (remote?.visible ?? item.visible), pinned: remote?.pinned ?? item.pinned };
    });
    const known = new Set(items.map(item => key(item.url)));
    for (const item of configured) {
      if (!item || !item.url || standaloneHidden(item) || known.has(key(item.url))) continue;
      items.push({ color: 'tool', visible: true, ...item });
    }
    return { title: base.title, subtitle: base.subtitle, items };
  }

  function toolId(url) {
    const link = new URL(url, location.origin);
    if (link.origin !== location.origin || link.search || link.hash) return null;
    return aliases.get(normalizedPath(link.pathname));
  }

  function workspaceLink(id) {
    return id ? '/?tool=' + id : '/';
  }

  function isPlainClick(event) {
    return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  }

  function navigate(id) {
    if (menu.open) menu.close();
    if (location.pathname + location.search !== workspaceLink(id)) history.pushState(null, '', workspaceLink(id));
    showRoute();
  }

  function getFrame(id, item) {
    if (frames.has(id)) return frames.get(id);
    const frame = document.createElement('iframe');
    frame.className = 'tool-frame';
    frame.title = item.name;
    frame.src = toolPaths[id];
    frame.addEventListener('load', () => {
      // Existing tool links back to the homepage should return to this workspace.
      frame.contentDocument?.addEventListener('click', event => {
        const link = event.target.closest('a[href]');
        if (!link || !isPlainClick(event) || (link.target && !['_self', '_top'].includes(link.target))) return;
        const target = new URL(link.href);
        const id = target.searchParams.get('tool');
        if (target.origin === location.origin && ['/', '/index.html'].includes(target.pathname) &&
            ((!target.search && !target.hash) || (tools.has(id) && target.search === '?tool=' + id && !target.hash))) {
          event.preventDefault();
          navigate(id);
        }
      });
    });
    frames.set(id, frame);
    panels.append(frame);
    return frame;
  }

  function setFrameVisible(frame, visible) {
    frame.hidden = !visible;
    frame.inert = !visible;
    frame.contentDocument?.dispatchEvent(new Event('toolvisibilitychange'));
  }

  function showRoute() {
    let id = new URLSearchParams(location.search).get('tool');
    if (id === 'indexTurn') {
      id = 'taoding';
      history.replaceState(history.state, '', workspaceLink(id));
    }
    if (RETIRED_TOOL_IDS.has(id)) history.replaceState(history.state, '', workspaceLink());
    const item = tools.get(id);
    const frame = item ? getFrame(id, item) : null;
    if (frame !== activeFrame) {
      if (activeFrame) setFrameVisible(activeFrame, false);
      home.hidden = Boolean(frame);
      panels.hidden = !frame;
      if (frame) setFrameVisible(frame, true);
      activeFrame = frame;
    }
    byId('workspace-title').textContent = item ? item.name : '首页';
    document.title = item ? `${item.name} · ${siteTitle}` : siteTitle;
    if (!frame && homeNeedsPaint) paint();
    if (!menu.open) return;
    if (menuNeedsPaint && window.ToolSiteCards) {
      buildMenu(cards);
      menuNeedsPaint = false;
    }
    for (const link of menu.querySelectorAll('[data-tool]')) {
      if (link.dataset.tool === (item ? id : '')) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function menuLink(entry) {
    const link = document.createElement('a');
    link.className = 'menu-link';
    link.href = entry.url;
    if (entry.workspaceId) link.dataset.tool = entry.workspaceId;
    if (entry.newTab) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    const icon = document.createElement('span');
    icon.className = 'menu-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = entry.icon;
    link.append(icon, entry.name);
    return link;
  }

  function buildMenu(items) {
    const groups = [];
    for (const [name, entries] of window.ToolSiteCards.group(items)) {
      const section = document.createElement('section');
      section.className = 'menu-group';
      const title = document.createElement('h3');
      title.className = 'menu-category';
      title.textContent = name;
      section.append(title, ...entries.map(menuLink));
      groups.push(section);
    }
    byId('menu-items').replaceChildren(...groups);
  }

  function matches(entry, query) {
    if (!query) return true;
    return [entry.name, entry.description, entry.category, entry.badge, entry.pinned ? '置顶' : '']
      .filter(Boolean).join(' ').toLowerCase().includes(query);
  }

  function paint() {
    if (home.hidden || !window.ToolSiteCards) return;
    const query = search ? search.value.trim().toLowerCase() : '';
    const shown = cards.filter(entry => matches(entry, query));
    window.ToolSiteCards.render(byId('tools'), shown);
    if (countLabel) countLabel.textContent = query ? `${shown.length} 个匹配` : `${shown.length} 个`;
    homeNeedsPaint = false;
  }

  function render(config) {
    const catalog = normalize(config);
    siteTitle = catalog.title;
    byId('site-title').textContent = siteTitle;
    document.querySelector('.subtitle').textContent = catalog.subtitle;
    const nextTools = new Map();
    const nextCards = catalog.items.filter(item => item.visible).map(item => {
      if (item.url === '/tools/national-team-etf/') return { ...item, url: '/gjd/' };
      const id = toolId(item.url);
      if (!id) return item;
      nextTools.set(id, item);
      if (id === 'notes') return item;
      return { ...item, url: workspaceLink(id), newTab: false, workspaceId: id };
    });
    tools = nextTools;
    if (JSON.stringify(nextCards) !== JSON.stringify(cards)) {
      cards = nextCards;
      homeNeedsPaint = true;
      menuNeedsPaint = true;
    }
    showRoute();
  }

  if (search) {
    search.addEventListener('input', paint);
    search.addEventListener('keydown', event => {
      if (event.key === 'Escape') { search.value = ''; paint(); search.blur(); }
    });
    document.addEventListener('keydown', event => {
      if (event.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) {
        event.preventDefault();
        search.focus();
      }
    });
  }

  menuButton.addEventListener('click', () => {
    menu.showModal();
    menuButton.setAttribute('aria-expanded', 'true');
    showRoute();
  });
  menu.addEventListener('close', () => menuButton.setAttribute('aria-expanded', 'false'));
  menu.addEventListener('click', event => {
    if (event.target === menu && event.clientX > menu.getBoundingClientRect().right) menu.close();
  });
  byId('menu-home').dataset.tool = '';
  for (const container of [byId('tools'), byId('bar-home'), menu]) {
    container.addEventListener('click', event => {
      const link = event.target.closest('a[href]');
      if (!link || !isPlainClick(event)) return;
      const url = new URL(link.href);
      const id = url.searchParams.get('tool');
      if (!link.target && url.origin === location.origin && url.pathname === '/' && (tools.has(id) || !url.search)) {
        event.preventDefault();
        navigate(id);
      } else if (menu.open) menu.close();
    });
  }
  window.addEventListener('popstate', () => {
    if (menu.open) menu.close();
    showRoute();
  });
  render(window.ToolSiteDefaults);
  // Only back off failed public reads in this tab. Never cache admin responses or catalog data.
  const retryKey = 'tool-site:config-retry';
  try {
    const until = Number(sessionStorage.getItem(retryKey));
    if (until > Date.now() && until <= Date.now() + 300000) return;
  } catch { /* Storage can be disabled. */ }
  try {
    const response = await fetch('/api/site/config', {
      cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(4000),
    });
    if (response.ok) {
      render(await response.json());
      return;
    }
  } catch { /* Built-in cards are already interactive. */ }
  try { sessionStorage.setItem(retryKey, String(Date.now() + 300000)); } catch {}
})();
