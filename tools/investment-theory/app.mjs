import {
  buckets, legacyBucket, horizons, directionGroups, metrics, tradeTypes, initialState, chinaDay,
  SELF, holderTrades, portfolio, replay, validateState, mergeImport, evaluateGoals, quoteKey,
  marketTargets, macroTargets, goalType, periodDate, assignReserve,
} from './model.mjs';
import { drawShare } from './share.mjs';
import { syncDecision, syncRetryDelay } from './cloud-sync.mjs';
import { unpackValuations, valuationEncoding } from './valuation-codec.mjs';

const $ = id => document.getElementById(id);
const field = (form, name) => form.elements.namedItem(name);
const readForm = form => Object.fromEntries(new FormData(form));
const fmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const money = value => Number.isFinite(value) ? `¥${fmt.format(value / 100)}` : '待行情';
const pct = value => Number.isFinite(value) ? `${fmt.format(value)}%` : '—';
const stamp = value => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const difference = value => value > 0 ? 'positive' : value < 0 ? 'negative' : '';
const quoteProvider = quote => quote.source === '东方财富' ? '东方财富（备用）' : quote.source;
const uuid = () => crypto.randomUUID();
const remindersPaused = Boolean($('goal-reminders-paused'));
const researchLists = [...document.querySelectorAll('[data-research-kind]')];
const snapshotButtons = [...document.querySelectorAll('.refresh-snapshot')];

let user = null;
let storageKey = '';
let savedLocal = null;
let state = initialState();
let remoteRev = null;
let pending = false;
let cloud = null;
let quotes = {};
let fetchingQuotes = false;
let loadingSnapshot = false;
const loadingSentiment = new Set();
const loadedSentiment = new Set();
let accountBusy = false;
let holderId = SELF;
let editingHolder = false;
let shareSnapshot = null;
let selectedGoalType = 'point';
const drafts = new Map();
const path = '/api/grid/investment';
const activeHolder = () => state.holders.find(holder => holder.id === holderId);
const holderName = () => activeHolder()?.name ?? '本人';
const allocationForHolder = () => activeHolder()?.allocation ?? state.allocation;
const bucketName = bucket => bucket === legacyBucket ? '原基础仓' : allocationForHolder()[buckets.indexOf(bucket)]?.name;

function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function notice(message, error = false) {
  const status = $('status');
  status.hidden = !message;
  status.className = error ? 'status error' : 'status';
  status.textContent = message;
}
function options(select, entries) {
  const previous = select.value;
  select.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
  if (entries.some(([value]) => value === previous)) select.value = previous;
}
async function api(url, method = 'GET', data, headers = {}) {
  const response = await fetch(url, {
    method, cache: 'no-store', signal: AbortSignal.timeout(12_000),
    headers: data === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(body.error || '请求失败'), { status: response.status });
  return body;
}

function saveLocal(next, revision, unsynced) {
  if (!storageKey) throw Error('账本正在加载，请稍后再试。');
  if (localStorage.getItem(storageKey) !== savedLocal) throw Error('此账本已在另一个页面更新，请刷新后重试。');
  const serialized = JSON.stringify({ state: next, remoteRev: revision, pending: unsynced });
  localStorage.setItem(storageKey, serialized);
  savedLocal = serialized;
  state = next;
  remoteRev = revision;
  pending = unsynced;
}
function persist(next) {
  saveLocal(validateState(next), remoteRev, Boolean(cloud));
  if (cloud?.phase === 'synced') syncStatus(cloud, 'pending', '已存本机，等待同步…');
  if (cloud?.phase === 'error' && cloud.retryDelay !== null) {
    syncStatus(cloud, 'error', '改动已保存在本机，云端暂不可用。稍后自动重试，也可先导出 JSON。');
    return;
  }
  scheduleSync(cloud);
}
function syncStatus(context, phase, message) {
  context.phase = phase;
  $('sync-now').disabled = ['working', 'auth', 'conflict'].includes(phase);
  $('sync-status').dataset.phase = phase;
  $('sync-text').textContent = message;
  $('sync-retry').hidden = phase !== 'error';
  $('sync-conflict').hidden = phase !== 'conflict';
  $('sync-login').hidden = phase !== 'auth';
  $('login-form').hidden = phase !== 'auth';
}
function scheduleSync(context, delay = 650) {
  if (!context || context !== cloud || context.task || ['conflict', 'auth'].includes(context.phase)) return;
  clearTimeout(context.timer);
  context.timer = setTimeout(() => {
    if (context.phase === 'error' && !visible()) return;
    void syncCloud(context);
  }, delay);
}
function syncCloud(context, choice) {
  if (!context || context !== cloud || context.phase === 'auth') return;
  if (context.task) return context.task;
  if (context.phase === 'conflict' && !choice) return;
  clearTimeout(context.timer);
  context.task = runCloudSync(context, choice).finally(() => {
    context.task = null;
    context.checkedAt = Date.now();
    if (context !== cloud) return;
    if (context.retryDelay !== null) scheduleSync(context, context.retryDelay);
    else if (context.phase === 'pending') scheduleSync(context);
  });
  return context.task;
}
async function runCloudSync(context, choice) {
  const chosenState = state;
  const headers = { 'X-Investment-Account': context.id };
  context.retryDelay = null;
  const directUpload = !choice && pending && context.canPush;
  context.canPush = false;
  syncStatus(context, 'working', pending ? '正在同步云账本…' : '正在检查云账本…');
  try {
    // After a verified sync, the PUT itself checks both baseRev and the Blob ETag.
    // On conflicts or uncertain writes, always read the server before another upload.
    let remote, revision = remoteRev, decision = 'upload';
    if (!directUpload) {
      remote = await api(path, 'GET', undefined, headers);
      if (context !== cloud) return;
      if (remote.kind === 'ok' && Number.isSafeInteger(remote.rev) && remote.rev > 0) remote.data = validateState(remote.data);
      else if (remote.kind !== 'empty') throw Error('云账本数据无法读取。');
      revision = remote.kind === 'ok' ? remote.rev : null;
      decision = choice
        ? (revision === context.conflictRev && state === chosenState ? choice : 'conflict')
        : syncDecision({ state, pending, remoteRev }, remote);
    }
    if (decision === 'conflict') {
      context.conflictRev = revision;
      syncStatus(context, 'conflict', '本机和云端的账本版本不同，请选择保留哪一份。');
      return;
    }
    if (decision === 'download') {
      saveLocal(remote.data ?? initialState(), revision, false);
      if (holderId !== SELF && !activeHolder()) {
        holderId = SELF;
        resetTradeForm();
        closeHolderDialogs();
      }
      renderLedger();
      void refreshQuotes();
    } else if (decision === 'upload') {
      if (localStorage.getItem(storageKey) !== savedLocal) throw Error('另一页面已修改账本，请刷新后重试。');
      const uploaded = state;
      const result = await api(path, 'PUT', { baseRev: revision, data: uploaded }, headers);
      if (context !== cloud) return;
      if (!Number.isSafeInteger(result.rev) || result.rev < 1) throw Error('云账本版本无法确认。');
      saveLocal(state, result.rev, state !== uploaded);
    } else if (pending || remoteRev !== revision) {
      saveLocal(state, revision, false);
    }
    context.canPush = true;
    context.failures = 0;
    syncStatus(context, pending ? 'pending' : 'synced', pending ? '已存本机，等待同步…' : '数据已同步');
    if (!$('goal').hidden && !pending && ['upload', 'download'].includes(decision)) void refreshGoalReminders(true);
  } catch (error) {
    if (context !== cloud) return;
    if (error.status === 401) {
      syncStatus(context, 'auth', '登录已失效，重新登录后继续同步。');
    } else if (error.status === 409) {
      context.retryDelay = 0;
      syncStatus(context, 'pending', '云端版本已变化，正在重新检查…');
    } else {
      if (error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error.name) || error.status === 429 || error.status >= 500) {
        context.retryDelay = syncRetryDelay(context.failures++);
      }
      const reason = context.retryDelay === null ? error.message : '云端暂不可用，稍后自动重试。可在「账本与备份」导出 JSON。';
      syncStatus(context, 'error', pending ? `改动已保存在本机。${reason}` : reason);
    }
  }
}
function account(nextUser) {
  const key = 'investment-theory:v1:' + (nextUser?.id ?? 'guest');
  if (cloud) clearTimeout(cloud.timer);
  cloud = nextUser ? { id: nextUser.id, task: null, timer: null, retryDelay: null, failures: 0 } : null;
  user = nextUser;
  $('account-status').textContent = user ? `当前账号 · ${user.username}` : '本机账本';
  $('login-form').hidden = Boolean(user);
  $('cloud-actions').hidden = !user;
  $('sync-status').hidden = !user;
  if (storageKey !== key) {
    storageKey = key;
    quotes = {};
    state = initialState();
    holderId = SELF;
    drafts.clear();
    resetTradeForm();
    closeHolderDialogs();
    remoteRev = null;
    savedLocal = null;
    pending = false;
    try {
      savedLocal = localStorage.getItem(key);
      const saved = JSON.parse(savedLocal || 'null');
      if (saved) {
        state = validateState(saved.state);
        remoteRev = Number.isSafeInteger(saved.remoteRev) && saved.remoteRev > 0 ? saved.remoteRev : null;
        pending = saved.pending ?? (remoteRev !== null || JSON.stringify(state) !== JSON.stringify(initialState()));
      }
    } catch { notice('读取本机账本失败，可以从 JSON 或云备份恢复。', true); }
    renderLedger();
    if (!cloud) void refreshQuotes();
  } else {
    renderGoals();
  }
  const context = cloud;
  if (!$('goal').hidden) void refreshGoalReminders();
  return syncCloud(context)?.then(() => { if (context === cloud) void refreshQuotes(); });
}
function accountAction(callback) {
  return async event => {
    event.preventDefault();
    if (accountBusy) return;
    accountBusy = true;
    const buttons = [...$('data-panel').querySelectorAll('button')];
    buttons.forEach(button => { button.disabled = true; });
    try { await callback(event); }
    catch (error) { notice(error.message, true); }
    finally {
      accountBusy = false;
      buttons.forEach(button => { button.disabled = false; });
      $('sync-now').disabled = ['working', 'auth', 'conflict'].includes(cloud?.phase);
    }
  };
}

