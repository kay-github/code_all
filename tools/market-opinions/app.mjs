import { CAMPS, LIMITS, additions, applyOperation, exportBoard, readImport, statistics } from './model.mjs';

const api = '/api/grid/state?tool=market-opinions';
const auth = '/api/grid/auth';
const $ = id => document.getElementById(id);
const camps = Object.keys(CAMPS);
const columns = Object.fromEntries([...document.querySelectorAll('.column')].map(column => [column.dataset.camp, column]));
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' });
const openLevels = new Set();
const state = { user: null, rev: null, people: [], pending: null, busy: false };
let selection = null;
let editing = null;
let drag = null;
let dropMark = null;

async function request(url, { method = 'GET', body, account } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (account) headers['X-Opinions-Account'] = account;
  const response = await fetch(url, { method, headers, body: JSON.stringify(body), cache: 'no-store' });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(new Error(data?.error || (response.status === 413 ? '请求超过容量上限' : '云端连接失败，请稍后重试')), {
      status: response.status, code: data?.code,
    });
  }
  return data;
}

function feedback(message, { error = false, retry = '', reload = false } = {}) {
  $('status').textContent = message;
  $('status').dataset.error = String(error);
  $('retry').textContent = retry;
  $('retry').hidden = !retry;
  $('reload').hidden = !reload;
}

function canChange() {
  return Boolean(state.user && !state.busy && !state.pending);
}

function peopleNow() {
  return state.user ? state.pending?.preview ?? state.people : [];
}

function updateControls() {
  document.querySelectorAll('[data-mutation]').forEach(button => { button.disabled = !canChange(); });
  $('logout').disabled = !canChange();
}

