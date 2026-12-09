const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { DIRECTIONS, VERSION, ISO_DAY } = require('./indexTurnModel');
const { escapeHtml } = require('./pushplus');

const LIVE_FROM = '2026-12-10';
const FIRST = 'investment/index-turn/first-live.json';
const receiptPath = date => `investment/index-turn/notices/${VERSION}/${date}.json`;
const archivePath = date => `investment/index-turn/alerts/${VERSION}/${date}.json`;
const href = date => `/bianpan/alert?date=${encodeURIComponent(date)}`;
const hash = text => createHash('sha256').update(text).digest('hex');
const terminal = state => state === 'sent' || state === 'failed';

function validDate(date) {
  return typeof date === 'string' && ISO_DAY.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
}

function isConflict(store, error) {
  return store.isConflict(error) || /already exists/i.test(error.message);
}

async function create(store, path, value) {
  try {
    return await store.write(path, value);
  } catch (error) {
    if (isConflict(store, error)) return null;
    throw error;
  }
}

async function archiveNew(store, next, events) {
  const dates = [...new Set(events.filter(item => item.date >= LIVE_FROM).map(item => item.date))].sort();
  for (const date of dates) {
    // These are signals on a reconciled market close. Every WeChat link points
    // to its own archival record, even after a later session replaces the board.
    const batch = {
      date, version: VERSION, source: next.source, generatedAt: next.generatedAt,
      coverage: Object.keys(next.states).length, signals: events.filter(item => item.date === date),
    };
    await create(store, archivePath(date), batch);
    if (!await store.read(FIRST)) await create(store, FIRST, { date });
  }
}

async function recordOutcome(store, date, edit) {
  const path = receiptPath(date);
  for (let attempt = 0; attempt < 4; attempt++) {
    const record = await store.read(path);
    if (!record) return null;
    const changed = edit(record.value);
    if (!changed) return record.value;
    try {
      await store.write(path, changed, record.etag);
      return changed;
    } catch (error) {
      if (!isConflict(store, error)) throw error;
    }
  }
  throw new Error('发送回执暂时无法更新');
}

function renderCard(date, signals) {
  const percent = value => `${value > 0 ? '+' : ''}${(value * 100).toFixed(2)}%`;
  const items = signals.map(item => {
    const color = item.direction === 'up' ? '#9d352a' : '#24634e';
    const surface = item.direction === 'up' ? '#f9eae5' : '#e7f0ea';
    return `<div style="margin:12px 0;padding:14px;background:${surface};border-radius:12px">
      <div style="font-size:17px;font-weight:700;color:${color}">${escapeHtml(item.name)} · ${DIRECTIONS[item.direction]}</div>
      <div style="font-size:13px;color:#424c45;margin-top:6px">收盘 ${item.close.toFixed(2)}　距阶段极值 ${percent(item.distance)}　近 5 日 ${percent(item.momentum)}</div>
    </div>`;
  }).join('');
  const url = 'https://1.688680.xyz' + href(date);
  return `<div style="max-width:540px;margin:auto;padding:18px;color:#192821;background:#faf8f1;border-radius:16px;line-height:1.5">
    <div style="color:#51645a;font-size:13px">${escapeHtml(date)} · A 股收盘</div>
    <div style="font-size:23px;font-weight:750;margin-top:4px">${signals.length} 项宽基变盘提醒</div>
    ${items}
    <a href="${escapeHtml(url)}" style="display:block;text-align:center;border-radius:9px;background:#244c3b;color:#fff;padding:11px;text-decoration:none;font-weight:650">查看本日信号与微信状态</a>
  </div>`;
}

function publicState(receipt, now) {
  const { state, at, receivedAt } = receipt || {};
  if (state === 'sending' && now.getTime() - Date.parse(at) > 120000) {
    return { state: 'uncertain', at };
  }
  return { state: state || 'pending', at: receivedAt || at || null };
}

