'use strict';

const byId = id => document.getElementById(id);
const p = (value, unit = '%') => value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(1)}${unit}`;
const fixed = (value, unit = '') => value == null ? '—' : `${value.toFixed(1)}${unit}`;
const day = value => Date.parse(`${value}T00:00:00Z`) / 86400000;
const colors = {pv: '#8269dd', optical: '#0b8da8'};
const names = {pv: '中证光伏产业指数', optical: '中证全指通信设备指数'};
const chart = byId('chart');
const mode = byId('chart-mode');
const range = byId('chart-position');
const EXTENSIONS = [60, 120, 250];
let extension = 0;
let researchData;
let view;

function el(tag, text, parent) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (parent) parent.append(node);
  return node;
}

function source(label, url, parent) {
  if (!url || !url.startsWith('https://')) return;
  const node = el('a', label, parent);
  node.href = url;
  node.target = '_blank';
  node.rel = 'noopener';
}

function field(parent, label, value) {
  el('dt', label, parent);
  el('dd', value, parent);
}

function stat(parent, label, value, detail) {
  const block = el('div', null, parent);
  el('small', label, block);
  el('strong', value, block);
  el('small', detail, block);
}

function snapshot(data) {
  const market = data.market;
  const age = (Date.now() / 86400000) - day(data.asOf);
  const status = byId('status');
  byId('as-of').textContent = `研究 ${data.asOf} · 行情 ${market?.date ?? '缺失'}`;
  const paused = !!document.querySelector('[data-status-paused]');
  const stale = !paused && age > 4;
  status.textContent = stale ? `更新滞后 · 上次 ${data.label}` : data.label;
  if (data.level != null && !stale) status.dataset.level = data.level;
  if (market) {
    stat(byId('market-summary'), '三股近 120 日高点回撤', p(market.drawdown), `高点 ${market.peakDate}`);
    stat(byId('market-summary'), '最新一日三股组合', p(market.dayReturn), `创业板 ${p(market.benchmarkDay)}`);
    stat(byId('market-summary'), '近 20 日相对创业板', p(market.relative20), `${market.belowMA60}/3 只低于 60 日均线`);
  }
  for (const reason of data.reasons) el('li', reason, byId('reasons'));
  for (const entry of market?.members ?? []) el('li', `${entry.name}　当日 ${p(entry.dayReturn)} · 高点回撤 ${p(entry.drawdown)}`, byId('reasons'));
  const missing = data.gaps.length ? ` · 异常数据源 ${data.gaps.join('、')}` : '';
  byId('coverage').textContent = `有效财报 ${data.freshFinance}/3 · 可比云厂商 ${data.freshBuyers}/4${missing}`;
  for (const company of data.financials) {
    const card = el('article', null, byId('financials'));
    el('b', company.name, card);
    el('small', `报告期 ${company.period}${company.carried ? ' · 沿用上次数据' : ''}`, card);
    const items = el('dl', null, card);
    field(items, '单季营收同比', p(company.revenueYoY));
    field(items, '单季归母同比 / 环比', `${p(company.profitYoY)} / ${p(company.profitQoQ)}`);
    field(items, '单季毛利率同比', p(company.marginYoY, ' pp'));
    field(items, '库存天数同比', p(company.inventoryDaysYoY, ' 天'));
    field(items, '应收天数同比', p(company.receivableDaysYoY, ' 天'));
    field(items, '累计经营现金流同比', p(company.cashYoY));
    field(items, '累计经营现金流/利润', fixed(company.cashConversion, '%'));
    field(items, '累计现金资本开支同比', p(company.capexYoY));
    source('巨潮披露 →', company.source, card);
  }
  for (const buyer of data.buyers) {
    const card = el('article', null, byId('buyers'));
    el('b', buyer.name, card);
    el('small', `报告期 ${buyer.period}${buyer.carried ? ' · 沿用上次数据' : ''}`, card);
    const items = el('dl', null, card);
    field(items, '单季现金资本开支', fixed(buyer.cashCapex, ' 十亿美元'));
    field(items, '本季 / 上季同比', `${p(buyer.capexYoY)} / ${p(buyer.priorCapexYoY)}`);
    source('SEC 报告 →', buyer.source, card);
  }
  for (const ev of data.evidence) {
    const item = el('li', `${ev.date} · ${ev.issuer} · ${ev.summary} `, byId('verified'));
    source('原文', ev.source, item);
  }
  for (const ev of data.disclosures) {
    const item = el('li', `${ev.date} · `, byId('disclosures'));
    source(ev.title, ev.source, item);
  }
  for (const [id, message] of [['financials', '暂无可比财报'], ['buyers', '暂无可比云厂商数据'], ['verified', '近期无已录入证据'], ['disclosures', '近期未抓取到匹配公告']]) {
    if (!byId(id).children.length) el(id === 'verified' || id === 'disclosures' ? 'li' : 'p', message, byId(id));
  }
}

function chartSeries(group, name, low, min, max) {
  const closes = researchData.series[group];
  const start = low ? closes.findIndex(row => row[0] === low) : 0;
  const first = Math.max(min, -start);
  const last = Math.min(max, closes.length - 1 - start);
  const base = closes[start][1];
  const points = closes.slice(start + first, start + last + 1).map(([date, close], i) => ({
    date, close, x: first + i, y: 100 * close / base
  }));
  return {name, first, points, color: colors[group], dashed: group === 'optical'};
}

const session = number => number === 0 ? 'T+0' : 'T' + (number > 0 ? '+' : '−') + Math.abs(number);
const decimal = number => number == null ? '—' : number.toFixed(2);
const signed = number => number == null ? '—' : (number > 0 ? '+' : '') + number.toFixed(2) + '%';
const monthDay = date => date.slice(5).replace('-', '/');

function draw() {
  if (!view) return;
  const rect = chart.getBoundingClientRect();
  if (rect.width < 1) return;
  const density = window.devicePixelRatio || 1;
  chart.width = Math.round(rect.width * density);
  chart.height = Math.round(rect.height * density);
  const ctx = chart.getContext('2d');
  ctx.scale(density, density);
  const theme = getComputedStyle(chart);
  const width = rect.width;
  const left = 43, right = width - 17, top = 14, bottom = rect.height - 30;
  const {min, max, series, aligned, event, yMin, yMax} = view;
  const step = yMax - yMin > 250 ? 100 : yMax - yMin > 125 ? 50 : 25;
  const low = Math.floor(yMin / step) * step;
  const high = Math.ceil(yMax / step) * step;
  const xx = x => left + (right - left) * (x - min) / (max - min);
  const yy = y => bottom - (bottom - top) * (y - low) / (high - low);
  const marker = Number(range.value);
  const lineColor = theme.getPropertyValue('--line');
  const controlColor = theme.getPropertyValue('--control-line');

  ctx.font = '11px system-ui,sans-serif';
  ctx.fillStyle = theme.getPropertyValue('--muted');
  ctx.textAlign = 'right';
  for (let n = low; n <= high; n += step) {
    const y = yy(n);
    ctx.strokeStyle = n === 100 ? controlColor : lineColor;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.fillText(String(n), left - 6, y + 4);
  }

  const tickCount = width > 630 ? 6 : 4;
  const alignedTicks = max > 60 ? [min, -60, 0, 60, 120, 250] : [min, -60, 0, 20, 60];
  const ticks = aligned
    ? alignedTicks.filter((n, i, list) => n >= min && n <= max && list.indexOf(n) === i)
    : Array.from({length: tickCount + 1}, (_, i) => Math.round(max * i / tickCount));
  ctx.textAlign = 'center';
  for (const x of ticks) {
    const date = series[0].points[x]?.date;
    const label = aligned ? session(x) : (width > 630 ? date : date.slice(2));
    const edge = ctx.measureText(label).width / 2 + 3;
    ctx.fillText(label, Math.max(edge, Math.min(width - edge, xx(x))), bottom + 20);
  }

  const eventDates = event ? [event.indexBefore, event.indexAfter].filter(Boolean) : [];
  const eventPoints = eventDates.map(date => series[0].points.find(point => point.date === date)?.x).filter(x => x != null);
  if (eventPoints.length === 2) {
    ctx.fillStyle = theme.getPropertyValue('--group-bg');
    ctx.fillRect(xx(eventPoints[0]), top, Math.max(3, xx(eventPoints[1]) - xx(eventPoints[0])), bottom - top);
  }
  ctx.setLineDash([3, 4]);
  for (const x of new Set([...(aligned ? [0] : eventPoints), marker])) {
    ctx.strokeStyle = controlColor;
    ctx.beginPath();
    ctx.moveTo(xx(x), top);
    ctx.lineTo(xx(x), bottom);
    ctx.stroke();
  }

  const detail = byId('chart-detail');
  detail.replaceChildren();
  if (aligned) el('b', session(marker), detail);
  for (const line of series) {
    ctx.strokeStyle = line.color;
    ctx.lineWidth = 2.4;
    ctx.setLineDash(line.dashed ? [6, 4] : []);
    ctx.beginPath();
    line.points.forEach((point, i) => {
      if (i) ctx.lineTo(xx(point.x), yy(point.y));
      else ctx.moveTo(xx(point.x), yy(point.y));
    });
    ctx.stroke();
    const point = line.points[marker - line.first];
    const value = point ? point.date + ' · ' + (aligned ? signed(point.y - 100) : decimal(point.close) + ' 点') : '尚未走到';
    el('span', line.name + '　' + value, detail);
    if (point) {
      ctx.fillStyle = line.color;
      ctx.beginPath();
      ctx.arc(xx(point.x), yy(point.y), 3.5, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  range.setAttribute('aria-valuetext', detail.textContent);
}

function jump(label, destination) {
  const button = el('button', label, byId('turn-buttons'));
  button.type = 'button';
  button.addEventListener('click', () => {
    range.value = destination;
    draw();
  });
}

function setupChart(event = null) {
  const selected = mode.value;
  const historical = selected === 'pv2021' || selected === 'pv2022';
  const {phases, horizons, series: allCloses} = researchData;
  const optical = phases.optical;
  const lowOffset = item => {
    const closes = allCloses[item.group];
    return closes.findIndex(row => row[0] === item.low);
  };
  const peakOffset = item => {
    const closes = allCloses[item.group];
    return closes.findIndex(row => row[0] === item.peak) - lowOffset(item);
  };
  const min = historical ? Math.min(peakOffset(phases[selected]), peakOffset(optical)) : 0;
  const available = historical
    ? Math.max(...[phases[selected], optical].map(item => allCloses[item.group].length - 1 - lowOffset(item)))
    : allCloses[selected].length - 1;
  const max = historical ? Math.min(EXTENSIONS[extension], available) : available;
  const series = historical
    ? [phases[selected], optical].map(item => chartSeries(item.group, item.name, item.low, peakOffset(item), max))
    : [chartSeries(selected, names[selected], null, min, max)];
  const values = series.flatMap(line => line.points.map(point => point.y));
  view = {aligned: historical, min, max, series, event, yMin: Math.min(100, ...values), yMax: Math.max(101, ...values)};
  const eventPosition = event ? series[0].points.findIndex(point => point.date === (event.indexAfter ?? event.indexBefore)) : -1;
  range.min = min;
  range.max = max;
  range.value = historical ? Math.min(max, optical.elapsed) : (eventPosition >= 0 ? eventPosition : max);
  const caption = historical
    ? '低点收盘记作 100，横轴为距各自低点的交易日。通信设备行情截至 ' + researchData.comparisonDate + '。' +
      (max > horizons.at(-1) ? ' 已延伸至 ' + session(max) + '，历史曲线继续使用原研究序列。' : '')
    : '起点 ' + series[0].points[0].date + ' 记作 100，横轴标示实际交易日期。';
  byId('chart-caption').textContent = event
    ? caption + ' 已定位 ' + event.date + ' ' + event.issuer + '，公告窗口 ' + (event.indexBefore ?? '无前值') + ' 至 ' + (event.indexAfter ?? '待后续收盘') + '。'
    : caption;
  byId('legend').replaceChildren();
  byId('turn-buttons').replaceChildren();
  for (const line of series) {
    const token = el('span', line.name, byId('legend'));
    token.style.setProperty('--legend', line.color);
    token.classList.toggle('dashed', line.dashed);
  }
  if (historical) {
    for (const n of [0, ...horizons, ...(max > horizons.at(-1) ? [120, 250].filter(value => value <= max) : [])]) {
      jump(session(n), n);
    }
    const next = EXTENSIONS[Math.min(extension + 1, EXTENSIONS.length - 1)];
    const toggle = el('button', extension === EXTENSIONS.length - 1 ? '收回到 T+60' : '延伸至 T+' + next, byId('turn-buttons'));
    toggle.type = 'button';
    toggle.title = '在 T+60、T+120、T+250 之间切换对照窗口';
    toggle.setAttribute('aria-pressed', String(extension > 0));
    toggle.addEventListener('click', () => {
      extension = extension === EXTENSIONS.length - 1 ? 0 : extension + 1;
      setupChart(event);
    });
  } else {
    const phase = phases[selected === 'pv' ? 'pv2022' : 'optical'];
    for (const [label, date] of [['阶段高点', phase.peak], ['阶段低点', phase.low]]) {
      jump(label, series[0].points.findIndex(point => point.date === date));
    }
    jump(event ? '研究末日' : '最后收盘', max);
  }
  draw();
}

function dataTable(id, labels, caption) {
  const table = el('table', null, byId(id));
  if (caption) el('caption', caption, table);
  const header = el('tr', null, el('thead', null, table));
  for (const label of labels) el('th', label, header).scope = 'col';
  return el('tbody', null, table);
}

function rowHeader(row, label) {
  const head = el('th', label, row);
  head.scope = 'row';
  return head;
}

function phaseTable(data) {
  const phases = [data.phases.pv2021, data.phases.pv2022, data.phases.optical];
  const body = dataTable('phase-windows', ['低点后', '光伏 2021 年初', '光伏 2022 年春', '通信设备本轮'],
    '低点后同一交易日的累计涨幅');
  for (const n of data.horizons) {
    const tr = el('tr', null, body);
    rowHeader(tr, session(n));
    for (const phase of phases) {
      const observed = phase.windows[n];
      const cell = el('td', null, tr);
      if (observed) {
        el('strong', signed(observed.return), cell);
        el('small', monthDay(observed.date), cell).title = observed.date;
      } else {
        el('span', '未到', cell).className = 'muted';
      }
    }
  }

  const methodology = dataTable('phase-method', ['阶段', '选择前高的区间', '寻找低点截至']);
  for (const phase of phases) {
    const item = el('div', null, byId('historical-moves'));
    el('b', phase.name, item);
    el('p', '峰谷回撤 ' + signed(phase.drawdown), item);
    el('p', phase.peak + ' → ' + phase.low, item).className = 'muted';
    const fifth = phase.windows[5];
    if (fifth) el('p', 'T+5 仍距前高 ' + signed(fifth.distance) + ' · 收复跌幅 ' + decimal(fifth.recovered) + '%', item).className = 'muted';
    const tr = el('tr', null, methodology);
    rowHeader(tr, phase.name);
    el('td', phase.peakOpen + ' 至 ' + phase.peakClose, tr);
    el('td', phase.lowThrough, tr);
  }
}

function valuationTable(data) {
  const body = dataTable('valuations', ['估值样本', '收盘 A / H', 'A / H 股数', '人民币 / 港元', '市值（亿元）', 'TTM 净利（亿元）', 'PE（倍）', '已知财务披露']);
  const shares = new Intl.NumberFormat('zh-CN');
  for (const [code, rows] of Object.entries(data.valuations)) {
    for (const row of rows) {
      const tr = el('tr', null, body);
      const cell = rowHeader(tr, (code === '601012' ? '隆基 ' : '中际 ') + row.date);
      el('small', row.label, cell);
      el('td', decimal(row.aClose) + (row.hClose ? ' / ' + decimal(row.hClose) : ''), tr);
      el('td', shares.format(row.aShares) + (row.hShares ? ' / ' + shares.format(row.hShares) : ''), tr);
      el('td', row.cnyPerHkd?.toFixed(4) ?? '—', tr);
      for (const value of [row.marketCap, row.ttm, row.pe]) el('td', decimal(value), tr);
      const filing = el('td', row.financialPeriod, tr);
      source(row.financialDate, row.financialSource, el('small', null, filing));
    }
  }
}

function announcements(events) {
  for (const event of events) {
    const li = el('li', null, byId(event.group + '-events'));
    const metadata = el('div', null, li);
    metadata.className = 'event-meta';
    el('time', event.date, metadata).dateTime = event.date;
    el('span', event.issuer + ' · ' + event.kind, metadata);
    el('b', event.title, li);
    el('p', event.note, li);

    const metrics = el('p', null, li);
    metrics.className = 'event-metrics muted tabular';
    const company = event.group === 'pv' ? '隆基' : '中际';
    const before = event.before ? decimal(event.before.pe) : '缺前值';
    const after = event.indexAfter ? decimal(event.after?.pe) : '待后续收盘';
    el('span', company + ' PE（倍） ' + before + ' → ' + after, metrics);
    if (event.before && event.after && event.before.ttm !== event.after.ttm) {
      el('span', '滚动净利（亿元） ' + decimal(event.before.ttm) + ' → ' + decimal(event.after.ttm), metrics);
    }
    const dateRange = (event.indexBefore ?? '缺前值') + ' → ' + (event.indexAfter ?? '待后续收盘');
    el('span', dateRange + (event.indexReturn == null ? '' : ' · 指数 ' + signed(event.indexReturn)), metrics);

    const actions = el('div', null, li);
    actions.className = 'event-actions';
    source('披露来源', event.source, actions);
    const locate = el('button', '图上定位', actions);
    locate.type = 'button';
    locate.setAttribute('aria-label', '在图上定位 ' + event.date + ' ' + event.issuer);
    locate.addEventListener('click', () => {
      mode.value = event.group;
      setupChart(event);
      byId('compare-title').focus({preventScroll: true});
      byId('compare').scrollIntoView({block: 'start'});
    });
  }
}

function comparison(data) {
  researchData = data;
  byId('research-date').textContent = '披露截至 ' + data.researchDate + ' · 行情截至 ' + data.comparisonDate;
  phaseTable(data);
  valuationTable(data);
  announcements(data.events);
  range.disabled = false;
  mode.addEventListener('change', () => setupChart());
  range.addEventListener('input', draw);
  chart.addEventListener('pointerdown', event => {
    const rect = chart.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left - 43) / (rect.width - 60)));
    range.value = Math.round(view.min + ratio * (view.max - view.min));
    draw();
  });
  new ResizeObserver(draw).observe(chart);
  new MutationObserver(draw).observe(document.documentElement, {attributes: true, attributeFilter: ['data-site-theme', 'class']});
  setupChart();
}

function json(path) {
  return fetch(path, {cache: 'no-store'}).then(response => {
    if (!response.ok) throw new Error(`${response.status}`);
    return response.json();
  });
}

json('/tools/optical-cycle/data/latest.json').then(snapshot).catch(() => { byId('status').textContent = '收盘快照加载失败，请刷新重试。'; });
json('/tools/optical-cycle/data/phase-research.json').then(comparison).catch(() => {
  byId('chart-caption').textContent = '行业比较数据加载失败，请刷新重试。';
  chart.hidden = true;
  range.disabled = true;
  mode.disabled = true;
});