function removeButton(label, collection, id) {
  const button = el('button', '', '删除');
  button.type = 'button';
  button.setAttribute('aria-label', '删除' + label);
  button.addEventListener('click', () => {
    if (!confirm(`删除「${label}」？`)) return;
    try {
      persist({ ...state, [collection]: state[collection].filter(row => row.id !== id) });
      render();
      notice('已删除');
    } catch (error) { notice(error.message, true); }
  });
  return button;
}
function rowCard(title, meta, body, collection, id, badge) {
  const article = el('article', 'entry');
  const header = el('header');
  const heading = el('div', 'entry-title');
  heading.append(el('strong', '', title));
  if (badge) heading.append(badge);
  header.append(heading, removeButton(title, collection, id));
  article.append(header);
  if (meta) article.append(el('p', 'meta', meta));
  if (body) article.append(el('p', 'body', body));
  return article;
}
function allocationBar(actual, target) {
  const track = el('div', 'allocation-track');
  track.setAttribute('aria-hidden', 'true');
  const fill = el('span', 'allocation-fill');
  fill.style.width = `${Math.min(100, Math.max(0, actual ?? 0))}%`;
  const marker = el('span', 'allocation-marker');
  marker.style.left = `${target}%`;
  track.append(fill, marker);
  return track;
}
function renderPositions() {
  const { rows: marked, cash, realized, basis, floating, returnPct } = portfolio(state.trades, holderId, quotes);
  const allocation = allocationForHolder();
  const kpis = [
    ['投资净资产', money(basis), ''],
    ['账本现金', money(cash), cash < 0 ? 'negative' : ''],
    ['已实现盈亏', money(realized), difference(realized)],
    ['持仓浮动盈亏', money(floating), difference(floating)],
    ['持仓收益率', pct(returnPct), difference(returnPct)],
  ];
  $('kpis').replaceChildren(...kpis.map(([label, value, color]) => {
    const item = el('div');
    item.append(el('dt', '', label), el('dd', color, value));
    return item;
  }));
  const groups = [];
  const cards = allocation.map((bucket, index) => {
    const isCash = index === 0;
    const rows = isCash ? [] : marked.filter(row => row.bucket === buckets[index]);
    const value = isCash ? cash : rows.some(row => row.market === null) ? null : rows.reduce((sum, row) => sum + row.market, 0);
    const actual = basis > 0 && value !== null ? value / basis * 100 : null;
    const card = el('section', 'bucket');
    const heading = el('h3', '', bucket.name);
    heading.append(el('span', 'target', `目标 ${pct(bucket.target)}`));
    const stats = el('p', 'bucket-stats');
    stats.append(el('strong', '', pct(actual)), el('span', 'meta', money(value)));
    const delta = actual === null ? null : actual - bucket.target;
    card.append(heading, stats, allocationBar(actual, bucket.target), el('p', 'meta', delta === null
      ? (isCash || rows.length ? '占比待行情或净资产' : '暂无持仓') : `偏离目标 ${delta > 0 ? '+' : ''}${fmt.format(delta)} 个百分点`));
    return card;
  });
  for (const bucket of [...buckets.slice(1), legacyBucket]) {
    const rows = marked.filter(row => row.bucket === bucket);
    if (!rows.length) continue;
    const group = el('details', 'panel holding-group');
    group.open = true;
    group.dataset.bucket = bucket;
    const summary = el('summary');
    summary.append(el('span', 'group-title', bucketName(bucket)), el('span', 'count', `${rows.length} 个持仓`));
    group.append(summary);
    for (const row of rows) {
      const position = el('article', 'position-row');
      const identity = el('div', 'position-identity');
      identity.append(el('strong', '', row.quote?.name || row.symbol));
      if (row.quote?.name) identity.append(el('span', 'meta symbol', row.symbol));
      const metrics = el('dl', 'position-metrics');
      const quoteStatus = row.quote?.stale ? ' · 缓存' : row.quote?.suspended ? ' · 停牌'
        : row.quote?.source === '东方财富' ? ' · 备用源' : '';
      const values = [
        ['股数 / 份额', fmt.format(row.qty)],
        ['每股成本', `¥${(row.cost / row.qty / 100).toFixed(3)}`],
        [`现价${quoteStatus}`, row.quote?.price ?? '—'],
        ['市值', money(row.market)],
        ['浮动盈亏', money(row.profit), difference(row.profit)],
      ];
      for (const [label, value, color] of values) {
        const metric = el('div');
        metric.append(el('dt', '', label), el('dd', color, value));
        metrics.append(metric);
      }
      position.append(identity, metrics);
      group.append(position);
    }
    groups.push(group);
  }
  const residual = 100 - allocation.reduce((sum, row) => sum + row.target, 0);
  $('allocation-foot').textContent = `未分配目标 ${pct(Math.max(0, residual))}${marked.some(row => row.bucket === legacyBucket) ? ' · 原基础仓持仓见下方明细' : ''}`;
  const reserve = $('reserve-editor');
  reserve.hidden = residual < 0.01 - 1e-8;
  if (reserve.hidden) reserve.open = false;
  options(field($('reserve-form'), 'destination'), allocation.map((row, i) => [String(i), row.name]));
  field($('reserve-form'), 'points').max = Math.max(0, Math.floor((residual + 1e-8) * 100) / 100);
  $('allocations').replaceChildren(...cards);
  const holdings = $('holdings');
  const focusedBucket = holdings.querySelector('summary:focus')?.parentElement.dataset.bucket;
  const closed = new Set([...holdings.querySelectorAll('details:not([open])')].map(group => group.dataset.bucket));
  for (const group of groups) if (closed.has(group.dataset.bucket)) group.open = false;
  $('holding-section').hidden = false;
  $('holding-empty').hidden = groups.length > 0;
  holdings.replaceChildren(...groups);
  groups.find(group => group.dataset.bucket === focusedBucket)?.querySelector('summary').focus({ preventScroll: true });
}
function renderAllocationEditor() {
  const allocation = allocationForHolder();
  const fields = allocation.flatMap((row, index) => [
    ...(index === 0 ? [] : [[`name-${index}`, `仓位 ${index + 1} 名称`, row.name]]),
    [`target-${index}`, `${row.name}目标占比（%）`, row.target],
  ]);
  $('allocation-fields').replaceChildren(...fields.map(([name, label, value]) => {
    const wrap = el('label', '', label);
    const input = el('input');
    input.name = name;
    input.required = true;
    if (typeof value === 'number') { input.type = 'number'; input.step = 'any'; input.min = '0'; input.max = '100'; }
    else input.maxLength = 16;
    input.value = value;
    wrap.append(input);
    return wrap;
  }));
  tradeFields();
}
function renderTrades() {
  const trades = holderTrades(state.trades, holderId);
  $('trade-count').textContent = `（${trades.length}）`;
  $('trades').replaceChildren(...trades.reverse().sort((a, b) => b.date.localeCompare(a.date)).map(row => {
    const details = [row.date, row.symbol, bucketName(row.bucket) ?? allocationForHolder()[0].name,
      row.qty !== undefined ? `${fmt.format(row.qty)} 股/份` : null,
      row.price !== undefined ? `¥${row.price} / 股` : null,
      row.amount !== undefined ? money(Math.round(row.amount * 100)) : null,
    ].filter(Boolean);
    return rowCard(tradeTypes[row.type], details.join(' · '), row.note, 'trades', row.id);
  }));
}
function renderGoals() {
  $('goal-reminder-status').hidden = !cloud?.remindersUnavailable;
  const kind = selectedGoalType;
  $(`goal-${kind}-list`).replaceChildren(...[...horizons].reverse().map(horizon => {
    const group = el('section', 'goal-group');
    const rows = state.goals.filter(row => row.horizon === horizon && goalType(row) === kind);
    const heading = el('div', 'goal-heading');
    heading.append(el('h3', '', horizon), el('span', 'count', `${rows.length} 项`));
    group.append(heading);
    if (!rows.length) group.append(el('p', 'goal-empty muted', '暂无目标'));
    for (const row of rows) {
      const quote = row.symbol ? quotes[quoteKey(row.symbol, row.index)] : null;
      const target = marketTargets.find(([symbol]) => symbol === row.symbol);
      const unit = row.metric === 'price' ? (target?.[2] ?? (row.index ? '点' : '元')) : '';
      const condition = row.dueAt ? stamp(row.dueAt) + '（北京时间）' : row.symbol
        ? `${target?.[1] ?? row.symbol} · ${row.metric === 'price' && target ? '' : metrics[row.metric] + ' '}${row.operator} ${fmt.format(row.threshold)} ${unit}` : '';
      const rule = cloud?.goalReminders?.get(row.id);
      const enabled = row.remind !== false && rule && (row.dueAt ? rule.dueAt === row.dueAt :
        rule.symbol === row.symbol && rule.index === Boolean(row.index) &&
        rule.metric === row.metric && rule.operator === row.operator && rule.threshold === row.threshold);
      const sent = cloud?.goalDeliveries?.[row.id];
      const waiting = row.remind === true && cloud?.canEnable && !enabled;
      const badge = sent || enabled || waiting
        ? el('span', 'goal-reminder', sent ? '微信已推送' : enabled ? '微信推加已开启' : '等待同步提醒') : null;
      const card = rowCard(row.title, condition, row.note, 'goals', row.id, badge);
      if (kind !== 'plan' && cloud?.canEnable && !sent) {
        const toggle = el('button', 'goal-toggle', enabled || waiting ? '关闭推加' : '开启推加');
        toggle.type = 'button';
        toggle.addEventListener('click', () => {
          try {
            persist({ ...state, goals: state.goals.map(item => item.id === row.id ? { ...item, remind: !(enabled || waiting) } : item) });
            renderGoals();
          } catch (error) { notice(error.message, true); }
        });
        card.querySelector('header').append(toggle);
      }
      if (quote && Number.isFinite(quote[row.metric])) {
        const details = [quoteProvider(quote), quote.stale ? '缓存' : null, quote.suspended ? '停牌' : null].filter(Boolean);
        card.append(el('p', 'meta', [`最近读数 ${quote[row.metric]}`, stamp(quote.time), ...details].join(' · ')));
      } else if (row.symbol) {
        card.append(el('p', 'meta', '暂无可用行情读数'));
      }
      if (sent) card.append(el('p', 'meta', `推送时间 ${stamp(sent.at)}${Number.isFinite(sent.value) ? ' · 触发值 ' + fmt.format(sent.value) : ''}`));
      else if (row.hit) card.append(el('p', 'positive', `最近触发 ${row.hit.value} · ${stamp(row.hit.time)}`));
      group.append(card);
    }
    return group;
  }));
  goalPushFields();
}
async function refreshGoalReminders(force = false) {
  if (remindersPaused) return;
  const context = cloud;
  if (!context) return;
  if (context.remindersLoading) {
    if (force) context.remindersRefresh = true;
    return;
  }
  if (!force && Date.now() - (context.remindersCheckedAt ?? 0) < 30_000) return;
  context.remindersLoading = true;
  try {
    const { rules, canEnable, deliveries } = await api(`${path}?view=reminders`, 'GET', undefined, { 'X-Investment-Account': context.id });
    context.goalReminders = new Map(rules.map(rule => [rule.id, rule]));
    context.canEnable = canEnable;
    context.goalDeliveries = deliveries;
    context.remindersUnavailable = false;
    context.remindersCheckedAt = Date.now();
  } catch {
    context.goalReminders = null;
    context.remindersUnavailable = true;
  } finally {
    context.remindersLoading = false;
    if (context === cloud) {
      renderGoals();
      if (context.remindersRefresh) {
        context.remindersRefresh = false;
        void refreshGoalReminders(true);
      }
    }
  }
}
function renderResearch() {
  const rows = [...state.research].reverse().sort((a, b) => b.date.localeCompare(a.date));
  for (const list of researchLists) {
    const cards = rows.filter(row => row.kind === list.dataset.researchKind).map(row => {
      const card = rowCard(row.title, [row.date, row.period, row.institution].filter(Boolean).join(' · '), row.note, 'research', row.id);
      if (row.source) {
        const source = el('a', 'text-link', '查看来源 ↗');
        source.href = row.source;
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        card.append(source);
      }
      return card;
    });
    list.replaceChildren(...(cards.length ? cards : [el('p', 'muted research-empty', '暂无记录，可在下方新增观察。')]));
  }
}
function render() { renderPositions(); renderTrades(); renderGoals(); renderResearch(); }

