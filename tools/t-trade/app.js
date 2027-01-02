(async function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  const API = '/tools/t-trade/data/';
  const SYMBOL = 'sz300502';
  const STRAT = { bbz: 1.8, dev: 0.01, target: 0.01, stop: 0.01, sigStart: 5, sigEnd: 40, timeExit: 46 };
  const DEEP = new Set(['深跌·弱势', '深跌·修复']);
  const TZ = 'Asia/Shanghai';

  const S = {
    latest: null, backtest: null, history: null,
    liveDays: null, quote: null,
    selectedDate: null,
    alertsOn: false,
    audioCtx: null,
    lastBannerId: null,
    pollTimer: null,
    polling: false,
    lastPoll: 0,
  };

  // ------------------------------------------------------------------ utils
  const fmt = (v, d = 2) => (v === null || v === undefined || Number.isNaN(Number(v))) ? '—' : Number(v).toFixed(d);
  const fmtSigned = (v, d = 2, unit = '') => {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
    const n = Number(v);
    return (n > 0 ? '+' : '') + n.toFixed(d) + unit;
  };
  const fmtMoney = v => (v === null || v === undefined) ? '—' : Math.round(Number(v)).toLocaleString('zh-CN');
  const clsNum = v => Number(v) > 0 ? 'up' : (Number(v) < 0 ? 'down' : '');
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  function bjNow() {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hour12: false,
    }).formatToParts(new Date());
    const m = {};
    parts.forEach(p => { m[p.type] = p.value; });
    const wdMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
    return {
      date: `${m.year}-${m.month}-${m.day}`, hm: `${m.hour}:${m.minute}`, hm4: `${m.hour}${m.minute}`,
      hmss: `${m.hour}:${m.minute}:${m.second}`, weekday: wdMap[m.weekday] || 0,
    };
  }
  function isSessionTime(bj) {
    const t = Number(bj.hm4);
    return bj.weekday >= 1 && bj.weekday <= 5 && t >= 925 && t <= 1505;
  }
  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function debounce(fn, ms) {
    let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }
  function todayStr() { return bjNow().date; }

  // ------------------------------------------------------------------ data load
  async function getJson(name) {
    const r = await fetch(API + name + '?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error(name + ' HTTP ' + r.status);
    return r.json();
  }
  async function boot() {
    try {
      const [latest, backtest, history] = await Promise.all([
        getJson('latest.json'), getJson('backtest.json'), getJson('history.json').catch(() => ({ liveEvents: [] })),
      ]);
      S.latest = latest; S.backtest = backtest; S.history = history || { liveEvents: [] };
      S.selectedDate = latest.intraday?.date || latest.meta?.asOf;
      restorePrefs();
      renderAll();
      bindEvents();
      renderLedger();
      startPolling();
    } catch (err) {
      console.error(err);
      $('stale').hidden = false;
      $('stale').textContent = '数据载入失败：' + err.message + '。请稍后刷新重试。';
      $('verdictBadge').textContent = '载入失败';
      $('verdictTitle').textContent = '暂时无法读取做T数据';
    }
  }

  function restorePrefs() {
    try {
      S.alertsOn = localStorage.getItem('tt_alerts') === '1';
      const seen = JSON.parse(localStorage.getItem('tt_alerted') || '[]');
      S.seenAlerted = Array.isArray(seen) ? seen : [];
    } catch { S.alertsOn = false; S.seenAlerted = []; }
    paintAlertBtn();
  }
  function saveAlerted(id) {
    if (!S.seenAlerted.includes(id)) {
      S.seenAlerted.push(id);
      try { localStorage.setItem('tt_alerted', JSON.stringify(S.seenAlerted.slice(-80))); } catch { /* ignore */ }
    }
  }
  function paintAlertBtn() {
    const btn = $('alertBtn');
    if (!btn) return;
    btn.classList.toggle('on', S.alertsOn);
    btn.textContent = S.alertsOn ? '页面提醒已开启（点此关闭）' : '开启页面提醒（声音 + 桌面通知）';
    $('alertState').textContent = S.alertsOn ? '盘中信号触发时会响铃/桌面通知；页面需保持打开' : '未开启：只在页面上显示信号，不会响铃';
  }

  // ------------------------------------------------------------------ quote
  function parseQuote(text) {
    const raw = String(text || '').replace(/;.*$/, '');
    const payload = raw.includes('"') ? (raw.split('"')[1] || '') : raw;
    const f = payload.split('~');
    if (f.length < 38) return null;
    const ts = f[30] || '';
    return {
      name: f[1], code: f[2], price: Number(f[3]), prevClose: Number(f[4]), open: Number(f[5]),
      high: Number(f[33]), low: Number(f[34]), pct: Number(f[32]), volume: Number(f[6]),
      time: ts.length >= 14 ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)} ${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}` : ts,
      date: ts.length >= 8 ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}` : '',
      hm4: ts.slice(8, 12),
    };
  }
  async function fetchQuote() {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.charset = 'gbk';
      s.src = `https://qt.gtimg.cn/q=${SYMBOL}&_=${Date.now()}`;
      const t = setTimeout(() => { s.remove(); reject(new Error('quote timeout')); }, 8000);
      s.onload = () => {
        clearTimeout(t);
        try { resolve(parseQuote(window['v_' + SYMBOL] || '')); } catch (e) { reject(e); }
        finally { s.remove(); }
      };
      s.onerror = () => { clearTimeout(t); s.remove(); reject(new Error('quote load error')); };
      document.head.appendChild(s);
    });
  }
  function fetchFiveDay() {
    return new Promise((resolve, reject) => {
      const varName = '__tt_day_' + Date.now();
      const s = document.createElement('script');
      s.src = `https://web.ifzq.gtimg.cn/appstock/app/day/query?code=${SYMBOL}&_var=${varName}&_=${Date.now()}`;
      const t = setTimeout(() => { s.remove(); reject(new Error('minute timeout')); }, 9000);
      s.onload = () => {
        clearTimeout(t);
        const js = window[varName];
        delete window[varName];
        s.remove();
        try { resolve(js.data[SYMBOL].data || []); } catch (e) { reject(e); }
      };
      s.onerror = () => { clearTimeout(t); s.remove(); reject(new Error('minute load error')); };
      document.head.appendChild(s);
    });
  }

  // ------------------------------------------------------------------ 5m aggregation / signal (mirror update.py)
  function sampleStd(arr) {
    const n = arr.length; if (n < 2) return null;
    const m = arr.reduce((a, b) => a + b, 0) / n;
    return Math.sqrt(arr.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1));
  }
  function build5m(rawPoints) {
    const out = [];
    let cur = null;
    for (const line of rawPoints) {
      const p = String(line).trim().split(/\s+/);
      if (p.length < 4) continue;
      const t = p[0]; if (!/^\d{4}$/.test(t)) continue;
      const mins = Number(t.slice(0, 2)) * 60 + Number(t.slice(2));
      if (mins > 900 || (mins > 690 && mins < 780)) continue;
      let idx, end;
      if (mins <= 690) { idx = Math.min(24, Math.max(1, Math.ceil((mins - 570) / 5))); end = 570 + 5 * idx; }
      else { idx = Math.min(24, Math.max(1, Math.ceil((mins - 780) / 5))); end = 780 + 5 * idx; }
      const price = Number(p[1]), cv = Number(p[2]), ca = Number(p[3]);
      if (!Number.isFinite(price) || price <= 0) continue;
      if (!cur || cur.end !== end) {
        cur = { end, hm: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`,
          o: price, h: price, l: price, c: price, lastVol: cv, lastAmt: ca };
        out.push(cur);
      }
      cur.h = Math.max(cur.h, price); cur.l = Math.min(cur.l, price); cur.c = price;
      cur.lastVol = cv; cur.lastAmt = ca;
    }
    const lv = out.map(b => b.lastVol), la = out.map(b => b.lastAmt);
    out.forEach((b, i) => {
      const pv = i > 0 ? lv[i - 1] : 0, pa = i > 0 ? la[i - 1] : 0;
      b.v = lv[i] - pv; b.amt = la[i] - pa; b.cumVol = lv[i]; b.cumAmt = la[i];
      b.vwap = lv[i] > 0 ? la[i] / (lv[i] * 100) : b.c;
      b.dev = b.vwap > 0 ? b.c / b.vwap - 1 : 0;
      delete b.lastVol; delete b.lastAmt;
      b.bar = i;
    });
    const closes = out.map(b => b.c);
    out.forEach((b, i) => {
      if (i >= 19) {
        const w = closes.slice(i - 19, i + 1);
        const m = w.reduce((a, x) => a + x, 0) / 20, sd = sampleStd(w);
        b.ma20 = m; b.sd20 = sd;
        b.bbz = sd > 0 ? (b.c - m) / sd : null;
        b.bbUp = sd ? m + 2 * sd : null; b.bbLow = sd ? m - 2 * sd : null;
      } else { b.ma20 = null; b.sd20 = null; b.bbz = null; b.bbUp = null; b.bbLow = null; }
    });
    return out;
  }
  function fee(price, shares, side) {
    const notional = price * shares;
    return Math.max(5, 0.00025 * notional) + 0.00001 * notional + (side === 'sell' ? 0.0005 * notional : 0);
  }
  function evalSignals(bars, regime, completeHm) {
    const deep = DEEP.has(regime);
    const signals = [];
    for (const b of bars) {
      if (completeHm && b.hm > completeHm) continue;
      if (!deep || b.bar < STRAT.sigStart || b.bar > STRAT.sigEnd) continue;
      if (b.bbz === null) continue;
      if (b.bbz > STRAT.bbz && b.dev > STRAT.dev) {
        signals.push({ bar: b.bar, hm: b.hm, price: round2(b.c), bbz: round2(b.bbz), dev: round2(b.dev * 100) });
      }
    }
    const live = { status: 'none', deep, signals };
    if (!signals.length) return { signals, live };
    const sig = signals[0], eb = sig.bar + 1;
    if (eb >= bars.length) { live.status = 'triggered'; live.sig = sig; live.entryHm = null; return { signals, live }; }
    const entryBar = bars[eb];
    const entryComplete = !completeHm || entryBar.hm <= completeHm;
    if (!entryComplete) {
      live.status = 'triggered'; live.sig = sig; live.entryHm = entryBar.hm;
      live.refTarget = round2(sig.price * (1 + STRAT.target)); live.refStop = round2(sig.price * (1 - STRAT.stop));
      return { signals, live };
    }
    const entryPx = entryBar.o;
    const target = entryPx * (1 + STRAT.target), stop = entryPx * (1 - STRAT.stop);
    let status = 'active', exitHm = null, exitPx = null, reason = null;
    for (let j = eb; j < bars.length; j++) {
      const b = bars[j];
      if (completeHm && b.hm > completeHm) break;
      if (b.l <= stop) { status = 'stop'; exitPx = stop; exitHm = b.hm; reason = 'stop'; break; }
      if (b.h >= target) { status = 'target'; exitPx = target; exitHm = b.hm; reason = 'target'; break; }
      if (j >= STRAT.timeExit) { status = 'time'; exitPx = b.c; exitHm = b.hm; reason = 'time'; break; }
    }
    if (status === 'active' && completeHm && completeHm >= '14:55' && bars.length > STRAT.timeExit) {
      const b = bars[STRAT.timeExit];
      status = 'time'; exitPx = b.c; exitHm = b.hm; reason = 'time';
    }
    live.status = status; live.sig = sig; live.entryHm = entryBar.hm; live.entryPx = round2(entryPx);
    live.target = round2(target); live.stop = round2(stop); live.exitHm = exitHm;
    live.exitPx = exitPx ? round2(exitPx) : null;
    if (exitPx) {
      const fees = fee(entryPx, 1000, 'buy') + fee(exitPx, 1000, 'sell');
      const pnl = (exitPx - entryPx) * 1000 - fees;
      live.retNet = round2(pnl / (entryPx * 1000) * 100); live.pnl = Math.round(pnl); live.reason = reason;
    }
    return { signals, live };
  }
  function round2(v) { return Math.round(v * 100) / 100; }

  function buildLiveDays(minuteDays) {
    if (!Array.isArray(minuteDays) || !minuteDays.length) return null;
    const arr = minuteDays.map(d => ({
      rawDate: String(d.date), date: `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`,
      prec: Number(d.prec || 0), raw: d.data || [],
    })).sort((a, b) => a.date.localeCompare(b.date));
    const out = [];
    for (const d of arr) {
      const bars = build5m(d.raw);
      if (!bars.length) continue;
      let lastHm = '15:00';
      const lastLine = d.raw[d.raw.length - 1];
      if (lastLine) {
        const t = String(lastLine).trim().split(/\s+/)[0];
        if (/^\d{4}$/.test(t)) lastHm = `${t.slice(0, 2)}:${t.slice(2, 4)}`;
      }
      const session = S.latest?.recentSessions?.[d.date];
      let regime = session?.regime || null;
      if (!regime) {
        if (S.latest && d.date > S.latest.meta.asOf) regime = S.latest.state.regime;
        else if (S.latest && d.date === S.latest.meta.asOf) regime = S.latest.state.regime; // 盘后查看当日：状态字段已更新为当日收盘后口径，仅作展示
      }
      if (!regime) regime = '未知';
      const res = evalSignals(bars, regime, lastHm);
      bars.forEach(b => { b.complete = b.hm <= lastHm; });
      out.push({ date: d.date, prec: d.prec, regime, bars, signals: res.signals, live: res.live, lastHm, source: 'live' });
    }
    return out;
  }

  // ------------------------------------------------------------------ data views
  function serverDays() { return S.latest?.intraday?.days || []; }
  function allDays() {
    if (S.liveDays && S.liveDays.length) return S.liveDays;
    return serverDays().map(d => ({ ...d, source: 'server' }));
  }
  function getDay(date) {
    const days = allDays();
    return days.find(d => d.date === date) || days[days.length - 1] || null;
  }
  function currentLiveSignal() {
    const days = allDays();
    const newest = days[days.length - 1];
    if (S.liveDays && newest) return { live: newest.live, day: newest, fresh: true };
    return { live: S.latest?.intraday?.liveSignal || { status: 'none' }, day: newest, fresh: false };
  }

  // ------------------------------------------------------------------ render
  function renderAll() {
    renderQuote();
    renderVerdict();
    renderRegime();
    renderBottom();
    renderLevels();
    renderDayTabs();
    renderIntraday();
    renderRecentSignals();
    renderBacktest();
    drawAll();
  }

  function renderQuote() {
    const q = S.quote || S.latest?.intraday?.quote || {};
    const st = S.latest?.state || {};
    const price = q.price ?? st.close;
    const pct = q.pct ?? st.pct;
    const qdate = q.date || (q.time ? String(q.time).slice(0, 10) : '');
    const qhm = q.hm4 || q.hm || (q.time && String(q.time).length >= 16 ? String(q.time).slice(11, 16).replace(':', '') : '');
    $('qPrice').textContent = fmt(price);
    const chg = $('qPct');
    chg.textContent = `${fmtSigned(pct, 2, '%')}`;
    chg.className = 'chg ' + clsNum(pct);
    let timeTxt = q.time ? String(q.time) : '—';
    if (timeTxt.length > 16) timeTxt = timeTxt.slice(5, 16);
    const bj = bjNow();
    if (!isSessionTime(bj) && qdate && qdate === S.latest?.meta?.asOf) timeTxt = qdate.slice(5) + ' 收盘';
    $('qTime').textContent = timeTxt;
    const pill = $('sessionPill');
    if (isSessionTime(bj) && qdate === bj.date) { pill.textContent = '盘中交易'; pill.className = 'session-pill live'; }
    else if (qdate && qhm && qhm >= '1500' && qdate === bj.date) { pill.textContent = '已收盘'; pill.className = 'session-pill'; }
    else if (qdate && qdate === S.latest?.meta?.asOf && !isSessionTime(bj)) { pill.textContent = '已收盘'; pill.className = 'session-pill'; }
    else { pill.textContent = isSessionTime(bj) ? '等待开盘' : '休市'; pill.className = 'session-pill'; }
    $('dataDate').textContent = S.latest?.meta?.asOf || '—';
    $('verdictDate').textContent = S.latest?.meta?.asOf || '—';
    const livePriceEl = $('livePrice');
    if (livePriceEl) {
      livePriceEl.textContent = fmt(price);
      $('liveChg').textContent = fmtSigned(pct, 2, '%');
      $('liveChg').className = 'chg ' + clsNum(pct);
      $('liveTime').textContent = timeTxt + (isSessionTime(bj) && q.date === bj.date ? ' · 实时' : '');
    }
  }

  function signalTitle(live) {
    switch (live?.status) {
      case 'triggered': return ['信号触发', '右侧正T信号已出现', `signal-status active`];
      case 'active': return ['T进行中', '已入场，等待止盈 / 止损 / 14:55 平T', 'signal-status active'];
      case 'target': return ['已止盈', '本笔达标 +1%，当日不再开仓', 'signal-status closed'];
      case 'stop': return ['已止损', '本笔触发 −1% 止损，当日不再开仓', 'signal-status closed'];
      case 'time': return ['已平T', '14:55 时间止损平T，当日不再开仓', 'signal-status closed'];
      default: return [null, null, 'signal-status'];
    }
  }

  function renderVerdict() {
    const st = S.latest?.state || {};
    const card = $('verdictCard');
    const badge = $('verdictBadge'), title = $('verdictTitle'), desc = $('verdictDesc'), plan = $('planBox');
    card.classList.remove('wait', 'active', 'closed');
    const cur = currentLiveSignal();
    const live = cur.live || { status: 'none' };
    let statusClass = 'none';
    if (!st.strategyEnabled) {
      card.classList.add('wait');
      badge.textContent = '关闭';
      title.textContent = '当前日线状态不做T';
      desc.innerHTML = `当前环境「<b>${st.regime || '—'}</b>」不在深跌区（距 250 日高 <b>${fmt(st.dd250, 1)}%</b>，要求 ≤ −45%）。动量正T 只在深跌区有正期望，其他状态回测为负，等待环境回到深跌区。`;
      plan.innerHTML = planItem('当前状态', st.regime || '—') + planItem('策略开关', '关闭') +
        planItem('什么时候恢复', '距250日高回撤≥45%且日线处于深跌区') +
        planItem('提醒范围', '只评估右侧动量正T，不做左侧低吸/反T', true);
    } else if (live.sig) {
      const sig = live.sig;
      const isClosed = ['target', 'stop', 'time'].includes(live.status);
      card.classList.add(isClosed ? 'closed' : 'active');
      const [bd, tt] = signalTitle(live);
      badge.textContent = bd; title.textContent = tt;
      const entry = live.entryPx ? `${fmt(live.entryPx)} 元（${live.entryHm} 开盘）` : `${fmt(sig.price)} 元附近（下一根 ${live.entryHm || '5分钟'} 开盘）`;
      const tgt = live.target || live.refTarget || round2(sig.price * 1.01);
      const stp = live.stop || live.refStop || round2(sig.price * 0.99);
      desc.innerHTML = `<b>${sig.hm}</b> 5 分钟收盘 <b>${fmt(sig.price)}</b> 元，BBz <b>${sig.bbz}</b>，高于 VWAP <b>+${sig.dev}%</b>，触发右侧动量正T。` +
        (isClosed ? ` 已按规则离场：<b>${live.exitHm} ${reasonCn(live.reason)}</b>，离场价 ${fmt(live.exitPx)}，费后约 <b>${fmtSigned(live.retNet, 2, '%')}</b>（每1000股 ${fmtMoney(live.pnl)} 元）。` : '');
      plan.innerHTML = planItem('信号时间', `${sig.hm} 收盘`) + planItem('参考入场', entry) +
        planItem('目标 / 止损', `${fmt(tgt)} / ${fmt(stp)}`) + planItem('最晚平T', '14:55（时间止损）') +
        planItem('仓位', '≤底仓 10%–20% 或 1000 股，取小者') +
        planItem('离场', isClosed ? `${live.exitHm} ${reasonCn(live.reason)} · ${fmtSigned(live.retNet, 2, '%')}` : '触及目标/止损或 14:55 平T', true);
    } else {
      card.classList.add('wait');
      const bj = bjNow();
      const closed = !(isSessionTime(bj) && cur.fresh);
      badge.textContent = closed ? '观望 · 盘后' : '观望';
      title.textContent = '当前无右侧确认信号';
      desc.innerHTML = `日线「<b>${st.regime}</b>」只允许<b>右侧动量正T</b>：等 5 分钟收盘 <b>BBz&gt;1.8</b> 且高于当日 VWAP <b>1% 以上</b>才触发。` +
        `左侧挂单低吸、破位反T 在 2024–2026 回测里费后分别为 −0.04%/笔、−0.15%/笔，本页不推送。` +
        (closed ? ' 当前为盘后，下一交易日 09:30 起页面自动重算（需保持打开）。' : '');
      plan.innerHTML = planItem('触发条件', 'BBz(20,2) &gt; 1.8 且 收盘/VWAP − 1 &gt; 1%') +
        planItem('信号时段', '10:00 – 14:25 的 5 分钟收盘') +
        planItem('入场', '信号后下一根 5 分钟开盘买入') +
        planItem('目标 / 止损', '+1.0% / −1.0%') + planItem('最晚平T', '14:55') +
        planItem('仓位', '单次 ≤ 底仓 10%–20%（或 1000 股）', true);
    }
    // 若盘中有新信号，给页面一个视觉脉冲
    if (live.sig && cur.fresh) {
      const id = `${cur.day?.date}-${live.sig.hm}`;
      if (S.lastBannerId !== id) S.lastBannerId = id;
    }
  }
  function reasonCn(r) { return r === 'target' ? '止盈 +1%' : r === 'stop' ? '止损 −1%' : r === 'time' ? '14:55 平T' : '离场'; }
  function planItem(label, val, wide) { return `<div class="plan-item${wide ? ' wide' : ''}"><small>${label}</small><b>${val}</b></div>`; }

  function renderRegime() {
    const st = S.latest?.state || {};
    const pill = $('regimePill');
    pill.textContent = st.regime || '—';
    pill.className = 'pill regime-pill' + (st.deep ? '' : ' calm');
    const nums = [
      ['收盘 / 当日', `${fmt(st.close)} <span class="${clsNum(st.pct)}">${fmtSigned(st.pct, 2, '%')}</span>`],
      ['距250日高', `<span class="${Number(st.dd250) < -45 ? 'down' : ''}">${fmt(st.dd250, 1)}%</span>`],
      ['250日高点', `${fmt(st.high250)} <small style="font-family:var(--sans);color:var(--muted)">${st.high250Date || ''}</small>`],
      ['MA20', `${fmt(st.ma20)} <small style="font-family:var(--sans);color:var(--muted)">${st.ma20 ? fmtSigned((st.close / st.ma20 - 1) * 100, 1, '%') : '—'}</small>`],
      ['ATR14 / 占比', `${fmt(st.atr14)} / ${fmt(st.atrPct, 2)}%`],
      ['20日年化波动', `${fmt(st.vol20, 1)}%`],
      ['RSI14', `${fmt(st.rsi14, 1)}`],
      ['5日/20日量比', `${fmt(st.volRatio, 2)}`],
    ];
    $('stateNums').innerHTML = nums.map(([k, v]) => `<div class="snum"><small>${k}</small><b>${v}</b></div>`).join('');
    $('gateText').textContent = st.strategyEnabled ? '仅允许：右侧动量正T（每日≤1笔）' : '关闭（非深跌区）';
    $('gateText').style.color = st.strategyEnabled ? 'var(--violet)' : 'var(--muted)';
    $('gateSub').textContent = st.strategyEnabled
      ? `深跌区成立：距 250 日高 ${fmt(st.dd250, 1)}%（≤ −45%）。低吸/追空/非深跌信号全部关闭。`
      : `需要距 250 日高回撤 ≤ −45%；当前 ${fmt(st.dd250, 1)}%。`;
    $('blockedRow').innerHTML = `<span class="blocked-chip">${st.strategyEnabled ? '✓ 已启用：右侧动量正T' : '— 右侧动量正T（待环境）'}</span>` +
      ['左侧挂单低吸', '破位反T', '非深跌区信号', '几日波段'].map(x => `<span class="blocked-chip off">${x}</span>`).join('');
  }

  function renderBottom() {
    const b = S.latest?.state?.bottom || {};
    $('bottomScore').textContent = b.score ?? '—';
    $('bottomLabel').textContent = `${b.label || '—'} · 满分 100，越高表示止跌/筑底特征越多`;
    const rows = (b.components || []).map(c => {
      const pct = c.max ? Math.round(c.score / c.max * 100) : 0;
      return `<div class="score-row"><span class="lbl">${c.name}</span><span class="bar"><i style="width:${pct}%"></i></span>` +
        `<span class="val">${fmt(c.score, 0)}/${c.max}</span><span class="score-detail">${c.detail || ''}</span></div>`;
    }).join('');
    $('bottomBars').innerHTML = rows;
  }

  function renderLevels() {
    const lv = S.latest?.state?.levels || {};
    const items = [
      ['枢轴 P', lv.pivot, ''], ['阻力 R1', lv.r1, 'res'], ['阻力 R2', lv.r2, 'res'], ['ATR 上沿', lv.atrUp, 'res'],
      ['昨日高', lv.dayHigh, 'res'], ['支撑 S1', lv.s1, 'sup'], ['支撑 S2', lv.s2, 'sup'], ['ATR 下沿', lv.atrDown, 'sup'],
      ['昨日低', lv.dayLow, 'sup'],
    ];
    $('levelsGrid').innerHTML = items.map(([k, v, c]) => `<div class="level ${c}"><small>${k}</small><b>${fmt(v)}</b></div>`).join('');
  }

  // ------------------------------------------------------------------ intraday panel
  function renderDayTabs() {
    const days = allDays();
    const box = $('dayTabs');
    box.innerHTML = '';
    days.forEach(d => {
      const btn = el('button', d.date === S.selectedDate ? 'on' : '');
      const md = d.date.slice(5);
      btn.innerHTML = md + (d.signals?.length ? '<span class="dot"></span>' : '');
      btn.title = `${d.date} · ${d.regime}`;
      btn.addEventListener('click', () => {
        S.selectedDate = d.date;
        renderDayTabs(); renderIntraday(); drawAll();
      });
      box.appendChild(btn);
    });
  }

  function renderIntraday() {
    const day = getDay(S.selectedDate);
    if (!day) return;
    const bars = day.bars || [];
    const last = bars[bars.length - 1];
    const res = (day.source === 'live' || S.liveDays) ? { live: day.live, signals: day.signals } : { live: day.live, signals: day.signals };
    const live = res.live || { status: 'none' };
    const lastComplete = [...bars].reverse().find(b => b.complete !== false) || last;
    const close = lastComplete?.c ?? S.latest?.state?.close;
    $('livePrice').textContent = fmt(S.quote?.price ?? close);
    const pct = S.quote?.pct ?? S.latest?.state?.pct;
    $('liveChg').textContent = fmtSigned(pct, 2, '%');
    $('liveChg').className = 'chg ' + clsNum(pct);
    $('liveTime').textContent = `${day.date} · 5分钟 ${bars.length} 根` + (day.source === 'live' ? ' · 实时重算' : ' · 服务端');
    $('intradaySub').textContent = `5 分钟线 · ${day.regime} · ${day.source === 'live' ? '浏览器端实时计算（每20秒）' : '服务端快照'}`;

    const b = lastComplete;
    if (b) {
      const bbzCls = b.bbz !== null && b.bbz > STRAT.bbz ? 'hot' : (b.bbz !== null && b.bbz < -1.5 ? 'cold' : '');
      const devCls = b.dev > STRAT.dev ? 'hot' : (b.dev < -0.015 ? 'cold' : '');
      $('liveMetrics').innerHTML = [
        ['5m 收盘', fmt(b.c), ''], ['当日 VWAP', fmt(b.vwap), ''],
        ['高于 VWAP', fmtSigned(b.dev * 100, 2, '%'), devCls],
        ['BBz (20,2)', b.bbz === null ? '—（<20根）' : fmt(b.bbz, 2), bbzCls],
        ['布林上 / 下轨', b.bbUp ? `${fmt(b.bbUp)} / ${fmt(b.bbLow)}` : '—', ''],
        ['信号窗口', b.bar >= STRAT.sigStart && b.bar <= STRAT.sigEnd ? '可触发' : (b.bar < STRAT.sigStart ? `${STRAT.sigStart - b.bar} 根后` : '已过 14:25'), ''],
      ].map(([k, v, c]) => `<div class="metric ${c}"><small>${k}</small><b>${v}</b></div>`).join('');
    }
    const statusEl = $('signalStatus');
    statusEl.className = 'signal-status';
    if (!DEEP.has(day.regime)) {
      statusEl.innerHTML = `<b>策略关闭</b> · 当日状态「${day.regime}」不在深跌区，不产生做T信号。`;
    } else if (live.sig) {
      const sig = live.sig;
      const isClosed = ['target', 'stop', 'time'].includes(live.status);
      statusEl.classList.add(isClosed ? 'closed' : 'active');
      if (live.status === 'triggered') {
        const tgt = live.target || live.refTarget || round2(sig.price * 1.01);
        const stp = live.stop || live.refStop || round2(sig.price * 0.99);
        statusEl.innerHTML = `<b>${sig.hm} 触发右侧正T信号</b>：信号价 ${fmt(sig.price)}（BBz ${sig.bbz}，偏离 VWAP +${sig.dev}%）。` +
          `下一根 <b>${live.entryHm || ''}</b> 5分钟开盘附近买入同数量底仓股；目标 <b>${fmt(tgt)}</b> / 止损 <b>${fmt(stp)}</b>；14:55 未达标平T。`;
      } else if (live.status === 'active') {
        statusEl.innerHTML = `<b>T 进行中</b>：${live.entryHm} 开盘价 <b>${fmt(live.entryPx)}</b> 入场（${sig.hm} 信号）。` +
          `目标 <b>${fmt(live.target)}</b>（+1%）｜止损 <b>${fmt(live.stop)}</b>（−1%）｜14:55 强制平T。`;
      } else {
        statusEl.innerHTML = `<b>${live.exitHm} ${reasonCn(live.reason)}</b>：${live.entryHm} 以 ${fmt(live.entryPx)} 入场，${fmt(live.exitPx)} 离场，` +
          `费后约 <b>${fmtSigned(live.retNet, 2, '%')}</b>（每1000股 ${fmtMoney(live.pnl)} 元）。当日最多 1 笔，不再开仓。`;
      }
    } else {
      const hint = day.date === todayStr()
        ? '当前无信号：继续等 5 分钟收盘确认（需 BBz&gt;1.8 且 高于 VWAP 1%）。'
        : '当日无严格口径信号（BBz&gt;1.8 且 偏离VWAP&gt;1% 同时满足才计入）。';
      statusEl.innerHTML = `<b>${day.date === todayStr() ? '监控中 · 无信号' : '当日无信号'}</b> · ${hint}`;
    }
    $('ruleSteps').innerHTML = `<b>1</b> 深跌区 <span class="sep">→</span> <b>2</b> 5m BBz&gt;1.8 <span class="sep">→</span> <b>3</b> 高于VWAP&gt;1% <span class="sep">→</span> <b>4</b> 下一根开盘买 <span class="sep">→</span> <b>5</b> +1%/−1%/14:55平T <span class="sep">→</span> <b>6</b> 每日≤1笔`;
  }

  function renderRecentSignals() {
    const box = $('recentSignals');
    const chips = [];
    const liveEvents = (S.history?.liveEvents || []).slice().reverse();
    liveEvents.slice(0, 3).forEach(e => {
      const res = ['target', 'stop', 'time'].includes(e.status) ? reasonCn(e.reason) + ' ' + fmtSigned(e.retNet, 2, '%') : '进行中';
      chips.push(`<span class="sig-chip"><em>实时</em> ${e.date.slice(5)} ${e.sigHm} · ${e.sigPrice} <span>→ ${res}</span></span>`);
    });
    (S.backtest?.trades || []).slice(0, 8).forEach(t => {
      const res = t.reason === 'target' ? '止盈' : t.reason === 'stop' ? '止损' : '平T';
      chips.push(`<span class="sig-chip">${t.date.slice(5)} ${t.sigHm} · ${fmt(t.entryPx)} <span>→ ${res} ${fmtSigned(t.ret, 2, '%')}</span></span>`);
    });
    box.innerHTML = `<h3>最近信号（回测 + 上线后实时）</h3><div class="sig-chips">${chips.join('')}</div>`;
  }

  // ------------------------------------------------------------------ charts
  function setupCanvas(canvas, fallbackH) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, rect.width || canvas.clientWidth || 600);
    const h = canvas.clientHeight || fallbackH;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }
  function drawAll() {
    try { drawIntradayChart(); } catch (e) { console.warn(e); }
    try { drawDailyChart(); } catch (e) { console.warn(e); }
    try { drawEquityChart(); } catch (e) { console.warn(e); }
  }
  function palette() {
    return {
      text: css('--text'), muted: css('--muted'), line: css('--line'), grid: css('--grid'), gridStrong: css('--grid-strong'),
      violet: css('--violet'), amber: css('--amber-2') || css('--amber'), teal: css('--teal'),
      pos: css('--positive'), neg: css('--negative'), surface: css('--surface'), inset: css('--inset'), accent: css('--accent'),
    };
  }
  function hline(ctx, x1, x2, y, color, dash = [], width = 1) {
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke(); ctx.restore();
  }
  function vline(ctx, x, y1, y2, color, dash = [], width = 1) {
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y2); ctx.stroke(); ctx.restore();
  }

  function drawIntradayChart() {
    const canvas = $('intradayChart'); if (!canvas) return;
    const day = getDay(S.selectedDate); if (!day) return;
    const bars = day.bars || []; if (!bars.length) return;
    const c = palette();
    const { ctx, w, h } = setupCanvas(canvas, 300);
    const padL = 8, padR = 62, padT = 12, padB = 18;
    const volH = Math.max(34, h * 0.17);
    const priceBottom = h - padB - volH - 8;
    const priceTop = padT;
    const plotW = w - padL - padR;
    const live = day.live || {};
    const plan = (live.sig && ['triggered', 'active'].includes(live.status))
      ? { entry: live.entryPx || live.sig.price, target: live.target || live.refTarget || live.sig.price * 1.01, stop: live.stop || live.refStop || live.sig.price * 0.99 }
      : null;
    let lo = Infinity, hi = -Infinity;
    for (const b of bars) {
      lo = Math.min(lo, b.l); hi = Math.max(hi, b.h, b.vwap || b.h);
      if (b.bbUp) { hi = Math.max(hi, b.bbUp); lo = Math.min(lo, b.bbLow); }
    }
    if (plan) { hi = Math.max(hi, plan.target); lo = Math.min(lo, plan.stop); }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) { hi = lo + 1; }
    const pad = (hi - lo) * 0.06; hi += pad; lo -= pad;
    const yOf = v => priceTop + (hi - v) / (hi - lo) * (priceBottom - priceTop);
    const slot = plotW / 48;
    const xOf = i => padL + (i + 0.5) * slot;

    // 网格与右轴价格
    ctx.font = '10px ' + css('--mono');
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (let k = 0; k <= 4; k++) {
      const v = lo + (hi - lo) * (0.5 + (k - 2) * 0.24);
      const y = yOf(v);
      hline(ctx, padL, w - padR, y, c.grid);
      ctx.fillStyle = c.muted; ctx.fillText(fmt(v), w - padR + 6, y);
    }
    // 时间轴
    const ticks = [[0, '09:35'], [12, '10:35'], [24, '13:05'], [36, '14:05'], [47, '15:00']];
    ctx.fillStyle = c.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ticks.forEach(([i, t]) => {
      ctx.fillText(t, Math.min(w - padR - 12, Math.max(padL + 12, xOf(i))), priceBottom + volH + 12);
    });

    // 成交量
    const maxV = Math.max(1, ...bars.map(b => b.v || 0));
    const volTop = priceBottom + 8, volBottom = h - padB;
    bars.forEach((b, i) => {
      if (!b.v) return;
      const bh = Math.max(1, b.v / maxV * (volBottom - volTop));
      ctx.save();
      ctx.globalAlpha = 0.42;
      ctx.fillStyle = b.c >= b.o ? c.pos : c.neg;
      ctx.fillRect(xOf(i) - slot * 0.32, volBottom - bh, slot * 0.64, bh);
      ctx.restore();
    });

    // 布林带
    const upPts = [], loPts = [];
    bars.forEach((b, i) => { if (b.bbUp) { upPts.push([xOf(i), yOf(b.bbUp)]); loPts.push([xOf(i), yOf(b.bbLow)]); } });
    if (upPts.length > 1) {
      ctx.save();
      ctx.beginPath();
      upPts.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      for (let k = loPts.length - 1; k >= 0; k--) ctx.lineTo(loPts[k][0], loPts[k][1]);
      ctx.closePath(); ctx.fillStyle = c.teal; ctx.globalAlpha = 0.08; ctx.fill(); ctx.restore();
      ctx.save(); ctx.strokeStyle = c.teal; ctx.globalAlpha = 0.55; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      upPts.forEach(([x, y], k) => { if (!k) { ctx.beginPath(); ctx.moveTo(x, y); } else ctx.lineTo(x, y); });
      ctx.stroke();
      loPts.forEach(([x, y], k) => { if (!k) { ctx.beginPath(); ctx.moveTo(x, y); } else ctx.lineTo(x, y); });
      ctx.stroke(); ctx.restore();
    }

    // 价格线与面积
    const pts = bars.map((b, i) => [xOf(i), yOf(b.c)]);
    const grad = ctx.createLinearGradient(0, priceTop, 0, priceBottom);
    grad.addColorStop(0, 'rgba(107,79,179,0.20)'); grad.addColorStop(1, 'rgba(107,79,179,0.01)');
    ctx.save(); ctx.beginPath();
    pts.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.lineTo(pts[pts.length - 1][0], priceBottom); ctx.lineTo(pts[0][0], priceBottom); ctx.closePath();
    ctx.fillStyle = c.violet; ctx.globalAlpha = 0.13; ctx.fill(); ctx.restore();
    ctx.save(); ctx.strokeStyle = c.violet; ctx.lineWidth = 1.8; ctx.lineJoin = 'round';
    ctx.beginPath(); pts.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.stroke(); ctx.restore();

    // VWAP
    ctx.save(); ctx.strokeStyle = c.amber; ctx.lineWidth = 1.3; ctx.setLineDash([5, 4]);
    ctx.beginPath(); bars.forEach((b, i) => { const y = yOf(b.vwap); i ? ctx.lineTo(xOf(i), y) : ctx.moveTo(xOf(i), y); }); ctx.stroke(); ctx.restore();

    // 信号标记
    (day.signals || []).forEach(sig => {
      const b = bars[sig.bar]; if (!b) return;
      const x = xOf(sig.bar), y = yOf(b.l) + 10;
      ctx.save(); ctx.fillStyle = c.pos; ctx.beginPath();
      ctx.moveTo(x, y - 7); ctx.lineTo(x - 5, y + 1); ctx.lineTo(x + 5, y + 1); ctx.closePath(); ctx.fill();
      ctx.fillStyle = c.pos; ctx.font = '600 10px ' + css('--sans'); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(`B ${sig.hm}`, x, y + 3); ctx.restore();
    });

    // 计划线
    if (plan) {
      const lines = [
        ['目标 ' + fmt(plan.target), plan.target, c.pos, [6, 3]],
        ['入场 ' + fmt(plan.entry), plan.entry, c.violet, [2, 3]],
        ['止损 ' + fmt(plan.stop), plan.stop, c.neg, [6, 3]],
      ];
      ctx.font = '600 10px ' + css('--mono');
      lines.forEach(([label, v, col, dash]) => {
        const y = yOf(v);
        hline(ctx, padL, w - padR, y, col, dash, 1.2);
        ctx.save(); ctx.fillStyle = col; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        ctx.fillText(label, w - padR + 4, y - 2); ctx.restore();
      });
    }

    // 最新价标签
    const lastB = bars[bars.length - 1];
    if (lastB) {
      const y = yOf(lastB.c);
      ctx.save();
      ctx.fillStyle = c.violet; ctx.fillRect(w - padR + 2, y - 8, padR - 4, 16);
      ctx.fillStyle = '#fff'; ctx.font = '600 10px ' + css('--mono'); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(fmt(lastB.c), w - padR + 6, y + 1); ctx.restore();
    }
  }

  function drawDailyChart() {
    const canvas = $('dailyChart'); if (!canvas) return;
    const data = S.latest?.daily || []; if (data.length < 2) return;
    const c = palette();
    const { ctx, w, h } = setupCanvas(canvas, 150);
    const padL = 6, padR = 48, padT = 10, padB = 16;
    let lo = Infinity, hi = -Infinity;
    data.forEach(d => { [d.c, d.ma20, d.ma60, d.ma120].forEach(v => { if (v !== null && v !== undefined) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }); });
    if (!Number.isFinite(lo)) return;
    const pad = (hi - lo) * 0.05; hi += pad; lo -= pad;
    const xOf = i => padL + i / (data.length - 1) * (w - padL - padR);
    const yOf = v => padT + (hi - v) / (hi - lo) * (h - padT - padB);
    ctx.font = '10px ' + css('--mono'); ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    for (let k = 0; k <= 2; k++) {
      const v = lo + (hi - lo) * (k / 2), y = yOf(v);
      hline(ctx, padL, w - padR, y, c.grid);
      ctx.fillStyle = c.muted; ctx.fillText(fmt(v, 0), w - padR + 5, y);
    }
    const drawLine = (key, color, width = 1.2, dash = []) => {
      ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
      let started = false; ctx.beginPath();
      data.forEach((d, i) => {
        const v = d[key]; if (v === null || v === undefined) { started = false; return; }
        const x = xOf(i), y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.stroke(); ctx.restore();
    };
    drawLine('ma120', '#8b7bb8', 1, [4, 3]);
    drawLine('ma60', c.teal, 1.1, [4, 3]);
    drawLine('ma20', c.amber, 1.2, [3, 2]);
    // 收盘线 + 面积
    const g = ctx.createLinearGradient(0, padT, 0, h - padB);
    g.addColorStop(0, 'rgba(107,79,179,0.22)'); g.addColorStop(1, 'rgba(107,79,179,0.01)');
    ctx.save(); ctx.beginPath();
    data.forEach((d, i) => i ? ctx.lineTo(xOf(i), yOf(d.c)) : ctx.moveTo(xOf(i), yOf(d.c)));
    ctx.lineTo(xOf(data.length - 1), h - padB); ctx.lineTo(xOf(0), h - padB); ctx.closePath();
    ctx.fillStyle = g; ctx.fill(); ctx.restore();
    drawLine('c', c.violet, 1.7);
    ctx.fillStyle = c.muted; ctx.textBaseline = 'top';
    ctx.textAlign = 'left'; ctx.fillText(data[0].d, padL, h - 13);
    ctx.textAlign = 'right'; ctx.fillText(data[data.length - 1].d, w - padR, h - 13);
  }

  function drawEquityChart() {
    const canvas = $('equityChart'); if (!canvas) return;
    const eq = S.backtest?.equity || []; if (!eq.length) return;
    const c = palette();
    const { ctx, w, h } = setupCanvas(canvas, 210);
    const padL = 48, padR = 14, padT = 12, padB = 22;
    const pts = [{ cum: 0, label: '' }, ...eq.map((e, i) => ({ cum: e.cum, label: e.date.slice(5) + ' ' + e.hm, pnl: e.pnl }))];
    let lo = Math.min(0, ...pts.map(p => p.cum)), hi = Math.max(0, ...pts.map(p => p.cum));
    const pad = (hi - lo) * 0.08 || 1; hi += pad; lo -= pad;
    const xOf = i => padL + i / (pts.length - 1) * (w - padL - padR);
    const yOf = v => padT + (hi - v) / (hi - lo) * (h - padT - padB);
    ctx.font = '10px ' + css('--mono'); ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    for (let k = 0; k <= 3; k++) {
      const v = lo + (hi - lo) * (k / 3), y = yOf(v);
      hline(ctx, padL, w - padR, y, c.grid);
      ctx.fillStyle = c.muted; ctx.fillText(Math.round(v).toLocaleString('zh-CN'), padL - 6, y);
    }
    hline(ctx, padL, w - padR, yOf(0), c.gridStrong, [4, 3]);
    // 面积
    const g = ctx.createLinearGradient(0, padT, 0, h - padB);
    g.addColorStop(0, 'rgba(107,79,179,0.28)'); g.addColorStop(1, 'rgba(107,79,179,0.02)');
    ctx.save(); ctx.beginPath();
    pts.forEach((p, i) => i ? ctx.lineTo(xOf(i), yOf(p.cum)) : ctx.moveTo(xOf(i), yOf(p.cum)));
    ctx.lineTo(xOf(pts.length - 1), yOf(0)); ctx.lineTo(xOf(0), yOf(0)); ctx.closePath();
    ctx.fillStyle = g; ctx.fill(); ctx.restore();
    // 线
    ctx.save(); ctx.strokeStyle = c.violet; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(xOf(i), yOf(p.cum)) : ctx.moveTo(xOf(i), yOf(p.cum))); ctx.stroke(); ctx.restore();
    // 交易点
    ctx.fillStyle = c.violet;
    pts.forEach((p, i) => { if (i > 0) { ctx.beginPath(); ctx.arc(xOf(i), yOf(p.cum), 2.4, 0, Math.PI * 2); ctx.fill(); } });
    // 终点标注
    const last = pts[pts.length - 1];
    ctx.fillStyle = c.violet; ctx.font = '600 11px ' + css('--mono'); ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    ctx.fillText(Math.round(last.cum).toLocaleString('zh-CN') + ' 元', w - padR, yOf(last.cum) - 5);
    // x 轴
    ctx.fillStyle = c.muted; ctx.font = '10px ' + css('--mono'); ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillText(pts[1]?.label || '', padL, h - 14);
    ctx.textAlign = 'right'; ctx.fillText(pts[pts.length - 1]?.label || '', w - padR, h - 14);
  }

  // ------------------------------------------------------------------ backtest
  function renderBacktest() {
    const bt = S.backtest; if (!bt) return;
    const h = bt.headline || {};
    $('btSub').textContent = `${bt.meta.sample} · ${bt.meta.days} 个交易日 · ${bt.meta.bar} · 扣费后（每次1000股 T 单位）`;
    const kpis = [
      ['交易笔数', h.n, '每日最多 1 笔', ''],
      ['胜率', fmt(h.winRate, 1) + '%', `${h.exitReasons?.target || 0} 次止盈 / ${h.exitReasons?.stop || 0} 次止损 / ${h.exitReasons?.time || 0} 次平T`, 'good'],
      ['单笔费后均值', fmtSigned(h.avgNet, 3) + '%', `毛 ${fmtSigned(h.avgGross, 3)}% · 成本 ${fmt(h.avgCost, 3)}%`, 'good'],
      ['累计降本', fmtMoney(h.total) + ' 元', `${fmtSigned(h.perShare, 2)} 元/股（每千股T单位）`, 'good'],
      ['盈亏比 PF', fmt(h.pf, 2), `t = ${fmt(h.tStat, 2)} · 最大连亏 ${h.maxConsecLoss} 笔`, ''],
      ['做T曲线最大回撤', fmtMoney(h.maxDD) + ' 元', `平均持有 ${h.avgHoldBars} 根 5 分钟`, 'warn'],
    ];
    $('btKpis').innerHTML = kpis.map(([k, v, s, cl]) => `<div class="kpi ${cl}"><small>${k}</small><b>${v}</b><span>${s}</span></div>`).join('');
    // 年度
    const yr = bt.yearly || [];
    $('yearlyTable').innerHTML = `<thead><tr><th>年度</th><th class="num">笔数</th><th class="num">胜率</th><th class="num">均单笔</th><th class="num">降本(元/股)</th></tr></thead><tbody>` +
      yr.map(r => `<tr><td>${r.year}</td><td class="num">${r.n}</td><td class="num">${fmt(r.winRate, 0)}%</td>` +
        `<td class="num ${r.avgNet > 0 ? 'pos' : 'neg'}">${fmtSigned(r.avgNet, 2, '%')}</td><td class="num ${r.perShare > 0 ? 'pos' : 'neg'}">${fmtSigned(r.perShare, 2)}</td></tr>`).join('') + '</tbody>';
    // 成本压力
    $('costStress').innerHTML = `<div class="stress-chip" style="border:0;background:none;padding-left:0;color:var(--muted)">成本压力：</div>` +
      (bt.costStress || []).map(s => `<span class="stress-chip">+${fmt(s.extraCost, 2)}% 成本 → 均 <b>${fmtSigned(s.avgNet, 2, '%')}</b></span>`).join('');
    $('btCaveat').innerHTML = `<b>必须知道的限制：</b>${bt.meta.caveat} 2024 年只有 2 笔且全部亏损；2026 年 10–12 月的深跌反弹贡献了绝大部分收益。` +
      ` 回测按“信号 5 分钟收盘 → 下一根开盘成交、滑点 1 跳/边、止损优先”的保守假设；实盘可能更差。`;
    $('eqNote').textContent = `每 1000 股 T 单位的累计费后盈亏（元） · ${bt.meta.sample}`;
    $('eqLegend').innerHTML = `<span><i class="sw px"></i>累计降本</span><span>主策略 ${h.n} 笔 · 最终 +${fmtMoney(h.total)} 元</span>`;
    // 对照表
    const comps = bt.comparisons || [];
    $('compareTable').innerHTML = `<thead><tr><th>策略</th><th>规则</th><th class="num">笔数</th><th class="num">胜率</th><th class="num">均单笔</th><th class="num">累计(元)</th><th class="num">元/股</th><th>结论</th></tr></thead><tbody>` +
      comps.map(c => `<tr class="${c.key === 'main' ? 'main-row' : ''}"><td>${c.name}</td><td style="min-width:220px">${c.rule}</td>` +
        `<td class="num">${c.n}</td><td class="num">${fmt(c.winRate, 1)}%</td><td class="num ${c.avgNet > 0 ? 'pos' : 'neg'}">${fmtSigned(c.avgNet, 3, '%')}</td>` +
        `<td class="num">${fmtMoney(c.total)}</td><td class="num ${c.perShare > 0 ? 'pos' : 'neg'}">${fmtSigned(c.perShare, 2)}</td>` +
        `<td>${c.avgNet > 0 ? '<span class="tag ok">保留</span>' : '<span class="tag bad">不启用</span>'}</td></tr>`).join('') + '</tbody>';
    // 同业
    const peers = bt.peers || [];
    $('peerTable').innerHTML = `<thead><tr><th>股票</th><th class="num">笔数</th><th class="num">胜率</th><th class="num">均单笔费后</th><th>结论</th></tr></thead><tbody>` +
      peers.map(p => `<tr><td>${p.name} <span class="muted mono">${p.code}</span></td><td class="num">${p.n}</td><td class="num">${fmt(p.winRate, 1)}%</td>` +
        `<td class="num ${p.avgNet > 0 ? 'pos' : 'neg'}">${fmtSigned(p.avgNet, 3, '%')}</td><td>${p.avgNet > 0 ? '<span class="tag ok">为正</span>' : '<span class="tag bad">为负</span>'}</td></tr>`).join('') + '</tbody>';
    $('peerNote').textContent = '同一套严格规则（深跌区 + BBz>1.8 + 偏离VWAP>1%）。结果只在双龙（新易盛、中际旭创）为正，小市值光芯片为负——所以本页只用于新易盛，不推广到小票。';
    // 参数
    const sens = bt.sensitivity || [];
    $('sensTable').innerHTML = `<thead><tr><th>目标 / 止损</th><th class="num">笔数</th><th class="num">胜率</th><th class="num">均单笔</th><th class="num">元/股</th></tr></thead><tbody>` +
      sens.map(s => `<tr><td>${s.label}</td><td class="num">${s.n}</td><td class="num">${fmt(s.winRate, 1)}%</td><td class="num ${s.avgNet > 0 ? 'pos' : 'neg'}">${fmtSigned(s.avgNet, 3, '%')}</td><td class="num">${fmtSigned(s.perShare, 2)}</td></tr>`).join('') + '</tbody>';
    // 成交
    const trades = bt.trades || [];
    $('tradesTable').innerHTML = `<thead><tr><th>日期</th><th>信号</th><th class="num">入场价</th><th>离场时间</th><th class="num">离场价</th><th>原因</th><th class="num">费后</th><th class="num">盈亏(元)</th></tr></thead><tbody>` +
      trades.map(t => {
        const r = t.reason === 'target' ? '止盈 +1%' : t.reason === 'stop' ? '止损 −1%' : '14:55 平T';
        return `<tr><td>${t.date}</td><td>${t.sigHm}</td><td class="num">${fmt(t.entryPx)}</td><td>${t.exitHm}</td><td class="num">${fmt(t.exitPx)}</td>` +
          `<td>${r}</td><td class="num ${t.ret > 0 ? 'pos' : 'neg'}">${fmtSigned(t.ret, 2, '%')}</td><td class="num ${t.pnl > 0 ? 'pos' : 'neg'}">${fmtMoney(t.pnl)}</td></tr>`;
      }).join('') + '</tbody>';
  }

  // ------------------------------------------------------------------ calculator / ledger
  const LEDGER_KEY = 'tt_ledger_v1';
  function calcTrade() {
    const base = Math.max(100, Number($('cBase').value) || 0);
    const shares = Math.max(100, Number($('cShares').value) || 0);
    const buy = Number($('cBuy').value), sell = Number($('cSell').value);
    const oldCost = Number($('cCost').value);
    const commRate = Math.max(0, Number($('cComm').value) || 0);
    const box = $('calcResult');
    if (!(buy > 0 && sell > 0)) { box.innerHTML = '填入买入价与卖出价后自动计算'; return null; }
    const buyAmt = buy * shares, sellAmt = sell * shares;
    const buyComm = Math.max(5, commRate * buyAmt), sellComm = Math.max(5, commRate * sellAmt);
    const transfer = 0.00001 * (buyAmt + sellAmt);
    const stamp = 0.0005 * sellAmt;
    const fees = buyComm + sellComm + transfer + stamp;
    const pnl = (sell - buy) * shares - fees;
    const ret = pnl / buyAmt * 100;
    const perShare = pnl / base;
    const newCost = (oldCost > 0) ? ((base * oldCost - pnl) / base) : null;
    box.innerHTML = `<div>买入金额 <b class="mono">${fmtMoney(buyAmt)}</b> · 卖出金额 <b class="mono">${fmtMoney(sellAmt)}</b></div>` +
      `<div>费用合计 <b class="mono">${fmt(fees, 1)}</b> 元 <span class="muted">（佣金 ${fmt(buyComm + sellComm, 1)} · 印花税 ${fmt(stamp, 1)} · 过户费 ${fmt(transfer, 1)}）</span></div>` +
      `<div class="big ${pnl >= 0 ? 'pos' : 'neg'}">${fmtSigned(pnl, 1)} 元</div>` +
      `<div>单笔收益率 <b class="${pnl >= 0 ? 'up' : 'down'}">${fmtSigned(ret, 2, '%')}</b> · 底仓每股降本 <b>${fmtSigned(perShare, 3)} 元/股</b>${newCost !== null ? ` · 新成本价 <b>${fmt(newCost, 2)}</b>` : ''}</div>` +
      `<div class="muted" style="font-size:11px">按佣金率 ${(commRate * 1e4).toFixed(1)}‱（最低5元）+ 卖出印花税0.05% + 过户费0.001% 估算；未计滑点。</div>`;
    return { base, shares, buy, sell, oldCost: oldCost > 0 ? oldCost : null, pnl, ret, perShare, fees };
  }
  function ledgerLoad() { try { const a = JSON.parse(localStorage.getItem(LEDGER_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
  function ledgerSave(a) { try { localStorage.setItem(LEDGER_KEY, JSON.stringify(a.slice(-100))); } catch { /* ignore */ } }
  function renderLedger() {
    const arr = ledgerLoad();
    const tbl = $('ledgerTable');
    if (!arr.length) {
      tbl.innerHTML = '<tbody><tr><td class="ledger-empty">账本为空：填好上方数字后点“记入账本”，累计做T降本会显示在这里（只存在本机浏览器）。</td></tr></tbody>';
      $('ledgerSummary').textContent = '';
      return;
    }
    const total = arr.reduce((a, x) => a + Number(x.pnl || 0), 0);
    const lastBase = Number(arr[arr.length - 1].base) || 1000;
    $('ledgerSummary').textContent = `已记 ${arr.length} 笔 · 累计费后 ${fmtSigned(total, 1)} 元 · 相对当前底仓 ${fmtSigned(total / lastBase, 3)} 元/股`;
    tbl.innerHTML = `<thead><tr><th>时间</th><th class="num">T股数</th><th class="num">买价</th><th class="num">卖价</th><th class="num">费后盈亏</th><th class="num">降本元/股</th></tr></thead><tbody>` +
      arr.slice().reverse().map(x => `<tr><td>${(x.ts || '').slice(5, 16).replace('T', ' ')}</td><td class="num">${x.shares}</td><td class="num">${fmt(x.buy)}</td><td class="num">${fmt(x.sell)}</td>` +
        `<td class="num ${x.pnl >= 0 ? 'pos' : 'neg'}">${fmtSigned(x.pnl, 1)}</td><td class="num">${fmtSigned(x.perShare, 3)}</td></tr>`).join('') + '</tbody>';
  }

  // ------------------------------------------------------------------ alerts / live polling
  function beep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!S.audioCtx) S.audioCtx = new AC();
      const ctx = S.audioCtx; if (ctx.state === 'suspended') ctx.resume();
      const now = ctx.currentTime;
      [0, 0.22, 0.44].forEach((t0, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = i === 2 ? 1040 : 880;
        g.gain.setValueAtTime(0.0001, now + t0);
        g.gain.exponentialRampToValueAtTime(0.14, now + t0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + t0 + 0.18);
        o.connect(g); g.connect(ctx.destination); o.start(now + t0); o.stop(now + t0 + 0.2);
      });
    } catch (e) { console.warn('beep failed', e); }
  }
  function toast(title, text, isSignal) {
    let box = $('ttToast');
    if (!box) {
      box = el('div', 'toast'); box.id = 'ttToast';
      box.addEventListener('click', () => { box.classList.remove('show'); $('signalStatus')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
      document.body.appendChild(box);
    }
    box.className = 'toast show' + (isSignal ? ' signal' : '');
    box.innerHTML = `<b>${title}</b><span>${text}</span>`;
    clearTimeout(box._t); box._t = setTimeout(() => box.classList.remove('show'), 12000);
  }
  function notifySignal(day, live) {
    const sig = live.sig; if (!sig) return;
    const id = `${day.date}-${sig.hm}`;
    if (S.lastNotifiedId === id) return;
    S.lastNotifiedId = id;
    const tgt = live.target || live.refTarget || round2(sig.price * 1.01);
    const stp = live.stop || live.refStop || round2(sig.price * 0.99);
    const msg = `新易盛 ${day.date.slice(5)} ${sig.hm} 右侧正T：信号价 ${fmt(sig.price)}，目标 ${fmt(tgt)}，止损 ${fmt(stp)}，14:55 平T。`;
    toast('做T信号触发', msg, true);
    if (S.alertsOn && !S.seenAlerted.includes(id)) {
      beep();
      try {
        if ('Notification' in window && Notification.permission === 'granted') {
          const n = new Notification('做T提醒 · 新易盛 ' + sig.hm, { body: msg, tag: id });
          n.onclick = () => window.focus();
        }
      } catch (e) { console.warn(e); }
      saveAlerted(id);
    }
  }

  async function pollLive(force) {
    if (S.polling) return;
    const bj = bjNow();
    const session = isSessionTime(bj);
    if (!force && !session && Date.now() - S.lastPoll < 75000) return;
    if (document.hidden && !force) return;
    S.polling = true;
    try {
      const [q, days] = await Promise.all([fetchQuote(), fetchFiveDay()]);
      if (q) S.quote = q;
      const built = buildLiveDays(days);
      if (built && built.length) {
        S.liveDays = built;
        const newest = built[built.length - 1];
        const prevNewest = S.selectedDate;
        // 若之前选的是旧的最新日，跟随到新的一天
        const knowServerDates = new Set(serverDays().map(d => d.date));
        if (!S.selectedDate || (prevNewest === (S.latest?.intraday?.date) && newest.date !== prevNewest) || !built.some(d => d.date === S.selectedDate)) {
          S.selectedDate = newest.date;
        }
        renderQuote(); renderVerdict(); renderRegime(); renderDayTabs(); renderIntraday(); renderRecentSignals(); drawAll();
        const live = newest.live;
        if (live && live.sig && newest.date === bj.date && session && !['target', 'stop', 'time'].includes(live.status)) {
          notifySignal(newest, live);
        }
      } else {
        renderQuote();
      }
      S.lastPoll = Date.now();
    } catch (err) {
      console.warn('live poll failed', err);
    } finally { S.polling = false; }
  }
  function startPolling() {
    pollLive(true);
    if (S.pollTimer) clearInterval(S.pollTimer);
    S.pollTimer = setInterval(() => { if (!document.hidden) pollLive(false); }, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pollLive(false); });
  }

  // ------------------------------------------------------------------ events
  function bindEvents() {
    $('themeBtn')?.addEventListener('click', () => window.ToolSiteTheme?.toggle());
    document.addEventListener('sitethemechange', () => { drawAll(); });
    window.addEventListener('resize', debounce(() => drawAll(), 160));
    window.addEventListener('message', () => {});
    $('refreshBtn')?.addEventListener('click', () => pollLive(true));
    $('alertBtn')?.addEventListener('click', async () => {
      S.alertsOn = !S.alertsOn;
      try { localStorage.setItem('tt_alerts', S.alertsOn ? '1' : '0'); } catch { /* ignore */ }
      if (S.alertsOn) {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (AC && !S.audioCtx) S.audioCtx = new AC();
          S.audioCtx?.resume?.();
        } catch { /* ignore */ }
        if ('Notification' in window && Notification.permission === 'default') {
          try { await Notification.requestPermission(); } catch { /* ignore */ }
        }
        if ('Notification' in window && Notification.permission === 'denied') {
          $('alertState').textContent = '桌面通知被浏览器拒绝，仍会响铃（页面需保持打开）';
        }
      }
      paintAlertBtn();
    });
    // 回测 tabs
    $$('#btTabs button').forEach(btn => btn.addEventListener('click', () => {
      $$('#btTabs button').forEach(b => b.classList.toggle('on', b === btn));
      const tab = btn.dataset.tab;
      ['summary', 'compare', 'trades', 'method'].forEach(t => { $('bt-' + t).hidden = t !== tab; });
      if (tab === 'summary') requestAnimationFrame(() => drawEquityChart());
    }));
    // calculator
    ['cBase', 'cShares', 'cCost', 'cBuy', 'cSell', 'cComm'].forEach(id => $(id)?.addEventListener('input', calcTrade));
    $('ledgerAdd')?.addEventListener('click', () => {
      const r = calcTrade(); if (!r) return;
      const arr = ledgerLoad();
      arr.push({ ts: new Date().toISOString(), ...r });
      ledgerSave(arr); renderLedger();
      toast('已记入账本', `费后 ${fmtSigned(r.pnl, 1)} 元 · 每股降本 ${fmtSigned(r.perShare, 3)} 元`);
    });
    $('ledgerClear')?.addEventListener('click', () => {
      if (!ledgerLoad().length) return;
      if (!confirm('确定清空本地做T账本？此操作不可恢复。')) return;
      ledgerSave([]); renderLedger();
    });
  }

  boot();
})();