function textElement(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function setTime(element, date, prefix = '') {
  element.dateTime = date;
  element.textContent = prefix + dateFormat.format(new Date(date));
}

function fillLevels(list, levels) {
  for (const { label, value } of levels) list.append(textElement('dt', label || '点位'), textElement('dd', String(value)));
}

function createCard(person) {
  const card = $('person-template').content.firstElementChild.cloneNode(true);
  card.dataset.person = person.id;
  card.draggable = canChange();
  card.querySelector('h3').textContent = person.name;
  card.querySelector('.opinion').textContent = person.opinion;
  card.querySelector('.card-menu').setAttribute('aria-label', `${person.name}的操作`);
  setTime(card.querySelector('time'), person.updatedAt, '更新于 ');
  const details = card.querySelector('details');
  if (person.levels.length) {
    details.open = openLevels.has(person.id);
    details.querySelector('summary').textContent = details.open ? '收起点位' : '查看点位';
    fillLevels(details.querySelector('dl'), person.levels);
  } else {
    details.remove();
  }
  return card;
}

function renderStats(people) {
  const { counts, total, sentiment } = statistics(people);
  const descriptions = [];
  for (const camp of camps) {
    const metric = document.querySelector(`.metric[data-camp="${camp}"]`);
    const percentage = total ? counts[camp] / total * 100 : 0;
    const share = total ? `${percentage.toFixed(1)}%` : '—';
    metric.querySelector('[data-count]').textContent = counts[camp];
    metric.querySelector('[data-percent]').textContent = share;
    const bar = $('distribution').querySelector(`[data-camp="${camp}"]`);
    bar.style.width = `${percentage}%`;
    bar.hidden = !counts[camp];
    descriptions.push(`${CAMPS[camp]} ${counts[camp]} 人，占 ${share}`);
  }
  $('distribution').setAttribute('aria-label', total ? descriptions.join('，') : '暂无数据');
  $('total').textContent = total;
  const score = $('sentiment');
  score.classList.toggle('no-data', sentiment === null);
  const bias = sentiment > 0 ? 'bull' : sentiment < 0 ? 'bear' : 'neutral';
  score.dataset.camp = bias;
  score.textContent = sentiment === null ? '暂无数据' : `${sentiment > 0 ? '+' : ''}${sentiment.toFixed(1)}`;
  $('sentiment-label').textContent = sentiment === null ? '' : { bull: '偏多', bear: '偏空', neutral: '均衡' }[bias];
}

function renderCards(people = peopleNow()) {
  const query = $('search').value.trim().toLocaleLowerCase();
  const active = document.activeElement;
  const focusId = active?.closest('.person')?.dataset.person;
  const groups = Object.fromEntries(camps.map(camp => [camp, { count: 0, visible: [] }]));
  for (const person of people) {
    const group = groups[person.camp];
    group.count += 1;
    const matches = !query || [person.name, person.opinion, ...person.levels.flatMap(({ label, value }) => [label, String(value)])]
      .some(value => value.toLocaleLowerCase().includes(query));
    if (matches) group.visible.push(person);
  }
  for (const camp of camps) {
    const column = columns[camp];
    const { count, visible } = groups[camp];
    column.querySelector('[data-column-count]').textContent = query ? `${visible.length} / ${count} 人` : `${count} 人`;
    const list = column.querySelector('.card-list');
    const scroll = list.scrollTop;
    const fragment = document.createDocumentFragment();
    for (const person of visible) fragment.append(createCard(person));
    if (!visible.length) fragment.append(textElement('p', query ? '没有匹配的人物' : '暂无人物', 'empty'));
    list.replaceChildren(fragment);
    list.scrollTop = scroll;
  }
  if (focusId) {
    const card = $('board').querySelector(`[data-person="${focusId}"]`);
    const target = active.matches('summary') ? card?.querySelector('summary') : card?.querySelector('.card-menu');
    target?.focus({ preventScroll: true });
  }
}

function render() {
  $('toolbar').hidden = $('board').hidden = $('logout').hidden = $('account-name').hidden = !state.user;
  $('account-name').textContent = state.user?.username ?? '';
  const people = peopleNow();
  renderStats(people);
  renderCards(people);
  updateControls();
}

function authFailure(error) {
  return error.status === 401;
}

async function loadBoard({ discard = false } = {}) {
  state.busy = true;
  updateControls();
  feedback('正在读取云端看板…');
  try {
    const { user, rev, people } = await request(api);
    if (discard || state.pending?.account !== user.id) state.pending = null;
    if (state.user?.id !== user.id) {
      $('search').value = '';
      openLevels.clear();
    }
    Object.assign(state, { user, rev, people });
    $('login-panel').hidden = true;
    if (state.pending) {
      feedback('登录已恢复，可重试保存刚才的修改。', { retry: '重试保存', reload: true });
    } else {
      feedback('已连接云端');
    }
  } catch (error) {
    if (authFailure(error)) {
      Object.assign(state, { user: null, people: [], rev: null });
      $('login-panel').hidden = false;
      feedback(state.pending ? '登录已失效，请使用原账号登录以恢复待保存的修改。' : '');
    } else {
      feedback(error.message, { error: true, retry: '重试读取', reload: Boolean(state.pending && state.user) });
    }
  } finally {
    state.busy = false;
    render();
  }
}

async function savePending() {
  const pending = state.pending;
  if (!pending || !state.user || state.busy) return;
  state.busy = true;
  updateControls();
  feedback('正在保存…');
  try {
    const { rev, people } = await request(api, {
      method: 'PUT', account: pending.account,
      body: { operationId: pending.id, baseRev: pending.rev, operation: pending.operation },
    });
    Object.assign(state, { people, rev, pending: null });
    feedback('已保存到云端');
  } catch (error) {
    if (error.code === 'conflict') {
      feedback('其他设备已更新看板。可导出当前修改，或加载云端版本。', { error: true, reload: true });
    } else if (authFailure(error)) {
      Object.assign(state, { user: null, people: [], rev: null });
      $('login-panel').hidden = false;
      feedback('会话已失效，请使用原账号登录以恢复待保存的修改。', { error: true });
    } else if ([400, 413].includes(error.status)) {
      state.pending = null;
      feedback(`保存失败，已恢复上次保存的数据。${error.message}`, { error: true });
    } else {
      feedback('未能确认保存。修改仍在本页，可重试或导出。', { error: true, retry: '重试保存', reload: true });
    }
  } finally {
    state.busy = false;
    render();
  }
}

function commit(operation) {
  if (!canChange()) return false;
  const preview = applyOperation(state.people, operation, new Date().toISOString());
  if (preview === state.people) return true;
  if (new Blob([JSON.stringify(exportBoard(preview))]).size > LIMITS.bytes) {
    throw new Error('看板容量已满，请导出备份后精简记录');
  }
  state.pending = { id: crypto.randomUUID(), rev: state.rev, account: state.user.id, operation, preview };
  render();
  void savePending();
  return true;
}

function submitOperation(operation) {
  try { return commit(operation); }
  catch (error) { feedback(error.message, { error: true }); return false; }
}

function addLevel(level) {
  const container = $('level-rows');
  if (container.children.length >= LIMITS.levels) return;
  const row = $('level-template').content.firstElementChild.cloneNode(true);
  if (level) {
    row.querySelector('.level-label').value = level.label;
    row.querySelector('.level-value').value = level.value;
  }
  row.querySelector('button').addEventListener('click', () => {
    row.remove();
    $('add-level').disabled = false;
    $('add-level').focus();
  });
  container.append(row);
  if (!level) row.querySelector('input').focus();
  $('add-level').disabled = container.children.length >= LIMITS.levels;
}

function openEditor(camp, person = null) {
  if (!canChange()) return;
  const form = $('editor-form');
  form.reset();
  editing = person?.id ?? null;
  $('editor-heading').textContent = person ? '编辑人物' : '新增人物';
  $('editor-error').hidden = true;
  form.elements.personName.value = person?.name ?? '';
  form.elements.opinion.value = person?.opinion ?? '';
  form.elements.camp.value = camp;
  $('level-rows').replaceChildren();
  $('add-level').disabled = false;
  person?.levels.forEach(addLevel);
  $('editor').showModal();
}

function confirmAction(title, message, label) {
  const dialog = $('confirm');
  $('confirm-heading').textContent = title;
  $('confirm-text').textContent = message;
  $('confirm-ok').textContent = label;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  });
}