function renderLedger() {
  options($('holder-select'), [[SELF, '本人'], ...state.holders.map(holder => [holder.id, holder.name])]);
  $('holder-select').value = holderId;
  $('holder-select').disabled = false;
  $('holder-add').disabled = state.holders.length >= 50;
  $('holder-edit').hidden = holderId === SELF;
  $('share-open').disabled = false;
  $('trade-open').disabled = false;
  $('trade-editor').hidden = false;
  $('trade-holder').textContent = holderName();
  renderAllocationEditor();
  render();
}
function resetTradeForm() {
  const form = $('trade-form');
  form.reset();
  field(form, 'date').value = chinaDay();
  tradeFields();
}
function selectHolder(next) {
  if (next === holderId) return;
  const form = $('trade-form');
  drafts.set(holderId, Object.fromEntries([...form.elements].filter(input => input.name).map(input => [input.name, input.value])));
  holderId = next;
  $('holdings').replaceChildren();
  resetTradeForm();
  renderLedger();
  const { bucket, ...draft } = drafts.get(next) ?? {};
  for (const [name, value] of Object.entries(draft)) field(form, name).value = value;
  tradeFields();
  const select = field(form, 'bucket');
  if ([...select.options].some(option => option.value === bucket)) select.value = bucket;
  void refreshQuotes();
}
function closeHolderDialogs() {
  $('holder-dialog').close();
  $('share-dialog').close();
  shareSnapshot = null;
}
function replaceLedger(data) {
  persist(data);
  if (holderId !== SELF && !activeHolder()) holderId = SELF;
  drafts.clear();
  resetTradeForm();
  closeHolderDialogs();
  $('holdings').replaceChildren();
  renderLedger();
  void refreshQuotes();
}

function visible() { return !document.hidden && !window.frameElement?.hasAttribute('hidden'); }
function tradingWindow() {
  const china = new Date(Date.now() + 8 * 3600_000);
  const minute = china.getUTCHours() * 60 + china.getUTCMinutes();
  return china.getUTCDay() % 6 !== 0 && ((minute >= 570 && minute <= 690) || (minute >= 780 && minute <= 900));
}
async function refreshQuotes(showStatus = false) {
  if (fetchingQuotes || !storageKey) return;
  const keys = [...new Set([
    ...replay(state.trades, holderId).positions.map(row => row.symbol),
    ...state.goals.filter(row => row.symbol).map(row => quoteKey(row.symbol, row.index)),
  ])];
  if (!keys.length) {
    $('quote-status').textContent = '录入持仓后可刷新行情。';
    if (showStatus) notice('暂无需要检查的标的。');
    return;
  }
  fetchingQuotes = true;
  const key = storageKey;
  const holder = holderId;
  const buttons = [...document.querySelectorAll('.refresh-quotes')];
  buttons.forEach(button => { button.disabled = true; });
  $('quote-status').textContent = '正在读取行情…';
  try {
    const received = {};
    for (let offset = 0; offset < keys.length && key === storageKey; offset += 72) {
      const batches = [0, 24, 48].map(start => keys.slice(offset + start, offset + start + 24)).filter(batch => batch.length);
      const results = await Promise.allSettled(batches.map(batch => api('/api/investment-market?' + new URLSearchParams({ symbols: batch.join(',') }))));
      for (const result of results) if (result.status === 'fulfilled') Object.assign(received, result.value.quotes);
    }
    if (key !== storageKey || holder !== holderId) return;
    for (const symbol of keys) {
      const quote = received[symbol];
      const confirmedPrice = quote && !quote.stale && quote.price === quotes[symbol]?.price;
      if (quote && (Date.parse(quote.time) >= (Date.parse(quotes[symbol]?.time) || 0) || confirmedPrice)) {
        quotes[symbol] = quote;
      } else if (quotes[symbol]) quotes[symbol] = { ...quotes[symbol], stale: true };
    }
    const goals = evaluateGoals(state.goals, quotes);
    const hits = goals.filter((row, index) => row.hit && row.hit !== state.goals[index].hit);
    if (JSON.stringify(goals) !== JSON.stringify(state.goals)) persist({ ...state, goals });
    const valid = keys.map(symbol => quotes[symbol]).filter(quote => quote && !quote.stale);
    const sources = [...new Set(valid.map(quote => quoteProvider(quote) ?? '腾讯财经'))];
    const newest = valid.map(quote => Date.parse(quote.time)).reduce((max, time) => Math.max(max, time), 0);
    $('quote-status').textContent = newest
      ? `${sources.join(' / ')} · ${valid.length}/${keys.length} 个标的 · 最新 ${stamp(newest)} · 延迟行情`
      : '行情暂不可用。已加载报价显示为缓存。';
    renderPositions();
    renderGoals();
    if (hits.length) notice(`${hits.length} 条投资目标触发，见「目标」。`);
    else if (showStatus) notice(newest ? '已检查持仓和投资目标。' : '暂无可用行情。', !newest);
  } catch (error) { notice(error.message, true); }
  finally {
    fetchingQuotes = false;
    buttons.forEach(button => { button.disabled = false; });
    if (key !== storageKey || holder !== holderId) void refreshQuotes();
  }
}
function svgNode(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function valuationPoints(history, column, start, span) {
  let points = history;
  if (history.length > 480) {
    // Keep both extremes in each group so brief highs and lows are still visible.
    const size = Math.ceil(history.length / 240);
    points = [history[0]];
    for (let from = 1; from < history.length - 1; from += size) {
      let low = from;
      let high = from;
      for (let i = from + 1; i < Math.min(from + size, history.length - 1); i++) {
        if (history[i][column] < history[low][column]) low = i;
        if (history[i][column] > history[high][column]) high = i;
      }
      points.push(history[Math.min(low, high)]);
      if (low !== high) points.push(history[Math.max(low, high)]);
    }
    points.push(history.at(-1));
  }
  return points.map(point => {
    const x = 240 * (Date.parse(point[0]) - start) / span;
    return x.toFixed(1) + ',' + (100 - point[column]).toFixed(2);
  }).join(' ');
}

const hasFullValuation = point => Number.isFinite(point?.[3]) && Number.isFinite(point?.[4]);
const valuationMultiple = value => Number.isFinite(value) ? fmt.format(value) : '—';

let hideValuationTooltip;
function addValuationTooltip(plot, chart, latest) {
  const cursor = svgNode('g', { class: 'valuation-cursor', hidden: '', 'aria-hidden': 'true' });
  const guide = svgNode('line', { class: 'valuation-guide', y1: 0, y2: 100 });
  const peMarker = svgNode('circle', { class: 'valuation-marker pe', r: 4 });
  const pbMarker = svgNode('circle', { class: 'valuation-marker pb', r: 4 });
  cursor.append(guide, peMarker, pbMarker);
  chart.append(cursor);

  const tooltip = el('div', 'valuation-tooltip');
  tooltip.hidden = true;
  tooltip.setAttribute('role', 'status');
  const day = el('time');
  const values = el('div', 'valuation-tooltip-values');
  const peValue = el('span', 'valuation-tooltip-multiple');
  const pbValue = el('span', 'valuation-tooltip-multiple');
  const pe = el('span', 'pe');
  const pb = el('span', 'pb');
  values.append(el('span', 'valuation-tooltip-label', 'PE'), peValue, pe,
    el('span', 'valuation-tooltip-label', 'PB'), pbValue, pb);
  tooltip.append(day, values);
  plot.append(tooltip);

  let series;
  let selected = -1;
  function hide() {
    selected = -1;
    tooltip.hidden = true;
    cursor.setAttribute('hidden', '');
    if (hideValuationTooltip === hide) hideValuationTooltip = undefined;
  }

  function show(index) {
    if (index === selected) return;
    if (hideValuationTooltip !== hide) hideValuationTooltip?.();
    hideValuationTooltip = hide;
    selected = index;
    const { history, peColumn, start, span } = series;
    const end = history.length - 1;
    const point = history[index];
    const fraction = (Date.parse(point[0]) - start) / span;
    const x = 240 * fraction;
    const bounds = chart.getBoundingClientRect();
    const left = bounds.left - plot.getBoundingClientRect().left + bounds.width * fraction;
    tooltip.style.setProperty('--valuation-tooltip-x', left + 'px');
    day.dateTime = point[0];
    day.textContent = point[0];
    const priceEarnings = point[5] ?? (index === end ? latest.pe : null);
    const priceBook = point[6] ?? (index === end ? latest.pb : null);
    peValue.textContent = Number.isFinite(priceEarnings) ? valuationMultiple(priceEarnings) + ' 倍' : '—';
    pbValue.textContent = Number.isFinite(priceBook) ? valuationMultiple(priceBook) + ' 倍' : '—';
    pe.textContent = pct(point[peColumn]);
    pb.textContent = pct(point[peColumn + 1]);
    guide.setAttribute('x1', x);
    guide.setAttribute('x2', x);
    peMarker.setAttribute('cx', x);
    peMarker.setAttribute('cy', 100 - point[peColumn]);
    pbMarker.setAttribute('cx', x);
    pbMarker.setAttribute('cy', 100 - point[peColumn + 1]);
    cursor.removeAttribute('hidden');
    tooltip.hidden = false;
  }

  function pointAt(clientX) {
    const { history, start, span } = series;
    const { left, width } = chart.getBoundingClientRect();
    const stamp = start + Math.min(1, Math.max(0, (clientX - left) / width)) * span;
    let low = 0;
    let high = history.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (Date.parse(history[middle][0]) < stamp) low = middle + 1;
      else high = middle;
    }
    if (low > 0 && stamp - Date.parse(history[low - 1][0]) <= Date.parse(history[low][0]) - stamp) low--;
    show(low);
  }

  chart.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch') pointAt(event.clientX);
  });
  chart.addEventListener('click', event => pointAt(event.clientX));
  plot.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'touch') hide();
  });
  chart.addEventListener('focus', () => {
    if (selected < 0 && chart.matches(':focus-visible')) show(series.history.length - 1);
  });
  chart.addEventListener('blur', hide);
  chart.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const end = series.history.length - 1;
    const index = selected < 0 ? end : selected;
    switch (event.key) {
      case 'ArrowLeft': show(Math.max(0, index - 1)); break;
      case 'ArrowRight': show(Math.min(end, index + 1)); break;
      case 'Home': show(0); break;
      case 'End': show(end); break;
      default: return;
    }
    event.preventDefault();
  });
  return next => {
    hide();
    series = next;
  };
}

