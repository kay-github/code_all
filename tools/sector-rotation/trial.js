(() => {
  const byId = id => document.getElementById(id);
  const labels = { trend: '120 日趋势', incumbent: '现版因子', equal: '同池等权' };
  const keys = Object.keys(labels);
  const linePatterns = { trend: [], incumbent: [6, 4], equal: [2, 4] };
  const format = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });
  const signed = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  const localClock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' });
  const chart = byId('trial-chart');
  const history = byId('trial-history');
  const historyStep = 15;
  let historyLimit = historyStep;
  let shown;
  let busy = false;

  function node(tag, text, className) {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function pct(value) {
    return value == null ? '—' : format.format(value);
  }

  function metric(cell, title, value) {
    const pair = node('div');
    pair.append(node('dt', title), node('dd', value));
    cell.append(pair);
  }

  function renderStatus(data) {
    const [date, time] = localClock.format(new Date()).split(' ');
    const day = new Date(date + 'T00:00:00Z');
    if (time < '17:15') day.setUTCDate(day.getUTCDate() - 1);
    while ([0, 6].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() - 1);
    const expected = day.toISOString().slice(0, 10);
    const text = data.days.length
      ? '行情截至 ' + data.asOf + ' · ' + data.source + (data.asOf < expected ? ' · 等待新日线（可能休市）' : '')
      : expected >= data.spec.start
        ? '首日收盘数据尚未入账 · 开盘计划已锁定'
        : '开盘计划已锁定 · 首笔结果在 ' + data.spec.start + ' 收盘后生成';
    if (byId('trial-status').textContent !== text) byId('trial-status').textContent = text;
  }

  function drawChart() {
    if (!shown?.days.length || !chart.clientWidth) return;
    const context = chart.getContext('2d');
    if (!context) return;
    const w = chart.clientWidth, h = chart.clientHeight;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    chart.width = Math.round(w * scale);
    chart.height = Math.round(h * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    const theme = getComputedStyle(chart);
    const property = byId('trial-chart-field').value;
    const name = property === 'drawdown' ? '当前回撤' : '累计净收益';
    const days = shown.days;
    const series = Object.fromEntries(keys.map(key => [key, [0, ...days.map(day => day.groups[key][property])]]));
    let min = 0, max = 0;
    for (const values of Object.values(series)) for (const value of values) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    const inset = Math.max((max - min) * .12, .0005);
    const left = 58, right = w - 8, top = 13, bottom = h - 25;
    if (right <= left || bottom <= top) return;
    const y = value => bottom - (value - min + inset) / (max - min + 2 * inset) * (bottom - top);
    const x = index => left + (right - left) * index / days.length;
    context.font = '11px system-ui, sans-serif';
    context.textBaseline = 'middle';
    context.textAlign = 'right';
    const ticks = [...new Set([0, min, max])];
    if (min === max) ticks.push(-inset, inset);
    for (const tick of ticks) {
      if (tick !== 0 && Math.abs(y(tick) - y(0)) < 14) continue;
      context.beginPath();
      context.strokeStyle = theme.getPropertyValue('--line').trim();
      context.lineWidth = tick === 0 ? 1.5 : 1;
      context.moveTo(left, y(tick));
      context.lineTo(right, y(tick));
      context.stroke();
      context.fillStyle = theme.getPropertyValue('--muted').trim();
      context.fillText(pct(tick), left - 6, y(tick));
    }
    for (const [key, values] of Object.entries(series)) {
      const color = theme.getPropertyValue('--trial-' + key).trim();
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineWidth = 2;
      context.setLineDash(linePatterns[key]);
      context.beginPath();
      context.moveTo(x(0), y(0));
      values.slice(1).forEach((value, i) => context.lineTo(x(i + 1), y(value)));
      context.stroke();
      context.beginPath();
      context.arc(x(days.length), y(values.at(-1)), 2.5, 0, Math.PI * 2);
      context.fill();
    }
    context.fillStyle = theme.getPropertyValue('--muted').trim();
    context.textAlign = 'left';
    context.fillText('建仓前', left, h - 9);
    context.textAlign = 'right';
    context.fillText(days.at(-1).date.slice(5), right, h - 9);
    const latest = keys.map(key => labels[key] + ' ' + pct(series[key].at(-1))).join(' · ');
    byId('trial-chart-caption').textContent = days[0].date + ' 至 ' + days.at(-1).date + ' · ' + name + ' · ' + latest;
    chart.setAttribute('aria-label', name + '走势');
  }

  function renderHistory() {
    if (!shown?.days.length || !history.open) return;
    const { days } = shown;
    byId('trial-days').replaceChildren(...days.slice(-historyLimit).reverse().map(day => {
      const row = node('tr');
      row.append(node('td', day.date, 'fit'));
      for (const key of keys) {
        const summary = day.groups[key];
        const cell = node('td', signed.format(summary.total), 'fit');
        cell.append(node('small', '回撤 ' + pct(summary.drawdown), 'ticker'));
        row.append(cell);
      }
      return row;
    }));
    const more = byId('trial-more');
    more.hidden = days.length <= historyStep;
    more.disabled = days.length <= historyLimit;
    more.textContent = more.disabled ? '已显示全部日期' : '再显示 ' + Math.min(historyStep, days.length - historyLimit) + ' 日';
  }

  function render(data) {
    shown = data;
    const { days, spec, signal, sectors, review } = data;
    const last = days.at(-1);
    const captions = new Map(sectors.map(({ code, name }) => [code, name]));
    const names = codes => codes.length === sectors.length ? '全部 ' + codes.length + ' 个板块' :
      codes.map(code => captions.get(code)).join('、') || '无';
    byId('trial-start').textContent = '含成本模拟 · 从 ' + spec.start + ' 开始';
    byId('trial-evaluation').textContent = review
      ? '首轮 ' + review.sessions + ' 日 · ' + review.asOf +
        (review.passed ? ' · 达到替换前复核条件' : ' · 未达替换门槛')
      : '首轮验证 ' + days.length + ' / ' + spec.reviewSessions + ' 个交易日';
    byId('trial-progress').max = spec.reviewSessions;
    byId('trial-progress').value = Math.min(days.length, spec.reviewSessions);
    byId('trial-signal-heading').textContent = last ? '最新信号与模拟持有' : '首日开盘计划';
    byId('trial-signal-date').textContent = signal.date + (last ? ' 收盘确认 · 双周评估' : ' 收盘确认 · 开盘初始化依据');
    byId('trial-signals').replaceChildren(...keys.map(key => {
      const { selected, entered, exited } = signal.groups[key];
      const prior = last?.groups[key];
      const item = node('li');
      item.append(node('h3', labels[key]), node('p', (last ? '本期目标 ' : '计划持有 ') + names(selected)));
      if (prior) {
        if (entered.length || exited.length) item.append(node('p', '入场 ' + names(entered) + ' · 离场 ' + names(exited)));
        item.append(node('p', '模拟持有 ' + names(prior.held), 'trial-execution'));
        if (data.pending[key]) {
          item.append(node('p', prior.execution === 'deferred'
            ? '今日开盘受限 · 目标待执行' : '目标待执行 · 下一个可成交开盘', 'trial-pending'));
        } else if (prior.execution === 'filled') {
          item.append(node('p', '今日按开盘价完成模拟调仓'));
        }
      } else if (key === 'trend') {
        item.append(node('p', '计划股票仓位 ' + pct(selected.length / sectors.length)));
      }
      return item;
    }));
    byId('trial-sectors').replaceChildren(...sectors.map(({ code, name, distance }) => {
      const trend = signal.groups.trend;
      const status = !last ? (trend.selected.includes(code) ? '计划持有' : '观察') :
        trend.entered.includes(code) ? '入场' : trend.exited.includes(code) ? '离场' :
        trend.selected.includes(code) ? '继续入选' : '观察';
      const row = node('tr');
      const title = node('td', name);
      title.append(node('small', code, 'ticker'));
      const color = distance > 0 ? 'up' : distance < 0 ? 'down' : '';
      row.append(title, node('td', distance == null ? '—' : signed.format(distance), 'fit ' + color), node('td', status));
      return row;
    }));

    byId('trial-overview').hidden = !last;
    byId('trial-stress').hidden = !last;
    history.hidden = !last;
    byId('trial-data').hidden = false;
    if (!last) return;

    byId('trial-metrics').replaceChildren(...keys.map(key => {
      const { total, maxDrawdown, exposure } = last.groups[key];
      const box = node('article', null, 'trial-metric');
      const color = total > 0 ? 'up' : total < 0 ? 'down' : '';
      const breakdown = node('dl');
      metric(breakdown, '最大回撤', pct(maxDrawdown));
      metric(breakdown, '收盘仓位', pct(exposure));
      const primary = node('div', null, 'trial-net');
      primary.append(node('small', '累计净收益'), node('strong', signed.format(total), color));
      box.append(node('h3', labels[key]), primary, breakdown);
      return box;
    }));
    byId('trial-stress-results').replaceChildren(...keys.map(key => {
      const row = node('tr');
      const title = node('th', labels[key]);
      title.scope = 'row';
      row.append(title, node('td', signed.format(data.stress[key]), 'fit'),
        node('td', data.sharpe[key] == null ? '—' : data.sharpe[key].toFixed(2), 'fit'));
      return row;
    }));
    renderHistory();
    drawChart();
  }

  async function refresh(manual = false) {
    if (busy) return;
    busy = true;
    const button = byId('trial-refresh');
    button.disabled = true;
    try {
      const response = await fetch('/api/investment-market?view=sector-rotation-trial', {
        cache: manual ? 'no-cache' : 'default', signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw Error('前瞻对照暂不可用');
      const data = await response.json();
      if (!data.spec?.version || !Array.isArray(data.days)) throw Error('前瞻快照格式无效');
      if (!shown || data.asOf > shown.asOf ||
          (data.asOf === shown.asOf && data.generatedAt !== shown.generatedAt)) render(data);
      renderStatus(shown);
    } catch {
      byId('trial-status').textContent = shown
        ? '暂时无法获取更新，显示已读取的记录 · 截至 ' + shown.asOf
        : '前瞻对照暂不可用，可稍后刷新。';
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  byId('trial-refresh').addEventListener('click', () => refresh(true));
  byId('trial-chart-field').addEventListener('change', drawChart);
  history.addEventListener('toggle', renderHistory);
  byId('trial-more').addEventListener('click', () => {
    historyLimit += historyStep;
    renderHistory();
  });
  document.addEventListener('sitethemechange', drawChart);
  new ResizeObserver(drawChart).observe(chart);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 5 * 60_000);
  refresh();
})();