function movePerson(personId, camp, anchorId = null, side = 'after') {
  submitOperation({ action: 'move', personId, target: { camp, anchorId, side } });
}

function openMenu(person) {
  selection = person.id;
  $('menu-heading').textContent = person.name;
  updateControls();
  const siblings = peopleNow().filter(item => item.camp === person.camp);
  const index = siblings.indexOf(person);
  $('move-up').disabled ||= index <= 0;
  $('move-down').disabled ||= index === siblings.length - 1;
  document.querySelector(`[data-move="${person.camp}"]`).disabled = true;
  $('menu').showModal();
}

function showHistory(person) {
  $('history-heading').textContent = `${person.name} · 变更历史`;
  const fragment = document.createDocumentFragment();
  if (!person.history.length) fragment.append(textElement('p', '暂无观点或阵营变更', 'empty'));
  for (const entry of person.history.slice().reverse()) {
    const item = document.createElement('article');
    item.className = 'history-entry';
    const timestamp = document.createElement('time');
    setTime(timestamp, entry.at);
    const comparison = document.createElement('div');
    comparison.className = 'history-comparison';
    for (const [label, snapshot] of [['变更前', entry.before], ['变更后', entry.after]]) {
      const side = document.createElement('section');
      side.dataset.camp = snapshot.camp;
      side.append(textElement('h3', `${label} · ${CAMPS[snapshot.camp]}`));
      side.append(textElement('p', snapshot.opinion, 'history-opinion'));
      if (snapshot.levels.length) {
        const list = document.createElement('dl');
        fillLevels(list, snapshot.levels);
        side.append(list);
      } else {
        side.append(textElement('p', '无点位', 'basis'));
      }
      comparison.append(side);
    }
    item.append(timestamp, comparison);
    fragment.append(item);
  }
  $('history-entries').replaceChildren(fragment);
  $('history').showModal();
}