function valuationCard(row, closeDay) {
  const card = el('article', 'valuation-card');
  const header = el('header');
  header.append(el('h3', '', row.name), el('span', 'valuation-code', row.code));
  const date = (value, label = value) => {
    const node = el('time', '', label);
    node.dateTime = value;
    return node;
  };
  const details = el('p', 'valuation-date');
  details.append(el('span', '', '收盘 ' + row.close.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })),
    date(row.date));
  const last = row.history.at(-1);
  const canCompare = hasFullValuation(last);
  const metrics = el('table', 'valuation-metrics');
  metrics.setAttribute('aria-label', row.name + ' PE、PB 倍数与分位对比');
  const columns = metrics.createTHead().insertRow();
  const multipleHeader = el('th', 'valuation-metric-label', '倍数');
  multipleHeader.scope = 'col';
  columns.append(multipleHeader);
  for (const title of ['近 10 年', '全部历史']) {
    const cell = el('th', '', title);
    cell.scope = 'col';
    columns.append(cell);
  }
  const metricRows = metrics.createTBody();
  const chart = svgNode('svg', { viewBox: '0 0 240 100', preserveAspectRatio: 'none', role: 'img', tabindex: 0 });
  for (const y of [0, 25, 50, 75, 100]) {
    chart.append(svgNode('line', { x1: 0, x2: 240, y1: y, y2: y, class: 'valuation-gridline' }));
  }
  const difference = el('p', 'valuation-difference');
  difference.append(el('span', '', '全历史差值（百分点）'));
  for (const [key, title, tenYearColumn] of [['pe', 'PE', 1], ['pb', 'PB', 2]]) {
    const fullColumn = tenYearColumn + 2;
    const metric = metricRows.insertRow();
    metric.className = key;
    const label = el('th');
    label.scope = 'row';
    const value = el('div', 'valuation-metric-value');
    value.append(el('span', 'valuation-series-label', title), el('strong', '', valuationMultiple(row[key])));
    label.append(value);
    metric.append(label, el('td', '', pct(last[tenYearColumn])), el('td', '', pct(last[fullColumn])));
    if (canCompare) {
      const delta = Math.round((last[fullColumn] - last[tenYearColumn]) * 100) / 100;
      const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
      difference.append(el('strong', '', title + ' ' + sign + fmt.format(Math.abs(delta))));
    }
  }
  const area = svgNode('polygon', { class: 'valuation-area pe' });
  const pe = svgNode('polyline', { class: 'valuation-line pe' });
  const pb = svgNode('polyline', { class: 'valuation-line pb' });
  chart.append(area, pe, pb);
  const axis = el('div', 'valuation-axis');
  axis.setAttribute('aria-hidden', 'true');
  axis.append(...['100%', '50%', '0%'].map(value => el('span', '', value)));
  const plot = el('div', 'valuation-plot');
  plot.append(axis, chart);
  const updateTooltip = addValuationTooltip(plot, chart, row);
  const times = el('p', 'valuation-times');
  const month = value => value.slice(0, 7).replace('-', '.');
  const from = el('time');
  const to = date(last[0], month(last[0]));
  to.title = to.dateTime;
  times.append(from, to);
  card.append(header, details);
  if (closeDay > row.date) {
    card.append(el('p', 'valuation-waiting', '待更新 ' + closeDay.slice(5) + ' 估值'));
  }
  card.append(metrics);
  if (canCompare) card.append(difference);
  card.append(plot, times);
  const curves = new Map();
  let fullHistory;
  let active;
  function update(years, fullBasis) {
    const key = years + ':' + fullBasis;
    if (key === active) return;
    let series = curves.get(key);
    if (!series) {
      let history = fullBasis ? (fullHistory ??= row.history.filter(hasFullValuation)) : row.history;
      if (years) {
        const cutoff = new Date(row.date);
        const month = cutoff.getUTCMonth();
        cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
        if (cutoff.getUTCMonth() !== month) cutoff.setUTCDate(0);
        const startDay = cutoff.toISOString().slice(0, 10);
        history = history.slice(history.findIndex(([day]) => day >= startDay));
      }
      const start = Date.parse(history[0][0]);
      const span = Math.max(1, Date.parse(history.at(-1)[0]) - start);
      const peColumn = fullBasis ? 3 : 1;
      series = { history, start, span, peColumn,
        pePoints: valuationPoints(history, peColumn, start, span),
        pbPoints: valuationPoints(history, peColumn + 1, start, span),
      };
    }
    curves.delete(key);
    if (curves.size >= 4) curves.delete(curves.keys().next().value);
    curves.set(key, series);
    active = key;
    const first = series.history[0][0];
    from.dateTime = from.title = first;
    from.textContent = month(first);
    const basis = fullBasis ? '全部历史' : '近 10 年';
    chart.setAttribute('aria-label', row.name + '市盈率和市净率分位走势，' + basis + '口径，' + first +
      ' 至 ' + last[0] + '，纵轴 0% 至 100%，左右方向键查看交易日');
    area.setAttribute('points', '0,100 ' + series.pePoints + ' 240,100');
    pe.setAttribute('points', series.pePoints);
    pb.setAttribute('points', series.pbPoints);
    updateTooltip(series);
  }
  return { card, update };
}

let valuationLoading = false;
let valuationLoadedAt = 0;
let valuationPayload;
let valuationETag;
let valuationCards = [];
function updateValuationCharts() {
  const years = Number($('valuation-range').value) || 0;
  const fullBasis = $('valuation-basis').value === 'all';
  for (const { update } of valuationCards) update(years, fullBasis);
}

function renderValuations() {
  hideValuationTooltip?.();
  const { indices, closeDates = {} } = valuationPayload;
  valuationCards = indices.map(row => valuationCard(row, closeDates[row.code]));
  updateValuationCharts();
  $('index-valuations').replaceChildren(...valuationCards.map(({ card }) => card));
}

async function fetchValuations() {
  try {
    const response = await fetch('/api/investment-market?view=valuations&format=' + valuationEncoding, {
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
      headers: valuationETag ? { 'If-None-Match': valuationETag } : {},
    });
    if (response.status === 304 && valuationPayload) return valuationPayload;
    if (!response.ok) throw Error('线上估值暂不可用');
    const etag = response.headers.get('ETag');
    if (etag && etag === valuationETag) return valuationPayload;
    const payload = unpackValuations(await response.json());
    if (!payload.indices?.length) throw Error('缺少指数估值数据');
    if (valuationPayload && payload.indices.some(row =>
      row.date < valuationPayload.indices.find(saved => saved.code === row.code)?.date)) {
      throw Error('线上估值早于页面已加载的数据');
    }
    valuationETag = etag;
    return payload;
  } catch (error) {
    if (valuationPayload) throw error;
    return { ...await api('./valuations.json'), fallback: true };
  }
}

