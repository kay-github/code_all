(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const labels = {
    emerging: '初步转强',
    early: '趋势观察',
    broken: '趋势转弱',
    confirmed: '放量确认',
    accel: '加速确认',
    running: '趋势延续',
    leaders: '龙头先动',
    watch: '继续观察',
    cooldown: '冷却中',
    extended: '涨幅已扩大',
    missing: '数据待齐',
  };
  let validation = null;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function pct(value, digits = 1, signed = false) {
    if (value === null || value === undefined || Number.isNaN(value)) return '—';
    const text = `${Math.abs(value * 100).toFixed(digits)}%`;
    return signed && value > 0 ? `+${text}` : value < 0 ? `-${text}` : text;
  }

  function pp(value) {
    if (value === null || value === undefined) return '—';
    return `${value > 0 ? '+' : ''}${(value * 100).toFixed(1)}pp`;
  }

  function num(value, digits = 1) {
    if (value === null || value === undefined || Number.isNaN(value)) return '—';
    return Number(value).toFixed(digits);
  }

  function metric(label, value, className = '') {
    const pair = element('div', '', className);
    pair.append(element('dt', label), element('dd', value));
    return pair;
  }

  function badge(stage) {
    return element('span', labels[stage] || stage, `wave-badge ${stage}`);
  }

  function chart(prices) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 300 76');
    svg.setAttribute('class', 'wave-chart');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '近 80 日收盘价、20 日均线和 60 日均线');
    const series = [1, 20, 60].map(n => prices.slice(-80).map((_, i) => {
      const end = prices.length - 79 + i;
      return prices.slice(end - n, end).reduce((a, b) => a + b, 0) / n;
    }));
    const low = Math.min(...series.flat());
    const span = Math.max(...series.flat()) - low || 1;
    series.forEach((line, i) => {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      path.setAttribute('points', line.map((p, j) => `${(2 + j*296/79).toFixed(1)},${(72 - (p-low)*68/span).toFixed(1)}`).join(' '));
      path.setAttribute('stroke', ['var(--text)', 'var(--accent)', 'var(--amber)'][i]);
      path.setAttribute('stroke-width', i ? '1.4' : '1.8');
      if (i === 2) path.setAttribute('stroke-dasharray', '4 2');
      svg.append(path);
    });
    return svg;
  }

  function card(etf, date, stale) {
    const node = element('article', '', 'wave-card');
    node.id = `card-${etf.code}`;
    const header = element('div', '', 'wave-card-header');
    const heading = element('h3', etf.name);
    heading.append(element('small', etf.code));
    header.append(heading, badge(etf.status));
    node.append(header, element('p', etf.reason || '等待新的 ETF 结构。', 'wave-description'));

    if (etf.chart?.length >= 139) node.append(chart(etf.chart));
    const metrics = element('dl', '', 'wave-metrics');
    const values = etf.values;
    if (values) {
      metrics.append(
        metric('收盘 · ' + (etf.feed === 'eastmoney' ? '东财' : '腾讯'), num(values.close, 3)),
        metric('前 20 日收盘高点', num(values.high20, 3)),
        metric('20 日超额 · 百分点', pp(values.relative20).replace('pp', '')),
        metric('成交量 / 前 20 日均量', `${num(values.volume_ratio, 2)}×`),
        metric('20 日线 · 实线', num(values.ma20, 3), 'wave-ma20'),
        metric('60 日线 · 虚线', num(values.ma60, 3), 'wave-ma60'),
      );
    } else {
      metrics.append(metric('行情', '待补齐'), metric('龙头覆盖', `${etf.leaders_available} / ${etf.leaders_total}`));
    }
    node.append(metrics);

    const chips = element('div', '', 'wave-reasons');
    const reasons = etf.conditions_text && etf.conditions_text.length ? etf.conditions_text : ['暂无新增结构'];
    chips.append(...reasons.map(reason => element('span', reason)));
    node.append(chips);

    const footer = element('div', '', 'wave-card-footer');
    if (etf.last_alert) {
      const today = !stale && etf.last_alert === date;
      footer.append(element('span', today ? `本期新触发 · ${etf.last_alert}` : `上次确认 · ${etf.last_alert}`,
        today ? 'wave-new' : ''));
    } else {
      footer.append(element('span', '区间内暂无确认'));
    }
    const source = element('a', '基金资料');
    source.href = etf.source;
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    source.setAttribute('aria-label', `${etf.name}基金资料`);
    footer.append(source);
    node.append(footer);
    return node;
  }

  function renderKpis(snapshot, stale) {
    const counts = snapshot.status_counts || {};
    const box = byId('wave-kpis');
    const items = [
      ['覆盖 ETF', `${snapshot.universe.etfs}`],
      ['初步转强', String(counts.emerging || 0)],
      ['新确认', String(counts.confirmed || 0)],
      ['趋势观察', String(counts.early || 0)],
      ['趋势延续', String(counts.running || 0)],
    ];
    box.replaceChildren(...items.map(([label, value], index) => {
      const item = element('div', '', `wave-kpi${index === 2 && snapshot.new_today ? ' hot' : ''}`);
      item.append(element('span', label), element('strong', value));
      return item;
    }));
    const statusText = Object.entries(counts).filter(([, value]) => value)
      .map(([key, value]) => `${labels[key] || key} ${value}`).join(' · ');
    byId('wave-stamp').textContent = stale
      ? `快照滞后 · ${snapshot.data_date} 收盘`
      : `${snapshot.data_date} 收盘 · 覆盖 ${pct(snapshot.coverage, 0)} · ${statusText}`;
  }

  function renderToday(snapshot, stale) {
    const today = snapshot.history.filter(event => event.date === snapshot.data_date);
    const unique = new Map();
    const priority = { confirmed: 3, early: 2, accel: 1 };
    for (const event of today) {
      const existing = unique.get(event.code);
      if (!existing || (priority[event.stage] || 0) > (priority[existing.stage] || 0)) unique.set(event.code, event);
    }
    const list = byId('wave-today-list');
    byId('wave-today-count').textContent = unique.size ? `${unique.size} 条` : '无新触发';
    if (!unique.size) {
      const empty = element('p', stale ? '当前快照没有当日新触发，下面展示最近一次状态。' : '本期没有新的放量确认。初步转强和趋势观察只在网页展示。',
        'wave-empty');
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...Array.from(unique.values(), event => {
      const row = element('a', '', 'wave-alert-row');
      row.href = `#card-${event.code}`;
      const main = element('div', '', 'wave-alert-main');
      main.append(element('strong', event.name), element('span', event.theme),
        element('small', `龙头 ${event.leaders_active} 只共振`));
      row.append(main, badge(event.stage), element('span', event.description, 'wave-alert-note'));
      return row;
    }));
  }

  function renderGroups(snapshot, stale) {
    const themes = new Map();
    const rank = {confirmed: 0, emerging: 1, early: 2, running: 3, cooldown: 4, broken: 5};
    for (const etf of [...snapshot.etfs].sort((a, b) => (rank[a.status] ?? 6) - (rank[b.status] ?? 6))) {
      if (!themes.has(etf.theme)) themes.set(etf.theme, []);
      themes.get(etf.theme).push(etf);
    }
    byId('wave-groups').replaceChildren(...Array.from(themes, ([theme, etfs]) => {
      const section = element('section', '', `wave-group${etfs.length > 1 ? ' wave-wide' : ''}`);
      const head = element('div', '', 'wave-group-head');
      const title = element('h2', theme);
      const e = etfs[0];
      head.append(title, element('span', `代表股共振 ${e.leaders_active} / ${e.leaders_available} · 共 ${e.leaders_total} 只`, 'wave-group-meta'));
      const grid = element('div', '', 'wave-cards');
      grid.append(...etfs.map(etf => card(etf, snapshot.data_date, stale)));
      section.append(head, grid);
      return section;
    }));
  }

  function renderHistory(snapshot) {
    const events = snapshot.history.slice(0, 30);
    byId('wave-history').replaceChildren(...(events.length ? events.map(event => {
      const item = element('li');
      const date = element('time', event.date);
      date.dateTime = event.date;
      const main = element('div', '', 'wave-history-main');
      main.append(element('strong', event.name), element('span', `${event.theme} · 龙头 ${event.leaders_active} 只`));
      item.append(date, main, badge(event.stage));
      return item;
    }) : [element('li', '当前快照暂无提醒。', 'wave-empty')]));
  }

  function renderValidation() {
    const data = validation?.review;
    const note = byId('wave-conclusion');
    if (!data) {
      note.textContent = '历史比较数据暂时无法读取。';
      return;
    }
    const names = {previous: '旧版合并', breakout: '单纯突破', emerging: '初步转强 · 网页', trend: '趋势突破', confirmed: '放量确认 · 微信'};
    byId('wave-audit-rows').replaceChildren(...Object.entries(names).map(([key, name]) => {
      const v = data[key];
      const row = element('tr');
      row.append(...[name, `${v.hits} / ${v.n}`, pct(v.rate), pct(v.median20, 2, true), pct(v.loss8),
        `${v.detected} / ${v.waves}`, `${v.early} / ${v.waves}`].map(value => element('td', value)));
      return row;
    }));
    note.textContent = `确认信号在 ${data.confirmed.waves} 段上涨中遗漏 ${data.confirmed.waves - data.confirmed.detected} 段。按触发年分组，达标率为 ` +
      Object.entries(data.confirmed.annual).map(([y, v]) => `${y} 年 ${pct(v.rate)}`).join('、') + '。';
  }

  function render(snapshot, stale) {
    byId('wave-status').classList.toggle('wave-delayed', stale);
    const latest = snapshot.history.filter(event => event.date === snapshot.data_date).length;
    byId('wave-status').textContent = stale
      ? `快照待更新 · 当前显示 ${snapshot.data_date} 收盘结果`
      : `${snapshot.data_date} 收盘 · ${snapshot.universe.themes} 个主题 · ${snapshot.universe.etfs} 只 ETF · ${latest ? `${snapshot.new_today} 条新提醒` : '暂无新提醒'}`;
    renderKpis(snapshot, stale);
    renderToday(snapshot, stale);
    renderGroups(snapshot, stale);
    renderHistory(snapshot);
  }

  async function getJSON(path) {
    const response = await fetch(`/tools/trend-signals/${path}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
  }

  async function load() {
    const status = byId('wave-status');
    const retry = byId('wave-retry');
    retry.hidden = true;
    status.textContent = '正在读取 ETF 收盘数据…';
    try {
      const snapshot = await getJSON('data/main-wave.json');
      if (snapshot.model !== 'trend-v3') throw new Error('快照版本待更新');
      const meta = await getJSON('data/main-wave-status.json').catch(() => null);
      validation = await getJSON('data/main-wave-audit.json').catch(() => null);
      const closures = await getJSON('data/exchange-closures.json').catch(() => []);
      const day = new Date(Date.now() + 8 * 3600000 - 15.25 * 3600000);
      while ([0, 6].includes(day.getUTCDay()) || closures.includes(day.toISOString().slice(0, 10))) {
        day.setUTCDate(day.getUTCDate() - 1);
      }
      const stale = meta?.status !== 'current' || meta.expected > snapshot.data_date ||
        day.toISOString().slice(0, 10) > snapshot.data_date;
      render(snapshot, stale);
      renderValidation();
      byId('wave-content').hidden = false;
      if (validation && location.hash === '#validation') byId('validation').scrollIntoView();
    } catch (error) {
      console.error(error);
      status.textContent = `主升浪快照暂时无法读取${error.message ? `（${error.message}）` : ''}。`;
      retry.hidden = false;
    }
  }

  byId('wave-theme').addEventListener('click', () => window.ToolSiteTheme?.toggle());
  byId('wave-retry').addEventListener('click', load);
  load();
})();
