/* 美股 QDII 额度监测 · 页面逻辑（零依赖，读取同目录 data/latest.json 与 data/history.json） */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  // 页面通过短链 /qdii 重写访问时，相对路径会被解析到站点根；数据地址一律从脚本自身位置派生。
  const DATA_BASE = (() => {
    const src = document.currentScript && document.currentScript.src;
    return src ? new URL('./data/', src).pathname : '/tools/qdii-quota/data/';
  })();
  const STATE_LABEL = {
    open: '开放申购',
    limited: '限大额',
    suspended: '暂停申购',
    closed: '封闭期',
    unknown: '暂无状态',
  };
  const LEVEL_LABEL = { major: '重大', minor: '一般', info: '线索' };
  const state = {
    data: null,
    history: null,
    tab: 'board',
    q: '',
    stateFilter: 'all',
    groupFilter: 'all',
    onlyOnSale: true,
    eventFilter: 'all',
    opened: new Set(),
  };
  let loadError = '';

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  function fmtLimit(value, suffix = '') {
    if (value == null) return '—';
    let text;
    if (value >= 10000) {
      const wan = Number((value / 10000).toFixed(4));
      text = `${wan}万元`;
    } else {
      const num = Number(Number(value).toFixed(2));
      text = `${num}元`;
    }
    return suffix ? `${text}${suffix}` : text;
  }

  function fmtAum(value) {
    if (value == null) return '—';
    if (value >= 1) return `${Number(value.toFixed(2))} 亿元`;
    return `${Math.round(value * 10000)} 万元`;
  }

  function shareLabel(share) {
    return share === '主' ? '主份额' : `${share} 类`;
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    return String(iso).replace('T', ' ').slice(0, 16);
  }

  function addDays(dateStr, delta) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
  }

  function eventDirectionClass(ev) {
    if (!ev) return 'info';
    if (ev.direction === 'loosen') return 'loosen';
    if (ev.direction === 'tighten') return 'tighten';
    return 'info';
  }

  function openness(cls) {
    const st = cls.state;
    if (st === 'open') return [4, 0];
    if (st === 'limited' && cls.limit != null) return [3, cls.limit];
    if (st === 'limited') return [2, 0];
    if (st === 'unknown') return [1, 0];
    return [0, 0];
  }

  function pickBest(classes) {
    if (!classes.length) return null;
    const noQuota = new Set(['suspended', 'closed']);
    const buyable = classes.filter(c => !noQuota.has(c.state));
    const pool = buyable.length ? buyable : classes;
    return pool.slice().sort((a, b) => {
      const [ra, la] = openness(a);
      const [rb, lb] = openness(b);
      if (ra !== rb) return rb - ra;
      if (la !== lb) return lb - la;
      return String(a.code).localeCompare(String(b.code));
    })[0];
  }

  function bestText(cls) {
    if (!cls) return '—';
    if (cls.state === 'open') return '不限额度';
    if (cls.state === 'limited') return cls.limit == null ? '限大额 · 未披露' : `单日 ${fmtLimit(cls.limit)}`;
    if (cls.state === 'closed') return '封闭期';
    if (cls.state === 'suspended') return '暂停申购';
    return '暂无状态';
  }

  /* ---------------- 状态栏 ---------------- */
  function renderDataBar() {
    const bar = $('#data-bar');
    if (loadError) {
      bar.className = 'data-bar error';
      bar.innerHTML = `数据读取失败：${esc(loadError)}。请确认 data/latest.json 已发布。<button type="button" id="retry-inline">重试</button>`;
      const btn = $('#retry-inline');
      if (btn) btn.onclick = load;
      return;
    }
    const d = state.data;
    if (!d) {
      bar.className = 'data-bar';
      bar.textContent = '正在读取最新快照…';
      return;
    }
    const m = d.meta;
    const stale = [...new Set([...(m.stale_codes || []), ...(m.failed_codes || [])])];
    bar.className = 'data-bar' + (m.status === 'partial' ? ' warn' : '');
    bar.innerHTML = [
      `检查日期 <strong>${esc(m.date)}</strong>`,
      `生成时间 ${esc(fmtDateTime(m.generated_at))}`,
      `覆盖 ${m.pool_size} 份额 / ${m.family_count} 系列`,
      `第 ${m.days_tracked} 天监测`,
      m.status === 'partial' ? `部分份额抓取失败，沿用上一版状态：${esc(stale.join('、'))}` : '数据状态：正常',
    ].map(x => `<span>${x}</span>`).join('<span class="sep">·</span>');
  }

  /* ---------------- 概览 ---------------- */
  function renderOverview() {
    const d = state.data;
    const s = d.summary;
    const st = s.states;
    const ost = s.on_sale_states;
    $('#overview-sub').textContent = `监测池 ${s.classes} 个份额 / ${s.families} 个系列；今日为第 ${d.meta.days_tracked} 天记录（起始 ${d.meta.first_date}）`;
    const pill = $('#snapshot-pill');
    pill.className = 'pill ' + (d.meta.status === 'partial' ? 'partial' : 'ok');
    pill.textContent = d.meta.status === 'partial' ? '部分更新' : '数据正常';

    const kpis = [
      { cls: '', label: '监测份额', value: s.classes, sub: `${s.families} 系列 · ${d.indices.length} 指数` },
      { cls: 'k-open', label: '开放申购', value: st.open, sub: `在售 ${ost.open} 只 · 不限额度` },
      { cls: 'k-limited', label: '限大额', value: st.limited, sub: `在售 ${ost.limited} 只` },
      { cls: 'k-susp', label: '暂停申购 / 封闭', value: st.suspended + st.closed, sub: `在售 ${ost.suspended + ost.closed} 只` },
      { cls: '', label: '今日变化', value: s.changed_today, sub: `重大 ${s.major_today} 条` },
      { cls: 'k-major', label: '近 30 日变化', value: s.events_30d, sub: `重大 ${s.major_30d} 条` },
    ];
    $('#kpis').innerHTML = kpis.map(k => `<div class="${k.cls}"><dt>${k.label}</dt><dd>${k.value}<small>${esc(k.sub)}</small></dd></div>`).join('');

    const noQuota = st.suspended + st.closed;
    const total = Math.max(1, st.open + st.limited + noQuota + st.unknown);
    const segs = [
      ['open', st.open, '开放申购'],
      ['limited', st.limited, '限大额'],
      ['suspended', noQuota, '暂停 / 封闭'],
      ['unknown', st.unknown, '暂无状态'],
    ];
    $('#state-bar').innerHTML = segs.map(([key, count]) => count
      ? `<i class="seg-${key}" style="width:${(count / total * 100).toFixed(2)}%" title="${key} ${count}"></i>` : '').join('');
    $('#state-legend').innerHTML = segs.map(([key, count, label]) =>
      `<span><i class="seg-${key}"></i>${label} <b>${count}</b></span>`).join('');

    const buckets = new Map();
    let openOnSale = 0;
    d.families.forEach(fam => fam.classes.forEach(cls => {
      if (!cls.on_sale) return;
      if (cls.state === 'open') openOnSale += 1;
      if (cls.state === 'limited') {
        const key = cls.limit == null ? '未披露' : fmtLimit(cls.limit);
        buckets.set(key, (buckets.get(key) || 0) + 1);
      }
    }));
    const numericBuckets = [...buckets.entries()].filter(([k]) => k !== '未披露')
      .map(([k, n]) => [parseFloat(k), k, n]).sort((a, b) => a[0] - b[0]);
    const bucketHtml = [];
    if (openOnSale) bucketHtml.push(`<span class="limit-bucket">不限额度<span>${openOnSale} 只</span></span>`);
    numericBuckets.forEach(([, label, n]) => bucketHtml.push(`<span class="limit-bucket">${esc(label)}/日<span>${n} 只</span></span>`));
    if (buckets.has('未披露')) bucketHtml.push(`<span class="limit-bucket">未披露<span>${buckets.get('未披露')} 只</span></span>`);
    $('#limit-buckets').innerHTML = bucketHtml.join('') || '<p class="muted">当前没有在售的限大额份额。</p>';

    const notes = [`限购口径：天天基金展示的「单日累计购买上限」`, `数据源：${d.meta.source}`];
    if (st.unknown) notes.push(`暂无状态 ${st.unknown} 份（多为新设 T 类份额，天天基金暂未披露交易状态）`);
    $('#meta-line').textContent = notes.join(' · ');

    renderTrend();
    renderMajor();
    renderWidest();
  }

  function renderTrend() {
    const box = $('#trend-box');
    const days = state.history && Array.isArray(state.history.days) ? state.history.days : [];
    box.hidden = false;
    if (days.length < 2) {
      $('#trend-title').textContent = '全池状态趋势';
      $('#trend-chart').innerHTML = `<p class="muted">历史从 ${esc(state.data.meta.first_date)} 起逐日积累，目前 ${days.length} 天；满 2 天后自动展示堆叠趋势。</p>`;
      return;
    }
    const shown = days.slice(-60);
    $('#trend-title').textContent = `全池状态趋势（近 ${shown.length} 天）`;
    const W = 600, H = 84, top = 4, bottom = 4;
    const totalKey = ['open', 'limited', 'suspended', 'closed', 'unknown'];
    const maxTotal = Math.max(...shown.map(day => totalKey.reduce((sum, k) => sum + ((day.s || {})[k] || 0), 0)), 1);
    const scale = maxTotal;
    const step = W / shown.length;
    const barW = Math.max(6, Math.min(26, step * 0.42));
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="全池每日申购状态堆叠趋势">`;
    svg += `<line x1="0" y1="${H - bottom}" x2="${W}" y2="${H - bottom}" style="stroke:var(--line);stroke-width:1"/>`;
    shown.forEach((day, idx) => {
      const s = day.s || {};
      const parts = [
        ['open', s.open || 0],
        ['limited', s.limited || 0],
        ['suspended', (s.suspended || 0) + (s.closed || 0)],
        ['unknown', s.unknown || 0],
      ];
      let y = H - bottom;
      const x = idx * step + (step - barW) / 2;
      const title = `${day.d} 开放${s.open || 0} 限大额${s.limited || 0} 暂停${(s.suspended || 0) + (s.closed || 0)} 暂无${s.unknown || 0}`;
      parts.forEach(([key, count]) => {
        if (!count) return;
        const h = (count / scale) * (H - top - bottom);
        y -= h;
        svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0.5, h).toFixed(1)}" style="fill:var(--q-${key === 'suspended' ? 'susp' : key === 'limited' ? 'limited' : key === 'open' ? 'open' : 'unknown'}-fg)"><title>${esc(title)}</title></rect>`;
      });
    });
    svg += '</svg>';
    $('#trend-chart').innerHTML = svg;
  }

  function eventCard(ev) {
    return `<article class="event-card ${ev.level === 'major' ? 'major' : ''}">
      <div>
        <div class="ec-tags">
          <span class="tag ${eventDirectionClass(ev)}">${esc(ev.label)}</span>
          <span class="tag ${ev.level === 'major' ? 'major' : 'info'}">${LEVEL_LABEL[ev.level] || esc(ev.level)}</span>
          <span class="tag idx">${esc(ev.index)}</span>
          <span class="muted">${esc(ev.family)} · ${esc(shareLabel(ev.share))}</span>
        </div>
        <p class="ec-text">${esc(ev.text)}</p>
      </div>
      <span class="ec-date">${esc(ev.date)}</span>
    </article>`;
  }

  function renderMajor() {
    const d = state.data;
    const cutoff = addDays(d.meta.date, -29);
    const majors = (d.events || []).filter(e => e.level === 'major' && e.date >= cutoff);
    const section = $('#major-section');
    if (!majors.length) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    $('#major-list').innerHTML = majors.slice(0, 8).map(eventCard).join('');
  }

  function renderWidest() {
    const widest = state.data.summary.widest || [];
    const ol = $('#widest');
    const foot = $('#widest-foot');
    if (!widest.length) {
      ol.innerHTML = '';
      foot.hidden = false;
      foot.textContent = '当前没有在售份额处于「开放申购」或「限大额」状态。';
      return;
    }
    foot.hidden = true;
    ol.innerHTML = widest.map(w => `<li>
      <strong>${esc(w.family)} · ${esc(shareLabel(w.share))}</strong>
      <span>${esc(w.index)} · ${esc(w.code)}</span>
      <b>${w.state === 'open' ? '不限额度' : `单日 ${fmtLimit(w.limit)}`}</b>
    </li>`).join('');
  }

  /* ---------------- 筛选与基金列表 ---------------- */
  function familyMatchesQuery(fam, q) {
    if (!q) return true;
    const hay = [fam.name, fam.company, fam.index, fam.index_short, fam.track_target, fam.benchmark, ...(fam.passive || [])]
      .concat(fam.classes.flatMap(c => [c.name, c.code, c.share])).join(' ').toLowerCase();
    return hay.includes(q);
  }

  function classMatchesState(cls, filter) {
    if (filter === 'all') return true;
    if (filter === 'changed') return !!cls.changed_today;
    if (filter === 'noquota') return cls.state === 'suspended' || cls.state === 'closed';
    return cls.state === filter;
  }

  function visibleFamilies() {
    const d = state.data;
    const q = state.q.trim().toLowerCase();
    const rows = [];
    d.families.forEach(fam => {
      if (state.groupFilter !== 'all' && fam.group !== state.groupFilter) return;
      if (!familyMatchesQuery(fam, q)) return;
      let classes = fam.classes.filter(c => !state.onlyOnSale || c.on_sale);
      classes = classes.filter(c => classMatchesState(c, state.stateFilter));
      if (!classes.length) return;
      rows.push({ fam, classes });
    });
    return rows;
  }

  function renderChips() {
    const d = state.data;
    const q = state.q.trim().toLowerCase();
    const baseFamilies = d.families.filter(fam => (state.groupFilter === 'all' || fam.group === state.groupFilter) && familyMatchesQuery(fam, q));
    const baseClasses = baseFamilies.flatMap(fam => fam.classes.filter(c => !state.onlyOnSale || c.on_sale));
    const counts = {
      all: baseClasses.length,
      noquota: baseClasses.filter(c => c.state === 'suspended' || c.state === 'closed').length,
      limited: baseClasses.filter(c => c.state === 'limited').length,
      open: baseClasses.filter(c => c.state === 'open').length,
      changed: baseClasses.filter(c => c.changed_today).length,
    };
    const stateOpts = [
      ['all', '全部'], ['noquota', '无额度 · 暂停/封闭'], ['limited', '限大额'], ['open', '开放申购'], ['changed', '今日变化'],
    ];
    $('#state-chips').innerHTML = stateOpts.map(([val, label]) =>
      `<button type="button" data-filter="state" data-val="${val}" aria-pressed="${state.stateFilter === val}">${label}<span class="chip-count">${counts[val]}</span></button>`).join('');

    const groupOrder = [];
    d.families.forEach(fam => { if (!groupOrder.includes(fam.group)) groupOrder.push(fam.group); });
    const groupOpts = [['all', '全部范围', d.families.length], ...groupOrder.map(g => [g, g, d.families.filter(f => f.group === g).length])];
    $('#group-chips').innerHTML = groupOpts.map(([val, label, count]) =>
      `<button type="button" data-filter="group" data-val="${esc(val)}" aria-pressed="${state.groupFilter === val}">${esc(label)}<span class="chip-count">${count}</span></button>`).join('');
  }

  function classRowHtml(cls, latestEvent) {
    const stateCls = `st-${cls.state}`;
    let change = '—';
    if (latestEvent) {
      change = `<span class="tag ${eventDirectionClass(latestEvent)}">${cls.changed_today ? '今日 · ' : ''}${esc(latestEvent.label)}</span>`;
    } else if (cls.changed_today) {
      change = '<span class="tag major">今日变化</span>';
    }
    const limitText = cls.state === 'limited'
      ? (cls.limit == null ? '未披露' : `${fmtLimit(cls.limit)}/日`)
      : (cls.state === 'open' ? '不限' : '—');
    return `<div class="class-row ${cls.changed_today ? 'changed' : ''}">
      <span class="c-share">${esc(shareLabel(cls.share))}</span>
      <span class="c-code">${esc(cls.code)}</span>
      <span class="c-state"><span class="state-pill ${stateCls}">${STATE_LABEL[cls.state] || '未知'}</span>${cls.on_sale ? '' : '<span class="tag muted-tag">非代销</span>'}${cls.stale ? '<span class="tag muted-tag">沿用</span>' : ''}</span>
      <span class="c-limit">${esc(limitText)}</span>
      <span class="c-redeem">${esc(cls.redeem || '—')}</span>
      <span class="c-change">${change}</span>
      <a class="c-link" href="${esc(cls.url)}" target="_blank" rel="noopener">天天基金 ↗</a>
    </div>`;
  }

  function familyHtml({ fam, classes }, latestByCode, filtersActive) {
    const best = pickBest(classes);
    const bestCls = best ? (best.on_sale ? `st-${best.state}` : `off`) : 'off';
    const bestLabel = best ? (best.on_sale ? '最宽' : '非代销') : '—';
    const changed = classes.some(c => c.changed_today) || fam.changed_today;
    const openAttr = (state.opened.has(fam.id) || changed || filtersActive) ? 'open' : '';
    const classesHtml = classes.map(c => classRowHtml(c, latestByCode.get(c.code))).join('');
    const anns = fam.announcements || [];
    const annHtml = anns.length ? `<details class="mini"><summary>额度相关公告（${anns.length}）</summary>
      <ul class="ann-mini">${anns.slice(0, 6).map(a => `<li><span>${esc(a.d)}</span><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.t)}</a></li>`).join('')}</ul>
    </details>` : '';
    const saleNote = state.onlyOnSale && classes.length < fam.total_classes
      ? `仅显示天天基金在售 ${classes.length}/${fam.total_classes} 份` : `${classes.length}/${fam.total_classes} 份`;
    return `<details class="family ${changed ? 'changed' : ''}" data-id="${esc(fam.id)}" ${openAttr}>
      <summary>
        <div class="f-main">
          <div class="f-line1">
            <span class="tag idx">${esc(fam.index_short)}</span>
            <span class="f-title">${esc(fam.name)}</span>
            ${changed ? '<span class="tag major">今日变化</span>' : ''}
            ${!changed && fam.changes_30d ? `<span class="tag info">近 30 日 ${fam.changes_30d} 次变化</span>` : ''}
          </div>
          <div class="f-line2">
            <span>${esc(fam.company)}</span>
            <span>跟踪 ${esc(fam.track_target)}</span>
            <span>${fam.aum_yi != null ? `规模 ${fmtAum(fam.aum_yi)}` : '规模 —'}${fam.aum_date ? `（${esc(fam.aum_date)}）` : ''}</span>
            <span>${esc(saleNote)}</span>
            ${fam.last_change ? `<span>上次变化 ${esc(fam.last_change)}</span>` : ''}
          </div>
        </div>
        <div class="f-right">
          <span class="f-best ${bestCls}"><span>${bestLabel}</span><b>${esc(bestText(best))}</b></span>
          <span class="chev" aria-hidden="true"></span>
        </div>
      </summary>
      <div class="f-body">
        <div class="f-meta">
          <span>被动属性 <b>${esc((fam.passive || []).join(' / ') || '指数')}</b></span>
          <span>成立 <b>${esc(fam.inception || '—')}</b></span>
          <span>经理 <b>${esc((fam.managers || []).join('、') || '—')}</b></span>
          ${fam.benchmark ? `<span>基准 <b>${esc(fam.benchmark)}</b></span>` : ''}
        </div>
        <div class="class-head" aria-hidden="true">
          <span>份额</span><span>代码</span><span>申购状态</span><span>单日上限</span><span>赎回</span><span>最近变化</span><span></span>
        </div>
        <div class="class-list">${classesHtml}</div>
        ${annHtml}
      </div>
    </details>`;
  }

  function renderFamilies() {
    const d = state.data;
    const rows = visibleFamilies();
    const latestByCode = new Map();
    (d.events || []).forEach(ev => { if (!latestByCode.has(ev.code)) latestByCode.set(ev.code, ev); });
    const filtersActive = state.stateFilter !== 'all' || state.groupFilter !== 'all' || !!state.q.trim();
    $('#family-list').innerHTML = rows.map(row => familyHtml(row, latestByCode, filtersActive)).join('');
    const empty = $('#empty-state');
    empty.hidden = rows.length > 0;
    if (!rows.length) {
      const tips = [];
      if (state.onlyOnSale) tips.push('当前只统计「天天基金在售份额」，可取消勾选查看全部份额（含 T / D / I / E / F 等非代销份额）');
      if (state.stateFilter !== 'all') tips.push('把状态筛选切回「全部」');
      if (state.groupFilter !== 'all') tips.push('把范围筛选切回「全部范围」');
      if (state.q.trim()) tips.push('清空搜索关键词');
      empty.textContent = '没有符合条件的基金。' + (tips.length ? '可以' + tips.join('，或') + '。' : '');
    }
  }

  /* ---------------- 变化记录 ---------------- */
  function renderEventsTab() {
    const d = state.data;
    const events = d.events || [];
    $('#events-sub').textContent = `自 ${d.meta.first_date} 起逐日比对 · 每日 ${d.meta.schedule.replace('每日 ', '')} 检查 · 当前展示最近 ${events.length} 条（全量见 events.json）`;
    const optDefs = [
      ['all', '全部'], ['major', '重大'], ['minor', '一般'],
      ['loosen', '放开 / 放宽'], ['tighten', '收紧 / 暂停'],
    ];
    const counts = {
      all: events.length,
      major: events.filter(e => e.level === 'major').length,
      minor: events.filter(e => e.level === 'minor').length,
      loosen: events.filter(e => e.direction === 'loosen').length,
      tighten: events.filter(e => e.direction === 'tighten').length,
    };
    $('#event-chips').innerHTML = optDefs.map(([val, label]) =>
      `<button type="button" data-filter="event" data-val="${val}" aria-pressed="${state.eventFilter === val}">${label}<span class="chip-count">${counts[val]}</span></button>`).join('');

    let list = events;
    if (state.eventFilter === 'major' || state.eventFilter === 'minor') list = list.filter(e => e.level === state.eventFilter);
    else if (state.eventFilter === 'loosen' || state.eventFilter === 'tighten') list = list.filter(e => e.direction === state.eventFilter);
    const wrap = $('#event-list');
    const empty = $('#event-empty');
    if (!list.length) {
      wrap.innerHTML = '';
      empty.hidden = false;
      empty.textContent = events.length
        ? '当前筛选下没有变化记录。'
        : `尚无额度变化记录。系统已在 ${d.meta.first_date} 建立基线，之后每天 ${d.meta.schedule.replace('每日 ', '')} 自动检查；出现恢复申购、暂停申购、取消限购、新增限购或大幅调整时，会按日期记录在这里。`;
      return;
    }
    empty.hidden = true;
    wrap.innerHTML = list.map(ev => `<article class="event-item ${ev.level === 'major' ? 'major' : ''}">
      <span class="ei-date">${esc(ev.date)}</span>
      <div class="ei-main">
        <div class="ei-tags">
          <span class="tag ${eventDirectionClass(ev)}">${esc(ev.label)}</span>
          <span class="tag ${ev.level === 'major' ? 'major' : 'info'}">${LEVEL_LABEL[ev.level] || esc(ev.level)}</span>
          <span class="tag idx">${esc(ev.index)}</span>
        </div>
        <span class="ei-title">${esc(ev.family)} · ${esc(shareLabel(ev.share))}（${esc(ev.code)}）</span>
        <p class="ei-text">${esc(ev.text)}${ev.ratio != null ? `（额度 ×${ev.ratio}）` : ''}</p>
      </div>
      <a class="ei-link" href="https://fund.eastmoney.com/${esc(ev.code)}.html" target="_blank" rel="noopener">查看基金 ↗</a>
    </article>`).join('');
  }

  function renderRuleGrid() {
    const rules = [
      {
        title: '重大变化（重点看这些）',
        items: [
          '恢复申购：暂停 / 封闭 → 开放申购或限大额',
          '暂停申购：开放 / 限大额 → 暂停申购或封闭',
          '取消限购：限大额 → 开放申购（不限额度）',
          '新增限购：开放申购 → 限大额',
          '额度上调 ≥ 10 倍，或 ≥ 5 倍且新额度 ≥ 100 元/日',
          '额度下调至原来 ≤ 10%，或 ≤ 20% 且原额度 ≥ 100 元/日',
        ],
      },
      {
        title: '一般变化与线索',
        items: [
          '一般：其它金额调整（如 5 元 → 10 元）',
          '一般：额度从「未披露」变为披露具体金额',
          '线索：首次披露状态 / 状态暂缺（不计入变化统计）',
          '线索：暂停申购 ↔ 封闭期（同样不可申购）',
          '方向：放开 = 恢复 / 取消限购 / 上调；收紧 = 暂停 / 新增限购 / 下调',
        ],
      },
    ];
    $('#rule-grid').innerHTML = rules.map(r => `<div class="rule-card"><h3>${esc(r.title)}</h3><ul>${r.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div>`).join('');
  }

  /* ---------------- 公告与口径 ---------------- */
  function renderAnnouncements() {
    const d = state.data;
    const anns = d.announcements || [];
    const wrap = $('#ann-list');
    const empty = $('#ann-empty');
    if (!anns.length) {
      wrap.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    wrap.innerHTML = anns.map(a => `<div class="ann-item">
      <span class="ad">${esc(a.d)}</span>
      <span class="af">${esc(a.family)}</span>
      <a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.t)}</a>
    </div>`).join('');

    const c = d.criteria || {};
    const idxNames = d.indices.map(i => `${i.name}（${i.families} 系列 / ${i.classes} 份额）`).join('、');
    const exRows = (c.excluded_examples || []).map(x => `<div class="ex-row">
      <span class="c-code">${esc(x.code)}</span><strong>${esc(x.name)}</strong><span>${esc(x.type)}</span><span>${esc(x.reason)}</span>
    </div>`).join('');
    $('#method-panel').innerHTML = `
      <div>
        <h2>监测口径</h2>
        <p>${esc(c.summary || '只监测跟踪明确美股指数、持仓不会因基金经理更换而漂移的场外 QDII 人民币份额。')}</p>
      </div>
      <div class="rule-grid">
        <div class="rule-card">
          <h3>纳入范围（不漂移）</h3>
          <ul>${(c.include || []).map(x => `<li>${esc(x)}</li>`).join('')}
            <li>当前覆盖：${esc(idxNames)}</li>
          </ul>
        </div>
        <div class="rule-card">
          <h3>排除在外（避免漂移 / 口径不符）</h3>
          <ul>${(c.exclude || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul>
        </div>
      </div>
      ${exRows ? `<div><h3>已排除的典型主动 QDII（示例）</h3><div class="ex-table">${exRows}</div></div>` : ''}
      <div>
        <h3>额度口径</h3>
        <ul>
          <li>「单日累计购买上限」取自天天基金各份额基金页「交易状态」，指单日单个基金账户累计申购上限；暂停申购期间页面可能仍带历史限额，统一按无额度处理。</li>
          <li>部分 T / D / I / E / F 份额天天基金暂不代销（标记「非代销」），其交易状态仍被记录；默认只展示在售份额，取消勾选可查看全部。</li>
          <li>天弘标普500 为 QDII-FOF，按合同通过标普500指数基金 / ETF 跟踪，基准锁定标普500，视作不漂移；长信标普100等权重为指数增强，基准与跟踪标的固定，列入扩展观察。</li>
          <li>「暂无状态」多为新设份额尚未开放或数据源暂未披露；之后出现状态变化会按线索记录。</li>
          <li>限购额度最终以基金公司公告为准，第三方页面展示可能有时间差或错误。</li>
        </ul>
      </div>
      <div>
        <h3>更新与数据</h3>
        <ul>
          <li>自动检查：${esc(d.meta.schedule)}（GitHub Actions 定时任务，可能因平台调度延迟数小时）。</li>
          <li>检查日期按北京时间记录；非交易日通常无变化，但仍记录当日快照。</li>
          <li>兜底：个人服务器看门狗（CodeAll-Market-Watchdog）每天 10:30 后检查当日快照，缺失或部分抓取失败会叫醒本任务重跑。</li>
          <li>变化记录由「与上一版快照比对」生成，同一天多次检查会去重；历史自 ${esc(d.meta.first_date)} 起逐日积累。</li>
          <li>监测池版本 ${esc(d.meta.pool_version || '—')}，共 ${d.meta.pool_size} 个份额 / ${d.meta.family_count} 个系列；新增份额可用 <code>build_pool.py --check</code> 发现。</li>
          <li>本页仅作公开信息跟踪，不构成投资建议。</li>
        </ul>
      </div>`;
  }

  function renderFooter() {
    const d = state.data;
    $('#footer-meta').textContent = `监测池 ${d.meta.pool_size} 份额 / ${d.meta.family_count} 系列 · 数据检查 ${d.meta.date} ${fmtDateTime(d.meta.generated_at).slice(11)} · 自动检查 ${d.meta.schedule}`;
  }

  function renderBadge() {
    const badge = $('#events-badge');
    const s = state.data.summary;
    const count = s.events_7d || 0;
    if (count > 0) {
      badge.hidden = false;
      badge.textContent = count;
    } else {
      badge.hidden = true;
    }
  }

  function renderAll() {
    if (!state.data) return;
    renderDataBar();
    renderOverview();
    renderChips();
    renderFamilies();
    renderRuleGrid();
    renderEventsTab();
    renderAnnouncements();
    renderFooter();
    renderBadge();
  }

  /* ---------------- 交互 ---------------- */
  function activateTab(tab) {
    state.tab = tab;
    document.querySelectorAll('[role="tab"]').forEach(btn => {
      const active = btn.id === `tab-${tab}`;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
    });
    ['board', 'events', 'ann'].forEach(name => {
      $(`#panel-${name}`).hidden = name !== tab;
    });
    if (location.hash !== `#${tab}` && tab !== 'board') history.replaceState(null, '', `#${tab}`);
    if (location.hash === '#board') history.replaceState(null, '', location.pathname + location.search);
  }

  function bindEvents() {
    $('#theme-toggle').addEventListener('click', () => {
      if (window.ToolSiteTheme) window.ToolSiteTheme.toggle();
      else document.documentElement.dataset.siteTheme = document.documentElement.dataset.siteTheme === 'dark' ? 'light' : 'dark';
    });
    $('#reload-btn').addEventListener('click', load);

    const tabs = [...document.querySelectorAll('[role="tab"]')];
    tabs.forEach(btn => {
      btn.addEventListener('click', () => activateTab(btn.id.replace('tab-', '')));
      btn.addEventListener('keydown', ev => {
        const key = ev.key;
        const idx = tabs.indexOf(btn);
        let next = -1;
        if (key === 'ArrowRight') next = (idx + 1) % tabs.length;
        else if (key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
        else if (key === 'Home') next = 0;
        else if (key === 'End') next = tabs.length - 1;
        if (next < 0) return;
        ev.preventDefault();
        tabs[next].focus();
        activateTab(tabs[next].id.replace('tab-', ''));
      });
    });

    $('#search').addEventListener('input', ev => {
      state.q = ev.target.value;
      renderChips();
      renderFamilies();
    });
    $('#only-onsale').addEventListener('change', ev => {
      state.onlyOnSale = ev.target.checked;
      renderChips();
      renderFamilies();
    });
    document.addEventListener('click', ev => {
      const btn = ev.target.closest('button[data-filter]');
      if (!btn) return;
      const type = btn.dataset.filter;
      const val = btn.dataset.val;
      if (type === 'state') state.stateFilter = val;
      else if (type === 'group') state.groupFilter = val;
      else if (type === 'event') state.eventFilter = val;
      if (type === 'event') renderEventsTab();
      else { renderChips(); renderFamilies(); }
    });
    $('#family-list').addEventListener('toggle', ev => {
      const el = ev.target;
      if (!el.matches || !el.matches('details.family')) return;
      const id = el.dataset.id;
      if (el.open) state.opened.add(id);
      else state.opened.delete(id);
    }, true);
  }

  async function load() {
    loadError = '';
    renderDataBar();
    try {
      const res = await fetch(`${DATA_BASE}latest.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.summary || !Array.isArray(data.families)) throw new Error('latest.json 结构异常');
      state.data = data;
      try {
        const hres = await fetch(`${DATA_BASE}history.json?t=${Date.now()}`, { cache: 'no-store' });
        state.history = hres.ok ? await hres.json() : null;
      } catch (err) {
        state.history = null;
      }
      renderAll();
    } catch (err) {
      loadError = err && err.message ? err.message : String(err);
      renderDataBar();
    }
  }

  function init() {
    bindEvents();
    const hash = location.hash.replace('#', '');
    if (['board', 'events', 'ann'].includes(hash)) activateTab(hash);
    load();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