async function refreshValuations(force = false) {
  if (valuationLoading || (!force && Date.now() - valuationLoadedAt < 120_000)) return;
  valuationLoading = true;
  valuationLoadedAt = Date.now();
  const status = $('valuation-status');
  const retry = $('valuation-retry');
  retry.hidden = true;
  try {
    const payload = await fetchValuations();
    const { indices, closeDates = {}, fallback, source } = payload;
    if (!indices?.length) throw Error('缺少指数估值数据');
    if (payload !== valuationPayload) {
      valuationPayload = payload;
      const basis = $('valuation-basis');
      basis.disabled = !indices.every(row => hasFullValuation(row.history.at(-1)));
      if (basis.disabled) basis.value = '10';
      renderValuations();
    }
    $('valuation-range').disabled = false;
    $('valuation-sources').hidden = false;
    const waiting = indices.filter(row => closeDates[row.code] > row.date).length;
    const message = source === 'closing-file' ? '云端自动更新已暂停，当前显示收盘文件。各指数日期见下方。' :
      fallback ? '估值接口暂不可用，当前显示收盘文件。' :
      waiting ? waiting + ' 只指数的最新收盘估值尚未取得。' : '';
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    retry.hidden = !fallback;
  } catch {
    status.hidden = false;
    status.textContent = valuationPayload ? '刷新失败，当前显示上次加载的数据。' : '收盘估值暂时无法加载。';
    retry.hidden = false;
  } finally {
    valuationLoading = false;
  }
}
function fearGauge(item) {
  const card = el('article', 'fear-card');
  const svg = svgNode('svg', { viewBox: '0 0 120 69', role: 'img', 'aria-label': Number.isFinite(item.score) ? `${item.score} 分` : '暂无分数' });
  // Use the five fg-v2 boundaries so the marker and upstream zone label agree.
  const zones = [[0, 25], [25, 45], [45, 55], [55, 75], [75, 100]];
  zones.forEach(([from, to], index) => svg.append(svgNode('path', {
    d: 'M 12 61 A 48 48 0 0 1 108 61', pathLength: 100,
    'stroke-dasharray': `${to - from - 1} 100`, 'stroke-dashoffset': -from,
    class: `fear-arc fear-arc-${index}`,
  })));
  if (Number.isFinite(item.score)) {
    const angle = Math.PI * (1 - item.score / 100);
    svg.append(svgNode('circle', { cx: 60 + 48 * Math.cos(angle), cy: 61 - 48 * Math.sin(angle), r: 4, class: 'fear-pointer' }));
  }
  const value = svgNode('text', { x: 60, y: 56, 'text-anchor': 'middle', class: 'fear-value' });
  value.textContent = Number.isFinite(item.score) ? fmt.format(item.score) : '—';
  svg.append(value);
  card.append(el('h4', '', item.name), svg, el('p', 'fear-zone', item.zone ?? '暂无数据'));
  card.append(el('p', 'meta', [item.date, item.stale ? '缓存' : null].filter(Boolean).join(' · ')));
  return card;
}
function fearPanel(data) {
  if (!data?.items?.length) return el('p', 'muted', '恐贪快照暂不可用。');
  const panel = el('div');
  const gauges = el('div', 'fear-gauges');
  gauges.append(...data.items.map(fearGauge));
  panel.append(gauges, el('p', 'meta', ['金融工作台', data?.model, '0 偏恐慌 · 100 偏贪婪'].filter(Boolean).join(' · ')));
  return panel;
}
function boardPanel(data, subtitle) {
  const card = el('div', 'board-content');
  if (!data?.items?.length) { card.append(el('p', 'muted', '快照暂不可用。')); return card; }
  card.append(el('p', 'meta', subtitle));
  const list = el('ul', 'board-scores');
  for (const item of data.items) {
    const entry = el('li');
    const bar = el('span', 'board-track');
    const fill = el('span', 'board-fill');
    bar.setAttribute('aria-hidden', 'true');
    fill.style.width = `${item.score ?? 0}%`;
    bar.append(fill);
    entry.append(el('strong', '', item.name), bar,
      el('span', 'board-value', Number.isFinite(item.score) ? fmt.format(item.score) : '—'),
      el('span', 'meta', [item.zone, item.date, item.stale || data.stale ? '缓存' : null].filter(Boolean).join(' · ') ||
        (Number.isFinite(item.score) ? '日期未提供' : '暂无快照')));
    list.append(entry);
  }
  card.append(list);
  return card;
}
async function refreshSentimentSection(section, id, render, force) {
  if (loadingSentiment.has(section) || (!force && loadedSentiment.has(section))) return;
  loadingSentiment.add(section);
  const panel = $(id);
  try {
    const result = await api('/api/investment-market?view=sentiment&section=' + section);
    const data = result[section];
    if (!data?.items?.some(item => Number.isFinite(item.score))) throw Error('情绪快照暂不可用');
    panel.replaceChildren(render(data));
    loadedSentiment.add(section);
  } catch {
    const loaded = loadedSentiment.has(section);
    const warning = el('p', 'muted snapshot-error', loaded ? '刷新失败，当前显示上次快照。' : '快照暂不可用，可稍后刷新。');
    panel.querySelector('.snapshot-error')?.remove();
    if (loaded) panel.prepend(warning);
    else panel.replaceChildren(warning);
  } finally {
    loadingSentiment.delete(section);
  }
}

const themeHeatDetails = $('theme-heat').closest('details');
function refreshThemeHeat(force = false) {
  if (themeHeatDetails.open) void refreshSentimentSection('crowding', 'theme-heat',
    data => boardPanel(data, '金融工作台 · 同花顺主题热度'), force);
}

async function refreshSnapshot(force = false) {
  if (loadingSnapshot || (!force && loadedSentiment.has('fear') && loadedSentiment.has('industry'))) return;
  loadingSnapshot = true;
  snapshotButtons.forEach(button => { button.disabled = true; });
  try {
    await Promise.all([
      refreshSentimentSection('fear', 'fear-index', fearPanel, force),
      refreshSentimentSection('industry', 'industry-fear',
        data => boardPanel(data, 'TMT（电子、通信、计算机、传媒）及其他大行业 · 恐贪分'), force),
    ]);
  } finally {
    loadingSnapshot = false;
    snapshotButtons.forEach(button => { button.disabled = false; });
  }
}
let crowdingSnapshot = null;
let crowdingLoadedAt = 0;
const crowdingView = { sector: 'tmt', compare: '', comparing: false, months: 12 };
const crowdingPeriods = [[1, '1 月'], [3, '3 月'], [6, '半年'], [12, '1 年'], [24, '2 年']];
let crowdingChartObserver;

function crowdingPeriod(history, months) {
  const end = history.at(-1)?.date;
  if (!end) return [];
  const [year, month, day] = end.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month - months, 0)).getUTCDate();
  const start = new Date(Date.UTC(year, month - months - 1, Math.min(day, lastDay))).toISOString().slice(0, 10);
  return history.filter(row => row.date >= start);
}

function drawCrowdingPlot(plot, summary, days, series, preserveDate = false) {
  const points = days.flatMap(day => series.map(({ id }) => day.shares[id])).filter(Number.isFinite);
  plot.tabIndex = points.length ? 0 : -1;
  plot.onkeydown = null;
  if (!points.length) {
    plot.replaceChildren(el('p', 'meta crowding-empty', '这个周期暂无成交占比数据。'));
    summary.replaceChildren();
    return;
  }

  const width = plot.clientWidth || 320;
  const height = width < 480 ? 206 : 264;
  const left = 47, right = width - 13, top = 13, bottom = height - 28;
  const low = Math.min(...points), high = Math.max(...points);
  const pad = Math.max((high - low) * 0.12, 0.05);
  const lower = Math.max(0, low - pad);
  const upper = high + pad;
  const order = 10 ** Math.floor(Math.log10((upper - lower) / 3));
  const step = [1, 2, 2.5, 5, 10].map(tick => tick * order).find(tick => tick >= (upper - lower) / 3);
  const min = Math.floor(lower / step) * step;
  const max = Math.ceil(upper / step) * step;
  const x = index => left + (right - left) * index / Math.max(days.length - 1, 1);
  const y = value => bottom - (bottom - top) * (value - min) / (max - min);
  const primaryId = series[0].id;
  const reference = days.findLast(day => Number.isFinite(day.shares[primaryId]));
  const svg = svgNode('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img',
    'aria-label': series.map(row => row.name).join('与') + '的成交占比趋势，纵轴为百分比' +
      (reference ? `，${series[0].name}最新参考线为 ${reference.date} 的 ${pct(reference.shares[primaryId])}` : '') });
  const label = (x, y, value, anchor) => {
    const node = svgNode('text', { x, y, 'text-anchor': anchor, class: 'crowding-chart-label' });
    node.textContent = value;
    svg.append(node);
    return node;
  };
  for (let index = 0; index <= Math.round((max - min) / step); index++) {
    const value = min + index * step;
    svg.append(svgNode('line', { x1: left, x2: right, y1: y(value), y2: y(value), class: 'crowding-gridline' }));
    label(left - 6, y(value) + 4, pct(value), 'end');
  }
  const tickCount = Math.min(days.length, width < 480 ? 3 : 5);
  const datesCrossYears = days[0].date.slice(0, 4) !== days.at(-1).date.slice(0, 4);
  for (let tick = 0; tick < tickCount; tick++) {
    const index = Math.round(tick * (days.length - 1) / Math.max(tickCount - 1, 1));
    const fullDate = days[index].date;
    label(x(index), height - 8, datesCrossYears ? fullDate.slice(2) : fullDate.slice(5),
      tick === 0 ? 'start' : tick === tickCount - 1 ? 'end' : 'middle');
  }
  const cursor = svgNode('line', { y1: top, y2: bottom, class: 'crowding-cursor' });
  svg.append(cursor);
  const dots = series.map(({ id }, line) => {
    let path = '';
    let connected = false;
    const isolated = [];
    days.forEach((day, i) => {
      const value = day.shares[id];
      if (!Number.isFinite(value)) { connected = false; return; }
      if (!connected && !Number.isFinite(days[i + 1]?.shares[id])) isolated.push([x(i), y(value)]);
      path += `${connected ? 'L' : 'M'} ${x(i)} ${y(value)} `;
      connected = true;
    });
    svg.append(svgNode('path', { d: path, class: `crowding-line line-${line}` }));
    isolated.forEach(([cx, cy]) => svg.append(svgNode('circle', { cx, cy, r: 2.5, class: `crowding-dot line-${line}` })));
    return svgNode('circle', { r: 4, class: `crowding-dot line-${line}` });
  });
  if (reference) {
    const value = reference.shares[primaryId];
    const level = y(value);
    svg.append(svgNode('line', { x1: left, x2: right, y1: level, y2: level, class: 'crowding-reference' }));
    label(right - 4, level - 6 < top ? level + 14 : level - 6, '最新 ' + pct(value), 'end')
      .classList.add('crowding-reference-label');
  }
  svg.append(...dots);

  let current = -1;
  function show(index) {
    if (current === index) return;
    current = index;
    const day = days[index];
    const px = x(index);
    cursor.setAttribute('x1', px);
    cursor.setAttribute('x2', px);
    const values = series.map(({ id, name }, i) => {
      const value = day.shares[id];
      dots[i].style.display = Number.isFinite(value) ? '' : 'none';
      if (Number.isFinite(value)) {
        dots[i].setAttribute('cx', px);
        dots[i].setAttribute('cy', y(value));
      }
      const chip = el('span', `crowding-series line-${i}`);
      chip.append(name + ' ', el('strong', '', pct(value)));
      return chip;
    });
    summary.replaceChildren(el('time', '', day.date), ...values);
    summary.querySelector('time').dateTime = day.date;
  }
  function pointAt(event) {
    summary.setAttribute('aria-live', 'off');
    const box = svg.getBoundingClientRect();
    const px = (event.clientX - box.left) / box.width * width;
    const index = Math.round((px - left) / (right - left) * (days.length - 1));
    show(Math.max(0, Math.min(days.length - 1, index)));
  }
  svg.addEventListener('pointermove', event => { if (event.pointerType !== 'touch') pointAt(event); });
  svg.addEventListener('pointerdown', pointAt);
  plot.onkeydown = event => {
    const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: days.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    summary.setAttribute('aria-live', 'polite');
    show(Math.max(0, Math.min(days.length - 1, next)));
  };
  plot.replaceChildren(svg);
  const selectedDate = preserveDate ? summary.querySelector('time')?.dateTime : null;
  const index = days.findIndex(day => day.date === selectedDate);
  show(index >= 0 ? index : days.length - 1);
}

