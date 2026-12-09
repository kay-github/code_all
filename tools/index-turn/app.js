(() => {
  const el = id => document.getElementById(id);
  const filters = [...document.querySelectorAll('[data-filter]')];
  const kinds = { up: '上涨反转', down: '下跌风险' };
  const stateText = { current: '已更新', refreshing: '更新中', source_pending: '等待收盘数据', failed: '更新暂未完成' };
  let latest = null;
  let showSignals = false;
  let poll;
  let loading = false;

  const pct = n => Number.isFinite(n) ? (n > 0 ? '+' : '') + (n * 100).toFixed(2) + '%' : '—';
  const point = n => Number.isFinite(n) ? n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const tone = n => n > 0 ? 'up' : n < 0 ? 'down' : '';
  const text = (tag, value, className = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = value;
    return node;
  };

  function cell(label, primary, secondary, className) {
    const node = document.createElement('td');
    node.dataset.label = label;
    node.append(text(secondary ? 'strong' : 'span', primary, className));
    if (secondary) node.append(text('small', secondary));
    return node;
  }

  function renderRows() {
    if (!latest) return;
    const rows = latest.indexes.filter(item => !showSignals || item.signal);
    el('index-rows').replaceChildren(...rows.map(item => {
      const row = document.createElement('tr');
      const phase = item.phase > 0 ? '上涨阶段' : item.phase < 0 ? '下跌阶段' : '等待阶段确认';
      const extreme = item.extremeDate ? `${item.extremeDate} · ${item.extremeAge} 日前` : null;
      row.append(
        cell('指数', item.name, item.code),
        cell('收盘', point(item.close), null, 'num'),
        cell('已确认阶段', phase),
        cell('距阶段极值', pct(item.distance), extreme, 'num ' + tone(item.distance)),
        cell('近 5 日', pct(item.momentum), null, 'num ' + tone(item.momentum)),
        cell('当日信号', kinds[item.signal] ?? '—', null, item.signal ?? ''),
      );
      return row;
    }));
    el('index-empty').hidden = rows.length > 0;
    el('index-empty').textContent = '这个收盘数据日没有新信号。';
  }

  function render(data) {
    latest = data;
    const state = data.status?.state;
    el('status').dataset.state = state || 'failed';
    el('status').textContent = stateText[state] || '状态未知';
    el('status').title = data.status?.detail || '';
    el('asof').textContent = `收盘数据日 ${data.asOf}`;
    const generated = new Date(data.generatedAt);
    el('updated').textContent = Number.isFinite(generated.getTime())
      ? '核算于北京时间 ' + new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' }).format(generated)
      : '';
    el('coverage').textContent = data.indexes.length + ' 只';
    el('source').textContent = data.source;
    el('version').textContent = `规则 ${data.version} · 数据校验 ${data.sha256.slice(0, 12)}`;
    for (const direction of Object.keys(kinds)) {
      const names = data.signals.filter(item => item.direction === direction).map(item => item.name);
      el(direction + '-count').textContent = String(names.length);
      el(direction + '-list').textContent = names.join('、') || '无新触发';
    }
    el('history').replaceChildren(...data.recent.slice(0, 20).map(item => {
      const row = document.createElement('li');
      const time = text('time', item.date);
      time.dateTime = item.date;
      const link = text('a', item.name);
      link.href = '/bianpan/alert?date=' + encodeURIComponent(item.date);
      row.append(time, link, text('strong', kinds[item.direction], item.direction));
      return row;
    }));
    el('history-empty').hidden = data.recent.length > 0;
    const study = data.research;
    if (study) {
      el('research-meta').textContent = study.asOf
        ? `自 ${study.from} 起跟踪 · 截至 ${study.asOf} · 仍在观察 ${study.pending} 条`
        : `实盘跟踪从 ${study.from} 起记录。提醒满 63 个交易日后计入命中统计。`;
      const line = outcomes => Object.keys(kinds).map(side => {
        const r = outcomes[side];
        return `${kinds[side]}命中 ${r.matched}/${r.alerts} 条，覆盖 ${r.covered}/${r.turns} 次转折`;
      });
      el('research-counts').replaceChildren(...line(study.outcomes).map(label => text('li', label)));
      el('research-history').hidden = !study.weekly.length;
      el('research-weeks').replaceChildren(...study.weekly.map(week =>
        text('li', `${week.asOf} · ${line(week.outcomes).join('；')} · 观察中 ${week.pending} 条`)));
    }
    renderRows();
  }

  async function load() {
    if (loading) return;
    loading = true;
    el('refresh').disabled = true;
    clearTimeout(poll);
    try {
      const response = await fetch('/api/index-turn', { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw Error('snapshot unavailable');
      const data = await response.json();
      if (!Array.isArray(data.indexes) || !Array.isArray(data.signals) || !Array.isArray(data.recent)) throw Error('invalid snapshot');
      render(data);
      if (data.status?.state !== 'current') poll = setTimeout(load, 60000);
    } catch (error) {
      el('status').dataset.state = 'failed';
      el('status').textContent = '收盘数据读取失败';
      if (!latest) el('index-empty').textContent = '暂时无法读取快照，可以重试。';
    } finally {
      el('refresh').disabled = false;
      loading = false;
    }
  }

  for (const button of filters) {
    button.addEventListener('click', () => {
      showSignals = button.dataset.filter === 'signals';
      for (const option of filters) option.setAttribute('aria-pressed', String(option === button));
      renderRows();
    });
  }
  el('refresh').addEventListener('click', load);
  load();
})();