function selectedPerson() {
  return peopleNow().find(person => person.id === selection);
}

function shiftPerson(step) {
  const person = selectedPerson();
  if (!person) return;
  const siblings = peopleNow().filter(item => item.camp === person.camp);
  const next = siblings[siblings.indexOf(person) + step];
  if (!next) return;
  $('menu').close();
  movePerson(person.id, person.camp, next.id, step < 0 ? 'before' : 'after');
}

function markDrop(column, card, side) {
  if (dropMark?.column === column && dropMark?.card === card && dropMark?.side === side) return;
  dropMark?.column.classList.remove('drop-target');
  dropMark?.card?.classList.remove('drop-before', 'drop-after');
  dropMark = column ? { column, card, side } : null;
  column?.classList.add('drop-target');
  card?.classList.add(`drop-${side}`);
}

function dropAt(event) {
  const column = event.target.closest('.column');
  if (!column) return null;
  let card = event.target.closest('.person');
  let side = 'after';
  if (card) {
    const rect = card.getBoundingClientRect();
    side = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  } else {
    const list = [...column.querySelectorAll('.person:not(.is-dragged)')];
    card = list.find(item => item.getBoundingClientRect().top >= event.clientY);
    if (card) side = 'before';
    else card = list.at(-1);
  }
  return { column, card, side };
}

function stopDrag() {
  drag?.card.classList.remove('is-dragged');
  drag = null;
  markDrop(null);
}

$('board').addEventListener('dragstart', event => {
  const card = event.target.closest('.person');
  if (!canChange() || !card) return;
  const id = card.dataset.person;
  drag = { card, id };
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', id);
  requestAnimationFrame(() => { if (drag?.card === card) card.classList.add('is-dragged'); });
});
$('board').addEventListener('dragover', event => {
  const target = drag && dropAt(event);
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  markDrop(target.column, target.card, target.side);
});
$('board').addEventListener('dragleave', event => {
  if (!event.currentTarget.contains(event.relatedTarget)) markDrop(null);
});
$('board').addEventListener('drop', event => {
  const target = drag && dropAt(event);
  if (!target) return;
  event.preventDefault();
  const { id } = drag;
  stopDrag();
  movePerson(id, target.column.dataset.camp, target.card?.dataset.person ?? null, target.side);
});
document.addEventListener('dragend', stopDrag);

$('board').addEventListener('click', event => {
  const button = event.target.closest('.card-menu');
  const id = button?.closest('.person')?.dataset.person;
  const person = peopleNow().find(item => item.id === id);
  if (person) openMenu(person);
});
$('board').addEventListener('toggle', event => {
  const details = event.target;
  if (!details.matches('.levels') || !details.isConnected) return;
  const id = details.closest('.person').dataset.person;
  if (details.open) openLevels.add(id);
  else openLevels.delete(id);
  details.querySelector('summary').textContent = details.open ? '收起点位' : '查看点位';
}, true);
document.querySelectorAll('[data-add]').forEach(button => button.addEventListener('click', () => openEditor(button.dataset.add)));
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('add-level').addEventListener('click', () => addLevel());
$('editor-form').addEventListener('submit', event => {
  event.preventDefault();
  const { elements } = event.currentTarget;
  const fields = {
    name: elements.personName.value,
    camp: elements.camp.value,
    opinion: elements.opinion.value,
    levels: [...$('level-rows').children].map(row => ({
      label: row.querySelector('.level-label').value,
      value: row.querySelector('.level-value').valueAsNumber,
    })),
  };
  try {
    if (commit({ action: editing ? 'edit' : 'create', personId: editing ?? crypto.randomUUID(), fields })) $('editor').close();
  } catch (error) {
    $('editor-error').textContent = error.message;
    $('editor-error').hidden = false;
  }
});
$('edit-person').addEventListener('click', () => {
  const person = selectedPerson();
  $('menu').close();
  if (person) openEditor(person.camp, person);
});
$('show-history').addEventListener('click', () => {
  const person = selectedPerson();
  $('menu').close();
  if (person) showHistory(person);
});
document.querySelectorAll('[data-move]').forEach(button => button.addEventListener('click', () => {
  $('menu').close();
  movePerson(selection, button.dataset.move);
}));
$('move-up').addEventListener('click', () => shiftPerson(-1));
$('move-down').addEventListener('click', () => shiftPerson(1));
$('delete-person').addEventListener('click', async () => {
  const person = selectedPerson();
  $('menu').close();
  if (person && await confirmAction('删除人物', `确定删除「${person.name}」及其变更历史？`, '确认删除')) {
    if (submitOperation({ action: 'delete', personId: person.id })) openLevels.delete(person.id);
  }
});
$('search').addEventListener('input', () => renderCards());