function crowdingChart(data, labels) {
  const figure = el('section', 'crowding-trend');
  figure.setAttribute('aria-labelledby', 'crowding-trend-title');
  const title = el('h4');
  title.id = 'crowding-trend-title';
  const controls = el('div', 'crowding-controls');
  const periods = el('div', 'crowding-periods');
  periods.setAttribute('role', 'group');
  periods.setAttribute('aria-label', '趋势周期');
  const summary = el('output', 'crowding-readout');
  summary.setAttribute('aria-live', 'off');
  const plot = el('div', 'crowding-plot');
  plot.setAttribute('role', 'group');
  plot.setAttribute('aria-label', '成交占比曲线，左右方向键可查看相邻交易日');
  const coverage = el('p', 'meta crowding-coverage');
  const compareToggle = el('button', 'crowding-add');
  compareToggle.type = 'button';
  compareToggle.setAttribute('aria-controls', 'crowding-overlay-control');
  const select = (text, id, allowEmpty) => {
    const label = el('label', 'crowding-picker');
    const input = el('select');
    input.id = id;
    if (allowEmpty) options(input, [['', '选择要叠加的板块']]);
    for (const group of data.groups) {
      const section = el('optgroup');
      section.label = group.name;
      options(section, group.directions.map(({ id, name }) => [id, name]));
      input.append(section);
    }
    label.append(el('span', '', text), input);
    return { label, input };
  };
  const main = select('查看板块', 'crowding-sector');
  const compare = select('叠加板块', 'crowding-overlay', true);
  compare.label.id = 'crowding-overlay-control';
  const buttons = crowdingPeriods.map(([months, name]) => {
    const button = el('button', '', name);
    button.type = 'button';
    button.addEventListener('click', () => { crowdingView.months = months; update(); });
    periods.append(button);
    return [button, months];
  });
  let days, series;
  function update() {
    const { sector, comparing, months } = crowdingView;
    if (sector === crowdingView.compare) crowdingView.compare = '';
    main.input.value = sector;
    compare.input.value = crowdingView.compare;
    for (const option of compare.input.options) option.disabled = option.value === sector;
    compare.label.hidden = !comparing;
    compareToggle.textContent = comparing ? '取消叠加' : '＋ 叠加对比';
    compareToggle.setAttribute('aria-expanded', String(comparing));
    for (const [button, period] of buttons) button.setAttribute('aria-pressed', String(period === months));
    title.textContent = `${labels.get(sector)} · 成交占比趋势`;
    days = crowdingPeriod(data.history, months);
    const ids = [sector, crowdingView.compare].filter(Boolean);
    series = ids.map(id => ({ id, name: labels.get(id) }));
    const valid = days.filter(day => Number.isFinite(day.shares[sector]));
    coverage.textContent = valid.length
      ? `${valid[0].date} 至 ${valid.at(-1).date} · ${valid.length} 个交易日有数据`
      : '';
    for (const button of $('crowding').querySelectorAll('[data-crowding-sector]')) {
      if (button.dataset.crowdingSector === sector) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    drawCrowdingPlot(plot, summary, days, series);
  }
  main.input.addEventListener('change', () => { crowdingView.sector = main.input.value; update(); });
  compare.input.addEventListener('change', () => { crowdingView.compare = compare.input.value; update(); });
  compareToggle.addEventListener('click', () => {
    crowdingView.comparing = !crowdingView.comparing;
    if (!crowdingView.comparing) crowdingView.compare = '';
    update();
    if (crowdingView.comparing) compare.input.focus();
  });
  const header = el('div', 'crowding-trend-head');
  header.append(title, compareToggle);
  controls.append(main.label, periods, compare.label);
  figure.append(header, controls, summary, plot, coverage);
  return {
    figure,
    mount() {
      update();
      crowdingChartObserver = new ResizeObserver(() => drawCrowdingPlot(plot, summary, days, series, true));
      crowdingChartObserver.observe(plot);
    },
    selectSector(id) {
      crowdingView.sector = id;
      update();
      main.input.focus({ preventScroll: true });
      figure.scrollIntoView({ block: 'start' });
    },
  };
}
function renderCrowding(data) {
  const status = data.status === 'waiting' ? '尚无当日快照 · ' : '';
  const incomplete = Object.values(data.items).some(item => item.share === null) ? ' · 部分指数待更新' : '';
  $('crowding-status').textContent = data.date
    ? `${status}交易日 ${data.date} · 日终数据${incomplete}` : '日终数据暂不可用，可稍后刷新。';
  const root = $('crowding');
  crowdingChartObserver?.disconnect();
  if (!data.date) { root.replaceChildren(); return; }
  const labels = new Map(data.groups.flatMap(group => group.directions.map(row => [row.id, row.name])));
  const trend = crowdingChart(data, labels);
  const table = el('table', 'crowding-table');
  table.setAttribute('aria-label', '各方向成交额占比、近五日变化及历史分位');
  const heading = table.createTHead().insertRow();
  for (const title of ['板块方向', '成交占比', '近 5 日变化', '120 日分位']) {
    const cell = el('th', '', title);
    cell.scope = 'col';
    heading.append(cell);
  }
  for (const group of data.groups) {
    const body = table.createTBody();
    const cell = el('th', 'crowding-group', group.name);
    cell.scope = 'rowgroup';
    cell.colSpan = 4;
    body.insertRow().append(cell);
    for (const row of group.directions) {
      const { share, change5, percentile } = data.items[row.id];
      const tr = body.insertRow();
      const name = el('th');
      name.scope = 'row';
      const link = el('button', 'crowding-sector-link', row.name);
      link.type = 'button';
      link.dataset.crowdingSector = row.id;
      link.addEventListener('click', () => trend.selectSector(row.id));
      name.append(link, el('span', 'meta', row.basis));
      const delta = change5 === null ? '—' : `${change5 > 0 ? '+' : ''}${fmt.format(change5)}`;
      const change = el('td', change5 > 0 ? 'positive' : change5 < 0 ? 'negative' : '', delta);
      tr.append(name, el('td', '', pct(share)), change, el('td', '', pct(percentile)));
    }
  }
  const method = el('p', 'meta crowding-method',
    '行业数据来自申万宏源研究，中证指数行情由东方财富提供。成交占比统一以申万 A 指成交额为基准，用于观察相对成交活跃度。近 5 日变化单位为百分点。分位越高，表示占比在该方向过去 120 个交易日中越靠前。方向之间可能重叠。');
  const source = el('a', 'text-link', '申万指数原始行情 ↗');
  source.href = data.sourceUrl;
  source.target = '_blank';
  source.rel = 'noopener';
  method.append(' ', source);
  const list = el('section', 'crowding-overview');
  list.append(el('h4', '', '板块一览'), table);
  root.replaceChildren(trend.figure, list, method);
  trend.mount();
}
async function refreshCrowding(force = false) {
  const button = $('refresh-crowding');
  if (button.disabled || (!force && Date.now() - crowdingLoadedAt < 300_000)) return;
  button.disabled = true;
  try {
    crowdingSnapshot = await api('/api/investment-market?view=crowding&history=long');
    crowdingLoadedAt = Date.now();
    renderCrowding(crowdingSnapshot);
  } catch {
    $('crowding-status').textContent = crowdingSnapshot?.date
      ? `刷新失败 · 当前显示 ${crowdingSnapshot.date} 的快照。` : '日终数据暂不可用，可稍后刷新。';
  } finally {
    button.disabled = false;
  }
}

function tradeFields() {
  const type = $('trade-type').value;
  const stock = !['deposit', 'withdrawal'].includes(type);
  const choices = buckets.slice(1);
  if (['sell', 'dividend', 'adjustment'].includes(type) && replay(state.trades, holderId).positions.some(row => row.bucket === legacyBucket)) {
    choices.push(legacyBucket);
  }
  options(field($('trade-form'), 'bucket'), choices.map(bucket => [bucket, bucketName(bucket)]));
  const pricing = ['opening', 'buy', 'sell'].includes(type);
  const visibleFields = [
    ...(stock ? ['bucket', 'symbol'] : []), ...(pricing || type === 'adjustment' ? ['qty'] : []),
    ...(pricing ? ['price', 'fee'] : ['deposit', 'withdrawal', 'dividend'].includes(type) ? ['amount'] : []),
  ];
  for (const label of document.querySelectorAll('[data-trade-field]')) {
    const input = label.querySelector('input, select');
    const key = label.dataset.tradeField;
    label.hidden = !visibleFields.includes(key);
    input.disabled = label.hidden;
    input.required = !label.hidden && key !== 'fee';
  }
  field($('trade-form'), 'qty').min = type === 'adjustment' ? '-100000000' : '1';
  $('qty-label').textContent = type === 'adjustment' ? '调整股数（增加为正）' : '股数 / 份额';
  $('trade-hint').textContent = type === 'opening' ? '用于补录已有持仓，账本现金另行录入。' : '';
}
function goalFields() {
  const form = $('goal-form');
  const kind = selectedGoalType;
  const target = field(form, 'target').value;
  const custom = ['security', 'index'].includes(target);
  const when = field(form, 'when').value;
  const metric = field(form, 'metric');
  const extra = kind === 'point' && custom ? 'point-custom' : kind === 'time' ? (when === 'after' ? 'time-after' : 'time-date') : '';
  for (const label of form.querySelectorAll('[data-goal-field]')) {
    const input = label.querySelector('input, select');
    label.hidden = ![kind, extra].includes(label.dataset.goalField);
    input.disabled = label.hidden;
    input.required = !label.hidden;
  }
  $('goal-form-title').textContent = { point: '新增点位目标', time: '新增时间提醒', plan: '新增期限计划' }[kind];
  field(form, 'symbol').placeholder = target === 'index' ? '例 000001.SH' : '例 300502.SZ';
  const metricOptions = target === 'security' ? Object.entries(metrics)
    : target === 'index' ? Object.entries(metrics).filter(([key]) => key === 'price' || key === 'changePct')
      : [['price', '价格 / 点位']];
  options(metric, metricOptions);
  const unit = marketTargets.find(([symbol]) => symbol === target)?.[2];
  $('goal-threshold-label').textContent = unit ? `目标值（${unit}）` : '目标值';
  goalPushFields();
}

function goalPushFields() {
  const choice = $('goal-push-choice');
  const hint = $('goal-form-hint');
  choice.hidden = remindersPaused || selectedGoalType === 'plan';
  field($('goal-form'), 'remind').disabled = choice.hidden || !cloud?.canEnable;
  hint.hidden = choice.hidden;
  hint.textContent = cloud?.canEnable
    ? (selectedGoalType === 'time' ? '同步后按北京时间检查，达到设定时间推送一次。' : '同步后定时检查行情，首次满足条件时推送。')
    : (cloud ? '当前账号的微信推加不可用，可先保存为站内目标。' : '登录已绑定微信推加的账号即可开启推送。');
}
function bindForm(form, submit) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    try { submit(event.currentTarget); }
    catch (error) { notice(error.message, true); }
  });
}
function saveAllocation(allocation) {
  persist(holderId === SELF ? { ...state, allocation } : {
    ...state, holders: state.holders.map(holder => holder.id === holderId ? { ...holder, allocation } : holder),
  });
  renderAllocationEditor();
  render();
}
bindForm($('allocation-form'), form => {
  const input = readForm(form);
  saveAllocation(buckets.map((_, index) => ({ name: input[`name-${index}`], target: input[`target-${index}`] })));
  notice('仓位设置已保存。');
});
bindForm($('reserve-form'), form => {
  const { destination, points } = readForm(form);
  saveAllocation(assignReserve(allocationForHolder(), destination, points));
  field(form, 'points').value = '';
  $('reserve-editor').open = false;
  notice('未分配比例已划入所选仓位。');
});
bindForm($('trade-form'), form => {
  persist({ ...state, trades: [...state.trades, { ...readForm(form), id: uuid(), holderId }] });
  render();
  form.reset();
  field(form, 'date').value = chinaDay();
  tradeFields();
  notice(cloud ? '已保存，云端同步状态见上方。' : '已保存到本机账本。');
  void refreshQuotes();
});
bindForm($('goal-form'), form => {
  const input = readForm(form);
  const row = { id: uuid(), title: input.title, horizon: input.horizon, note: input.note };
  if (selectedGoalType === 'time') {
    const date = input.when === 'after' ? periodDate(chinaDay(), input.length, input.period) : input.dueDate;
    row.dueAt = date + 'T' + input.dueTime + '+08:00';
    if (!(Date.parse(row.dueAt) > Date.now())) throw Error('请选择将来的提醒时间。');
    row.remind = Boolean(input.remind);
  } else if (selectedGoalType === 'point') {
    const symbol = input.symbol || input.target;
    Object.assign(row, { symbol, index: input.target !== 'security' && !Object.hasOwn(macroTargets, symbol),
      metric: input.metric, operator: input.operator, threshold: input.threshold, remind: Boolean(input.remind) });
  }
  persist({ ...state, goals: [...state.goals, row] });
  renderGoals();
  form.reset();
  field(form, 'dueDate').value = chinaDay();
  goalFields();
  notice(row.remind ? '目标已保存，同步后启用微信推加。' : '目标已保存。');
  if (row.symbol) void refreshQuotes();
});
for (const [panelId, kinds] of Object.entries(directionGroups)) {
  const editor = $('research-editor').content.cloneNode(true);
  const form = editor.querySelector('form');
  const tab = $(`tab-${panelId}`).textContent;
  editor.querySelector('summary').textContent = `新增${tab}观察`;
  options(field(form, 'kind'), kinds.map(kind => [kind, kind]));
  bindForm(form, () => {
    persist({ ...state, research: [...state.research, { ...readForm(form), id: uuid() }] });
    renderResearch();
    form.reset();
    field(form, 'date').value = chinaDay();
    notice(cloud ? '已保存，云端同步状态见上方。' : '已保存到本机账本。');
  });
  $(panelId === 'fundamentals' ? 'fundamental-notes' : panelId === 'technical' ? 'technical-notes' : panelId).append(editor);
}

