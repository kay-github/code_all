'use strict';

const byId = id => document.getElementById(id);
const p = (value, unit = '%') => value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(1)}${unit}`;
const fixed = (value, unit = '') => value == null ? '—' : `${value.toFixed(1)}${unit}`;
const day = value => Date.parse(`${value}T00:00:00Z`) / 86400000;
const colors = ['#8270de', '#0e8ca4', '#c07d25', '#ba5468'];
const chart = byId('chart');
const mode = byId('chart-mode');
const range = byId('chart-position');
let historyData;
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
  status.textContent = age > 4 ? `更新滞后 · 上次 ${data.label}` : data.label;
  if (data.level != null && age <= 4) status.dataset.level = data.level;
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

function buildSeries(key, name, color, baseDate, min, max, dashed = false) {
  const values = historyData.series[key];
  const base = values.find(row => row[0] === baseDate)[1];
  return {key, name, color: colors[color], dashed, values: values.map(([date, value]) => ({
    date, y: 100 * value / base, x: day(date) - day(baseDate)
  })).filter(row => row.x >= min && row.x <= max)};
}

function nearest(points, x) {
  if (!points.length || x < points[0].x - 5 || x > points.at(-1).x + 5) return null;
  return points.reduce((a, b) => Math.abs(a.x - x) <= Math.abs(b.x - x) ? a : b);
}

function draw() {
  if (!view) return;
  const rect = chart.getBoundingClientRect();
  if (rect.width < 1) return;
  const pixelRatio = window.devicePixelRatio || 1;
  chart.width = rect.width * pixelRatio;
  chart.height = rect.height * pixelRatio;
  const ctx = chart.getContext('2d');
  ctx.scale(pixelRatio, pixelRatio);
  const theme = getComputedStyle(chart);
  const width = rect.width, height = rect.height;
  const left = 44, right = width - 13, top = 14, bottom = height - 30;
  const {min, max, series} = view;
  const step = view.yMax > 380 ? 200 : (view.yMax > 190 ? 50 : 25);
  const high = Math.ceil(view.yMax / step) * step;
  const xx = value => left + (right - left) * (value - min) / (max - min);
  const yy = value => bottom - (bottom - top) * value / high;
  ctx.font = '11px system-ui,sans-serif';
  ctx.fillStyle = theme.getPropertyValue('--muted');
  ctx.strokeStyle = theme.getPropertyValue('--line');
  ctx.textAlign = 'right';
  for (let n = 0; n <= high; n += step) {
    const y = yy(n);
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
    ctx.fillText(n.toString(), left - 6, y + 4);
  }
  const axisSteps = width > 600 ? 6 : 4;
  ctx.textAlign = 'center';
  for (let i = 0; i <= axisSteps; i++) {
    const x = Math.round(min + (max - min) * i / axisSteps);
    const text = view.overlay ? `${x > 0 ? '+' : ''}${x}天` :
      new Date((day(view.base) + x) * 86400000).toISOString().slice(2, 10);
    const edge = ctx.measureText(text).width / 2 + 2;
    ctx.fillText(text, Math.max(edge, Math.min(width - edge, xx(x))), bottom + 21);
  }
  if (view.overlay) {
    ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(xx(0), top); ctx.lineTo(xx(0), bottom); ctx.stroke();
  }
  let detail = [];
  const cursor = +range.value;
  const marker = xx(cursor);
  ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(marker, top); ctx.lineTo(marker, bottom); ctx.stroke();
  for (const line of series) {
    ctx.strokeStyle = line.color;
    ctx.lineWidth = 2.2;
    ctx.setLineDash(line.dashed ? [5, 4] : []);
    ctx.beginPath();
    line.values.forEach((point, i) => i ? ctx.lineTo(xx(point.x), yy(point.y)) : ctx.moveTo(xx(point.x), yy(point.y)));
    ctx.stroke();
    const point = nearest(line.values, cursor);
    if (!point) continue;
    detail.push(`${line.name} ${point.date} · ${fixed(point.y)}`);
    ctx.fillStyle = line.color;
    ctx.beginPath(); ctx.arc(xx(point.x), yy(point.y), 3.7, 0, Math.PI * 2); ctx.fill();
  }
  byId('chart-detail').textContent = detail.join('　｜　') || '这一日无对应收盘数据';
}

function jump(label, destination) {
  const button = el('button', label, byId('turn-buttons'));
  button.type = 'button';
  button.addEventListener('click', () => { range.value = destination; draw(); });
}

function setupChart() {
  const {pv, longi, optical} = historyData.summary;
  const layout = mode.value;
  const overlay = layout === 'overlay';
  const base = overlay ? pv.peak : (layout === 'pv' ? historyData.series.pv[0][0] : '2025-04-07');
  const min = overlay ? -310 : 0;
  const max = overlay ? 335 : day(layout === 'pv' ? '2024-12-31' : historyData.comparisonDate) - day(base);
  if (overlay) {
    byId('chart-caption').textContent = '峰值记作 100。横轴是各自距离峰值的自然日，光通信线止于已有行情。';
  } else {
    byId('chart-caption').textContent = `起点 ${base} 记作 100，按实际日期显示。`;
  }
  let series;
  if (overlay) series = [buildSeries('pv', '光伏指数', 0, pv.peak, min, max), buildSeries('optical', '光通信三股', 1, optical.peak, min, max),
    buildSeries('longi', '隆基绿能', 2, longi.peak, min, max, true)];
  else if (layout === 'pv') series = [buildSeries('pv', '光伏指数', 0, base, min, max), buildSeries('longi', '隆基绿能', 2, base, min, max, true)];
  else series = [buildSeries('optical', '光通信三股', 1, base, min, max), buildSeries('benchmark', '创业板指', 0, base, min, max, true)];
  view = {overlay, base, min, max, series, yMax: Math.max(...series.flatMap(line => line.values.map(row => row.y)))};
  range.min = min;
  range.max = max;
  range.value = overlay ? 0 : max;
  byId('legend').replaceChildren();
  for (const line of series) {
    const token = el('span', line.name, byId('legend'));
    token.style.setProperty('--legend', line.color);
    token.classList.toggle('dashed', line.dashed);
  }
  byId('turn-buttons').replaceChildren();
  if (overlay) {
    jump('各自峰值', 0);
    jump('光通信低点', day(optical.trough) - day(optical.peak));
    jump('11 月 27 日', day(optical.rebound) - day(optical.peak));
    jump('光伏低点', day(pv.trough) - day(pv.peak));
    jump('光伏反弹顶', day(pv.rebound) - day(pv.peak));
  } else if (layout === 'pv') {
    jump('2022 年春低点', day(pv.trough) - day(base));
    jump('2022 年夏反弹顶', day(pv.rebound) - day(base));
    jump('2023 年硅片降价', day('2023-05-29') - day(base));
    jump('2023 年三季报', day('2023-10-31') - day(base));
  } else {
    jump('2026 年本轮高点', day(optical.peak) - day(base));
    jump('本轮低点', day(optical.trough) - day(base));
    jump('最新收盘', max);
  }
  draw();
}

function comparison(data) {
  historyData = data;
  const {pv, longi, optical, opticalAutumn} = data.summary;
  for (const [label, block] of [['光伏指数', pv], ['隆基绿能', longi], ['光通信三股 · 六月高点', optical], ['光通信三股 · 九月高点', opticalAutumn]]) {
    const item = el('div', null, byId('historical-moves'));
    el('b', label, item);
    el('p', `${block.peak} → ${block.trough}　${p(block.drawdown)}`, item);
    el('p', `至 ${block.rebound}　反弹 ${p(block.bounce)}，距前高 ${p(block.distance)}`, item);
  }
  const table = el('table', null, byId('valuations'));
  const header = el('tr', null, el('thead', null, table));
  for (const label of ['样本与日期', '收盘价（元）', 'PE TTM（倍）', '滚动利润（亿元）']) el('th', label, header).scope = 'col';
  const body = el('tbody', null, table);
  for (const code of ['601012', '300308']) {
    for (const [date, row] of Object.entries(data.valuation[code] ?? {})) {
      const tr = el('tr', null, body);
      el('td', `${code === '601012' ? '隆基' : '中际'} ${date}`, tr);
      for (const number of [row.close, row.pe, row.profitTTM]) el('td', fixed(number), tr);
    }
  }
  mode.addEventListener('change', setupChart);
  range.addEventListener('input', draw);
  chart.addEventListener('pointerdown', event => {
    const rect = chart.getBoundingClientRect();
    const proportion = Math.min(1, Math.max(0, (event.clientX - rect.left - 44) / (rect.width - 57)));
    range.value = Math.round(view.min + proportion * (view.max - view.min));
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

json('data/latest.json').then(snapshot).catch(() => { byId('status').textContent = '收盘快照加载失败，请刷新重试。'; });
json('data/history.json').then(comparison).catch(() => {
  byId('chart-caption').textContent = '历史行情加载失败，请刷新重试。';
  chart.hidden = true;
  range.disabled = true;
});