$('import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = '';
  if (!file || !canChange()) return;
  const account = state.user.id;
  try {
    if (file.size > LIMITS.bytes) throw new Error('JSON 文件超过 3.5 MB');
    let json;
    try { json = JSON.parse(await file.text()); }
    catch { throw new Error('文件内容不是合法 JSON'); }
    const incoming = readImport(json);
    if (!canChange() || state.user.id !== account) return;
    const fresh = additions(state.people, incoming);
    if (!fresh.length) {
      feedback(incoming.length ? '文件中的人物均已存在。' : '文件中没有人物。');
      return;
    }
    const skipped = incoming.length - fresh.length;
    if (await confirmAction('导入 JSON', `将新增 ${fresh.length} 人，跳过 ${skipped} 条已有 ID 的记录。`, '确认导入')
      && canChange() && state.user.id === account) {
      submitOperation({ action: 'import', backup: exportBoard(fresh) });
    }
  } catch (error) {
    feedback(`导入失败。${error.message}`, { error: true });
  }
});
$('export').addEventListener('click', () => {
  const backup = new Blob([JSON.stringify(exportBoard(peopleNow()))], { type: 'application/json' });
  const url = URL.createObjectURL(backup);
  const link = document.createElement('a');
  link.href = url;
  link.download = `market-opinions-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  feedback('正在登录…');
  try {
    const { username, password } = form.elements;
    await request(auth, { method: 'POST', body: { action: 'login', username: username.value, password: password.value } });
    form.reset();
    await loadBoard();
  } catch (error) {
    feedback(error.message, { error: true });
  } finally {
    button.disabled = false;
  }
});
$('logout').addEventListener('click', async () => {
  state.busy = true;
  updateControls();
  try {
    await request(auth, { method: 'POST', body: { action: 'logout' } });
    Object.assign(state, { user: null, people: [], rev: null, busy: false });
    $('login-panel').hidden = false;
    $('search').value = '';
    openLevels.clear();
    feedback('已退出登录');
    render();
  } catch (error) {
    state.busy = false;
    feedback(error.message, { error: true });
    updateControls();
  }
});
$('retry').addEventListener('click', () => {
  if ($('retry').textContent === '重试保存') void savePending();
  else void loadBoard();
});
$('reload').addEventListener('click', async () => {
  if (!state.pending || await confirmAction('加载云端版本', '加载后将放弃本页待保存的修改。', '加载云端版本')) {
    await loadBoard({ discard: true });
  }
});
window.addEventListener('beforeunload', event => {
  if (state.pending) event.preventDefault();
});
function updateThemeButton() {
  $('theme').textContent = document.documentElement.dataset.siteTheme === 'dark' ? '浅色模式' : '深色模式';
}
document.addEventListener('sitethemechange', updateThemeButton);
$('theme').addEventListener('click', () => window.ToolSiteTheme.toggle());
updateThemeButton();
void loadBoard();