function bindTabs(list, onSelect) {
  const tabs = [...list.children];
  const select = active => {
    for (const tab of tabs) {
      const selected = active === tab;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $(tab.getAttribute('aria-controls')).hidden = !selected;
    }
    onSelect(active.getAttribute('aria-controls'));
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', event => {
      let target;
      switch (event.key) {
        case 'ArrowRight': target = (index + 1) % tabs.length; break;
        case 'ArrowLeft': target = (index + tabs.length - 1) % tabs.length; break;
        case 'Home': target = 0; break;
        case 'End': target = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      const active = tabs[target];
      select(active);
      active.focus();
    });
    tab.disabled = false;
  });
  return select;
}

let etfFlowLoading = false;
let etfFlowLoadedAt = 0;
async function refreshEtfFlow() {
  if (etfFlowLoading || Date.now() - etfFlowLoadedAt < 300_000) return;
  etfFlowLoading = true;
  const files = '/tools/national-team-etf/data/';
  const status = $('etf-flow-status');
  const root = $('etf-flow');
  try {
    const [formal, provisional] = await Promise.allSettled([
      api(files + 'latest.json'), api(files + 'postclose/latest.json'),
    ]);
    const verified = formal.value;
    const pending = provisional.value;
    const cards = [];
    const metric = (label, value, caption, tone = '') => {
      const card = el('article', 'flow-metric');
      card.append(el('h4', '', label), el('strong', tone, value), el('p', 'meta', caption));
      return card;
    };
    const amount = (label, value, caption) => metric(label,
      Number.isFinite(value) ? (value > 0 ? '+' : '') + fmt.format(value) + ' 亿' : '待完整披露',
      caption, difference(value));
    if (pending?.business_date && (!verified || pending.business_date > verified.business_date)) {
      const rows = pending.official;
      const values = el('div', 'flow-metrics');
      const caption = pending.business_date + ' · 盘后待复核';
      if (rows?.complete) values.append(amount('盘后估算 · 核心15只', rows.net_yi, caption));
      else if (rows?.sse?.complete) values.append(amount('盘后初值 · 沪市小计', rows.sse.net_yi, caption + ' · 深市待披露'));
      else if (rows?.szse?.complete) values.append(amount('盘后初值 · 深市小计', rows.szse.net_yi, caption + ' · 沪市待披露'));
      if (values.childElementCount) cards.push(values);
    }
    if (verified?.business_date) {
      const values = el('div', 'flow-metrics');
      const { latest, w5, inventory } = verified;
      if (inventory) {
        const levels = el('div', 'flow-metrics flow-inventory');
        const standard = inventory.latest;
        const official = inventory.official_correction?.latest;
        const levelCard = (label, value, caption) => metric(label,
          Number.isFinite(value) ? fmt.format(value) + ' 份' : '待完整披露', caption);
        levels.append(
          levelCard('标准刻度', inventory.complete && standard?.complete && standard.date === verified.business_date ? standard.total_units : null,
            ['换手率反推', standard?.date].filter(Boolean).join(' · ')),
          levelCard('正式修正刻度', official?.complete ? official.units : null,
            ['交易所披露', official?.date, official ? `${official.valid_members}/${official.expected_members} 只` : '待核对'].filter(Boolean).join(' · ')),
        );
        cards.push(levels);
      }
      values.append(
        amount('正式份额 · 当日', latest?.complete ? latest.net_estimate : null,
          `${verified.business_date} · 覆盖 ${latest?.valid_members ?? 0}/${latest?.expected_members ?? 15}`),
        amount('正式份额 · 近5日', w5?.complete ? w5.net_estimate : null, `截至 ${verified.business_date}`),
      );
      if (latest?.complete) {
        values.append(metric('当日份额分布', `${latest.inflow_count} 增 · ${latest.outflow_count} 减`, '核心15只 ETF'));
      }
      cards.push(values);
    }
    if (!cards.length) throw Error('No ETF snapshot');
    root.replaceChildren(...cards);
    status.hidden = true;
    etfFlowLoadedAt = Date.now();
  } catch {
    status.hidden = false;
    status.textContent = etfFlowLoadedAt ? '刷新失败，显示上次读取的快照。' : '交易所份额快照暂不可用。';
  } finally {
    etfFlowLoading = false;
  }
}

