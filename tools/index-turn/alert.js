(() => {
  const el = id => document.getElementById(id);
  const date = new URLSearchParams(location.search).get('date');
  const labels = { up: '上涨反转', down: '下跌风险' };
  const deliveries = {
    sent: '微信已发出', failed: '微信发送失败', accepted: '平台已受理，等待微信发送回执',
    sending: '提交中', pending: '等待推送', quiet: '当日无信号',
    historical: '历史回放', no_receipt: '当日无发送记录', uncertain: '暂未找到发送结果',
    not_ready: '等待交易日数据',
  };
  const beijing = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' });
  let polls = 0;
  const point = value => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const percent = value => (value > 0 ? '+' : '') + (value * 100).toFixed(2) + '%';
  const text = (tag, value, className = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = value;
    return node;
  };

  function metric(name, value, className = '') {
    const node = text('div', '', className);
    node.append(text('dt', name), text('dd', value));
    return node;
  }

  function renderSignal(signal) {
    const card = text('article', '', 'signal ' + signal.direction);
    const heading = text('h2', signal.name);
    heading.append(text('span', signal.code, 'code'));
    const header = document.createElement('header');
    header.append(heading, text('span', labels[signal.direction], 'direction'));
    const stats = text('dl', '', 'metrics');
    stats.append(metric('收盘点位', point(signal.close)),
      metric('距阶段极值', percent(signal.distance), 'move'), metric('近 5 日', percent(signal.momentum)));
    card.append(header, stats, text('p', `阶段极值 ${signal.extremeDate} · 距该日 ${signal.extremeAge} 个交易日`, 'extreme'));
    return card;
  }

  function render(batch) {
    const signals = batch.signals;
    const state = batch.delivery?.state;
    const count = side => signals.filter(item => item.direction === side).length;
    el('date').dateTime = batch.date;
    el('date').textContent = `${batch.date} · A 股收盘`;
    el('heading').textContent = signals.length ? `${signals.length} 项宽基变盘信号` : '收盘信号';
    el('summary').textContent = signals.length
      ? `上涨反转 ${count('up')} 项 · 下跌风险 ${count('down')} 项`
      : state === 'not_ready' ? '该日期的完整快照尚未就绪。' : '该日期没有触发记录。';
    el('receipt').hidden = !signals.length;
    el('receipt').dataset.state = state || '';
    el('delivery').textContent = deliveries[state] || '状态未知';
    el('receipt-time').textContent = batch.delivery?.at ? '北京时间 ' + beijing.format(new Date(batch.delivery.at)) : '';
    el('source').textContent = [batch.source, batch.version].filter(Boolean).join(' · ');
    el('empty').hidden = true;
    el('method').hidden = !signals.length;
    el('signals').replaceChildren(...signals.map(renderSignal));
    if (signals.length && ['sending', 'accepted', 'pending'].includes(state) && polls < 10) {
      polls += 1;
      setTimeout(load, 15000);
    }
  }

  async function load() {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      el('empty').textContent = '请选择一条有交易日期的触发记录。';
      return;
    }
    try {
      const response = await fetch('/api/index-turn/alert?date=' + encodeURIComponent(date), {
        cache: 'no-store', signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw Error('unavailable');
      render(await response.json());
    } catch {
      el('empty').hidden = false;
      el('empty').textContent = '暂时不能读取该交易日的记录。';
    }
  }

  load();
})();