async function notify(store, snapshot, expected, send, now) {
  const signals = snapshot.recent.filter(item => item.date === snapshot.asOf);
  if (snapshot.asOf !== expected || !signals.length) return 'quiet';
  const date = snapshot.asOf;
  const key = receiptPath(date);
  const existing = await store.read(key);
  if (existing) return publicState(existing.value, now).state;
  const nonce = randomBytes(32).toString('base64url');
  const at = now.toISOString();
  const claim = await create(store, key, { state: 'sending', date, at, digest: hash(nonce) });
  if (!claim) return 'sending';
  let response;
  try {
    response = await send({
      title: `宽基变盘提醒 ${date} · ${signals.length} 个新信号`,
      content: renderCard(date, signals),
      callbackUrl: 'https://1.688680.xyz/api/index-turn/receipt?' + new URLSearchParams({ date, key: nonce }),
    });
  } catch (error) {
    if (error.message === 'PUSHPLUS_NOT_CONFIGURED') {
      await store.remove(key, claim.etag);
    } else {
      const result = await recordOutcome(store, date, old => terminal(old.state) ? null : { ...old, state: 'uncertain' });
      if (result?.state === 'sent') return 'sent';
    }
    throw error;
  }
  const result = await recordOutcome(store, date, old => {
    if (old.serial && old.serial !== response.serial) throw Error('推送流水号与回执不一致');
    return { ...old, state: terminal(old.state) ? old.state : 'accepted', serial: response.serial };
  });
  return result?.state || 'uncertain';
}

function authorized(key, digest) {
  return typeof key === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(key)
    && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)
    && timingSafeEqual(Buffer.from(hash(key), 'hex'), Buffer.from(digest, 'hex'));
}

async function acceptReceipt(store, { date, key, body, now = new Date() }) {
  if (!validDate(date) || date < LIVE_FROM) return 400;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(key)) return 401;
  const message = body?.messageInfo;
  if (body?.event !== 'message_complate' || typeof message?.shortCode !== 'string'
      || !/^[a-zA-Z0-9_-]{8,128}$/.test(message.shortCode) || ![0, 1, 2, 3].includes(message.sendStatus)) return 400;
  let status = 404;
  await recordOutcome(store, date, old => {
    if (!authorized(key, old.digest) || (old.serial && old.serial !== message.shortCode)) {
      status = 401;
      return null;
    }
    status = 200;
    if (terminal(old.state) || message.sendStatus < 2) return null;
    return { ...old, serial: message.shortCode, state: message.sendStatus === 2 ? 'sent' : 'failed',
      receivedAt: now.toISOString() };
  });
  return status;
}

async function publicBatch(store, snapshot, date, now = new Date()) {
  if (!validDate(date)) return null;
  if (date > snapshot.asOf) return { date, href: href(date), signals: [], delivery: { state: 'not_ready' } };
  if (date < LIVE_FROM) {
    return {
      date, href: href(date), version: VERSION, source: snapshot.source,
      signals: snapshot.recent.filter(item => item.date === date), delivery: { state: 'historical' },
    };
  }
  const [archive, receipt] = await Promise.all([store.read(archivePath(date)), store.read(receiptPath(date))]);
  const signals = archive?.value?.signals || snapshot.recent.filter(item => item.date === date);
  const delivery = !signals.length ? { state: 'quiet' }
    : !receipt && date < snapshot.asOf ? { state: 'no_receipt' } : publicState(receipt?.value, now);
  return {
    ...archive?.value, date, href: href(date), version: VERSION,
    source: archive?.value?.source || snapshot.source, signals, delivery,
  };
}

async function publicFirst(store, snapshot, now = new Date()) {
  const result = await store.read(FIRST);
  if (!result?.value?.date || result.value.date > snapshot.asOf) return { state: 'watching', since: LIVE_FROM, asOf: snapshot.asOf };
  const batch = await publicBatch(store, snapshot, result.value.date, now);
  return batch?.signals.length ? { state: 'triggered', ...batch } : { state: 'watching', since: LIVE_FROM, asOf: snapshot.asOf };
}

module.exports = { LIVE_FROM, validDate, archiveNew, notify, publicBatch, publicFirst, renderCard, acceptReceipt };