const selectGoalTab = bindTabs($('goal-tabs'), panel => {
  selectedGoalType = panel.slice('goals-'.length);
  goalFields();
  renderGoals();
  if (selectedGoalType === 'point') void refreshQuotes();
});
bindTabs($('technical-tabs'), panel => {
  if (panel === 'technical-crowding') void refreshCrowding();
  if (panel === 'technical-flow') void refreshEtfFlow();
});
bindTabs($('direction-tabs'), panel => {
  if (panel === 'fundamentals') void refreshValuations();
  if (panel === 'emotion') void refreshSnapshot();
  if (panel === 'technical' && !$('technical-crowding').hidden) void refreshCrowding();
  if (panel === 'technical' && !$('technical-flow').hidden) void refreshEtfFlow();
});
const selectTab = bindTabs($('main-tabs'), panel => {
  if (panel === 'goal') void refreshGoalReminders();
  if (panel === 'direction' && !$('fundamentals').hidden) void refreshValuations();
  if (panel === 'direction' && !$('emotion').hidden) void refreshSnapshot();
  if (panel === 'direction' && !$('technical').hidden) {
    if (!$('technical-crowding').hidden) void refreshCrowding();
    if (!$('technical-flow').hidden) void refreshEtfFlow();
  }
});
async function importLinkedData() {
  const match = location.hash.match(/^#add-(goals|ledger)=([a-f0-9]{48})$/);
  if (!match || !storageKey) return;
  const [, kind, token] = match;
  const isLedger = kind === 'ledger';
  const keyAtStart = storageKey;
  const context = cloud;
  try {
    if (context?.task) await context.task;
    if (context !== cloud || location.hash !== match[0]) return;
    if (context && !['synced', 'pending'].includes(context.phase)) throw Error('请先完成云账本同步，再打开导入链接。');
    const response = await fetch(`/api/investment-market?view=${isLedger ? 'ledger-import' : 'goal-template'}`, {
      headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw Error('导入链接无效、过期或服务暂不可用。');
    const data = await response.json();
    if (location.hash !== match[0]) return;
    if (storageKey !== keyAtStart) throw Error('账本已切换，请重新打开导入链接。');
    const source = isLedger ? data.holders?.[0] : null;
    if (isLedger && !source) throw Error('导入文件缺少持有人。');
    const merged = mergeImport(state, data);
    const addedGoals = merged.goals.length - state.goals.length;
    const changed = addedGoals || merged.trades.length !== state.trades.length || merged.holders.length !== state.holders.length;
    if (changed) persist(merged);
    const imported = source && state.holders.find(row => row.id === source.id || row.name === source.name);
    selectTab($(isLedger ? 'tab-position' : 'tab-goal'));
    if (!isLedger) selectGoalTab($('tab-goals-point'));
    if (imported && imported.id !== holderId) selectHolder(imported.id);
    else if (changed) { renderLedger(); void refreshQuotes(); }
    history.replaceState(null, '', location.pathname + location.search);
    notice(isLedger ? (changed ? '持仓、现金与目标已合并到当前账本。' : '这些记录已存在。') :
      (addedGoals ? `已添加 ${addedGoals} 个投资目标。` : '这些目标已存在。'));
  } catch (error) { notice(error.message, true); }
}
function showDataPanel(open) {
  $('data-panel').hidden = !open;
  $('data-toggle').setAttribute('aria-expanded', String(open));
}
$('data-toggle').addEventListener('click', () => showDataPanel($('data-panel').hidden));
$('login-form').addEventListener('submit', accountAction(async event => {
  const form = event.currentTarget;
  const data = await api('/api/grid/auth', 'POST', { action: 'login', ...readForm(form) });
  form.reset();
  notice('');
  await account(data.user);
}));
$('logout').addEventListener('click', accountAction(async () => {
  await api('/api/grid/auth', 'POST', { action: 'logout' });
  account(null);
  notice('已切回未登录的本机账本。');
}));
$('sync-now').addEventListener('click', () => syncCloud(cloud));
$('sync-retry').addEventListener('click', () => cloud ? syncCloud(cloud) : restoreAccount());
$('sync-login').addEventListener('click', () => {
  showDataPanel(true);
  field($('login-form'), 'username').focus();
});
$('sync-use-local').addEventListener('click', () => {
  if (confirm('用此浏览器的账本替换当前云端版本？')) void syncCloud(cloud, 'upload');
});
$('sync-use-cloud').addEventListener('click', () => {
  if (confirm('用云端版本替换此浏览器的账本？可先导出本机 JSON。')) void syncCloud(cloud, 'download');
});
$('export').addEventListener('click', () => {
  const link = el('a');
  link.download = `333投资理论-${chinaDay()}.json`;
  link.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
});
$('import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  const key = storageKey;
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 4 * 1024 * 1024) throw Error('备份文件超过 4 MB。');
    const imported = validateState(JSON.parse(await file.text()));
    if (key !== storageKey || !confirm(cloud ? '恢复此文件并同步到当前账号的云账本？' : '用此文件替换当前本机账本？')) return;
    replaceLedger(imported);
    notice('JSON 备份已恢复。');
  } catch (error) { notice(error.message, true); }
});

$('holder-select').addEventListener('change', event => selectHolder(event.target.value));
function openHolderDialog(edit) {
  editingHolder = edit;
  $('holder-dialog-title').textContent = edit ? '修改持有人姓名' : '新增持有人';
  $('holder-error').textContent = '';
  field($('holder-form'), 'name').value = edit ? holderName() : '';
  $('holder-dialog').showModal();
}
$('holder-add').addEventListener('click', () => openHolderDialog(false));
$('holder-edit').addEventListener('click', () => openHolderDialog(true));
$('holder-cancel').addEventListener('click', () => $('holder-dialog').close());
$('holder-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = field(event.currentTarget, 'name').value;
  const holder = editingHolder ? activeHolder() : { id: uuid() };
  if (!holder) return;
  try {
    const update = { ...holder, name };
    const holders = editingHolder ? state.holders.map(row => row.id === holderId ? update : row) : [...state.holders, update];
    persist({ ...state, holders });
    $('holder-dialog').close();
    if (editingHolder) renderLedger();
    else selectHolder(holder.id);
  } catch (error) { $('holder-error').textContent = error.message; }
});
function openTradeEditor() {
  $('trade-editor').open = true;
  $('trade-type').focus();
}
$('trade-open').addEventListener('click', openTradeEditor);
$('holding-add').addEventListener('click', openTradeEditor);
function renderShare() {
  if (shareSnapshot) drawShare($('share-canvas'), shareSnapshot, $('share-details').checked);
}
$('share-open').addEventListener('click', () => {
  shareSnapshot = { name: holderName(), book: portfolio(state.trades, holderId, quotes), createdAt: Date.now() };
  $('share-details').checked = false;
  try {
    renderShare();
    $('share-dialog').showModal();
  } catch (error) { notice(error.message, true); }
});
$('share-details').addEventListener('change', renderShare);
$('share-dialog').addEventListener('close', () => { shareSnapshot = null; });
$('share-save').addEventListener('click', () => {
  const name = shareSnapshot?.name;
  if (!name) return;
  $('share-canvas').toBlob(blob => {
    if (!blob) return notice('生成图片失败，请重试。', true);
    const link = el('a');
    link.download = `持仓收益-${name}-${chinaDay()}.png`;
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  }, 'image/png');
});

options($('trade-type'), Object.entries(tradeTypes));
options(field($('goal-form'), 'target'), [...marketTargets.map(([code, name]) => [code, name]),
  ['security', '股票 / ETF（输入代码）'], ['index', '其他 A 股指数（输入代码）']]);
document.querySelectorAll('input[type=date]').forEach(input => { input.value = chinaDay(); });
$('trade-type').addEventListener('change', tradeFields);
for (const name of ['target', 'when']) field($('goal-form'), name).addEventListener('change', goalFields);
document.querySelectorAll('.refresh-quotes').forEach(button => button.addEventListener('click', () => refreshQuotes(true)));
snapshotButtons.forEach(button => button.addEventListener('click', () => refreshSnapshot(true)));
themeHeatDetails.addEventListener('toggle', () => refreshThemeHeat());
$('refresh-crowding').addEventListener('click', () => {
  void refreshCrowding(true);
  refreshThemeHeat(true);
});
$('valuation-retry').addEventListener('click', () => refreshValuations(true));
$('valuation-range').addEventListener('change', updateValuationCharts);
$('valuation-basis').addEventListener('change', updateValuationCharts);
document.addEventListener('pointerdown', event => {
  if (hideValuationTooltip && !event.target.closest('.valuation-plot')) hideValuationTooltip();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') hideValuationTooltip?.();
});
const pageParams = new URLSearchParams(location.search);
if (pageParams.get('tab') !== 'goal') void refreshValuations();
tradeFields();
goalFields();
let sessionUnknown = false;
let checkingSession = false;
async function restoreAccount() {
  if (checkingSession || accountBusy || cloud) return;
  checkingSession = true;
  try {
    const result = await api('/api/grid/auth');
    if (accountBusy || cloud) return;
    sessionUnknown = false;
    await account(result.user);
  } catch (error) {
    if (accountBusy || cloud) return;
    sessionUnknown = error.status !== 401;
    if (!storageKey) account(null);
    $('sync-status').hidden = !sessionUnknown;
    if (sessionUnknown) {
      $('sync-status').dataset.phase = 'error';
      $('sync-text').textContent = '暂时无法确认登录状态，当前使用本机访客账本。访客改动不会自动合并到账号，建议先导出 JSON。';
      $('sync-retry').hidden = false;
    }
  } finally {
    checkingSession = false;
  }
}
await restoreAccount();
if (pageParams.get('tab') === 'goal') {
  const goalKind = pageParams.get('kind');
  if (['time', 'point', 'plan'].includes(goalKind)) selectGoalTab($('tab-goals-' + goalKind));
  selectTab($('tab-goal'));
}
window.addEventListener('hashchange', () => { void importLinkedData(); });
void importLinkedData();
window.addEventListener('online', () => {
  if (sessionUnknown && !cloud && !accountBusy) void restoreAccount();
  else void syncCloud(cloud);
  if (!$('goal').hidden) void refreshGoalReminders();
});
window.addEventListener('focus', () => {
  if (cloud && visible() && Date.now() - cloud.checkedAt >= (cloud.retryDelay ?? 300_000)) void syncCloud(cloud);
  if (!$('goal').hidden) void refreshGoalReminders();
  if (!$('direction').hidden && !$('technical').hidden && !$('technical-flow').hidden) void refreshEtfFlow();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && pending && cloud?.phase === 'pending') void syncCloud(cloud);
  if (visible() && cloud?.phase === 'error' && cloud.retryDelay !== null &&
      Date.now() - cloud.checkedAt >= cloud.retryDelay) void syncCloud(cloud);
});
setInterval(() => {
  if (visible() && (tradingWindow() || (!$('goal').hidden && selectedGoalType === 'point' &&
    state.goals.some(row => Object.hasOwn(macroTargets, row.symbol))))) void refreshQuotes();
}, 60_000);
