const { createHash } = require('node:crypto');
const { REGISTRY, RULE, VERSION, DIRECTIONS, ISO_DAY, consume, statusRow, daySignals } = require('./indexTurnModel');

const PATH = 'investment/index-turn/v1.json';
const LOCK_PATH = 'investment/locks/index-turn.json';
const STATUS_PATH = 'investment/status/index-turn.json';
const DAY = 86400000;
const LOCK_TTL = 120000;
const CLOSE_CUTOFF = '15:15';
const VERIFIED_CALENDAR_THROUGH = '2026-12-31';
const ANCHORS = ['000001', '000300', '399006'];
const FEEDS = [
  'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get',
];
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
});

function previousDate(day) {
  return new Date(Date.parse(day) - DAY).toISOString().slice(0, 10);
}

function clockInfo(now = new Date()) {
  const [today, time] = clock.format(now).split(' ');
  let expected = time < CLOSE_CUTOFF ? previousDate(today) : today;
  while ([0, 6].includes(new Date(expected).getUTCDay())) expected = previousDate(expected);
  return {
    expected, today, time,
    calendarVerified: expected <= VERIFIED_CALENDAR_THROUGH,
    beforeSourceDeadline: expected === today && time < '17:30',
  };
}

function normalize(payload, symbol, maxDay) {
  const rows = payload?.data?.[symbol]?.day;
  if (!Array.isArray(rows)) throw Error(symbol + ' 无价格指数日线');
  const result = new Map();
  for (const row of rows) {
    const date = row?.[0];
    if (!ISO_DAY.test(date)) throw Error(symbol + ' 日期无效');
    if (date > maxDay) continue;
    const close = Number(row[2]);
    if (!Number.isFinite(close) || close <= 0 || result.has(date)) throw Error(symbol + ' 收盘数据无效');
    result.set(date, close);
  }
  return result;
}

async function readBars(index, maxDay, earliest, fetcher) {
  let best;
  for (const endpoint of FEEDS) {
    try {
      const params = new URLSearchParams({ param: `${index.symbol},day,,,200,bfq` });
      const response = await fetcher(endpoint + '?' + params, {
        signal: AbortSignal.timeout(5000),
        headers: { Referer: 'https://gu.qq.com/' },
      });
      if (!response.ok) throw Error('日线 HTTP ' + response.status);
      const map = normalize(await response.json(), index.symbol, maxDay);
      if (!map.has(earliest)) throw Error(index.symbol + ' 日线无法接续上次收盘');
      const latest = [...map.keys()].sort().at(-1);
      if (latest === maxDay) return { map, latest };
      if (!best || latest > best.latest) best = { map, latest };
    } catch (error) {
      if (endpoint === FEEDS.at(-1) && !best) throw error;
    }
  }
  return best;
}

function reconcile(snapshot, quotes, day, now) {
  const anchor = quotes[ANCHORS[0]].map;
  const dates = [...anchor.keys()].filter(date => date > snapshot.asOf && date <= day).sort();
  if (!dates.length || dates.at(-1) !== day) throw Error('缺少目标收盘日');
  const joined = dates.join(',');
  const states = { ...snapshot.states };
  let recent = snapshot.recent.slice();
  for (const index of REGISTRY) {
    const feed = quotes[index.code].map;
    const latestSaved = states[index.code].recent.at(-1);
    if (!(Math.abs(feed.get(snapshot.asOf) / latestSaved - 1) < .001)) {
      throw Error(index.name + ' 上次收盘点位核对不一致');
    }
    if ([...feed.keys()].filter(date => date > snapshot.asOf && date <= day).sort().join(',') !== joined) {
      throw Error(index.name + ' 历史交易日覆盖不齐');
    }
  }
  for (const date of dates) {
    for (const index of REGISTRY) states[index.code] = consume(states[index.code], date, quotes[index.code].map.get(date));
    recent = [...daySignals(states), ...recent].slice(0, 80);
  }
  return { version: VERSION, asOf: day, generatedAt: now.toISOString(), source: '腾讯价格指数日线', states, recent };
}

function publicSnapshot(snapshot, status) {
  const value = {
    version: snapshot.version, asOf: snapshot.asOf, generatedAt: snapshot.generatedAt, source: snapshot.source,
    rule: RULE, signals: daySignals(snapshot.states), recent: snapshot.recent,
    indexes: REGISTRY.map(index => statusRow(index, snapshot.states[index.code])),
  };
  return { ...value, sha256: createHash('sha256').update(JSON.stringify(value)).digest('hex'), status };
}

function conflict(store, error) {
  return store.isConflict(error) || /already exists/i.test(error.message);
}

async function takeLock(store, path, info, now) {
  const previous = await store.read(path);
  if (previous?.value?.expected === info.expected && previous.value.until > now.getTime()) return false;
  try {
    await store.write(path, { expected: info.expected, until: now.getTime() + LOCK_TTL }, previous?.etag);
    return true;
  } catch (error) {
    if (conflict(store, error)) return false;
    throw error;
  }
}

async function writeStatus(store, info, state, detail = '') {
  const status = { expected: info.expected, state, detail };
  const previous = await store.read(STATUS_PATH);
  if (previous?.value?.expected <= info.expected || !previous) {
    try {
      await store.write(STATUS_PATH, status, previous?.etag);
    } catch (error) {
      if (!conflict(store, error)) throw error;
    }
  }
  return status;
}

function validSnapshot(record, seed) {
  const value = record?.value;
  if (!value) return seed;
  if (value.version !== VERSION || REGISTRY.some(index => value.states?.[index.code]?.asOf !== value.asOf)) {
    throw Error('持久快照版本或交易日无效');
  }
  return value.asOf >= seed.asOf ? value : seed;
}

async function notify(store, snapshot, info, send, now) {
  const signals = daySignals(snapshot.states);
  // A delayed refresh replays all closes for the algorithm and preserves its
  // history. Only the newest expected session can produce a notification.
  if (snapshot.asOf !== info.expected || !signals.length) return 'quiet';
  const key = `investment/index-turn/notices/${VERSION}/${snapshot.asOf}.json`;
  const existing = await store.read(key);
  if (existing) {
    const { state, at } = existing.value;
    return state === 'sending' && now.getTime() - Date.parse(at) > LOCK_TTL ? 'uncertain' : state;
  }
  let claim;
  try {
    claim = await store.write(key, { state: 'sending', date: snapshot.asOf, at: now.toISOString() });
  } catch (error) {
    if (conflict(store, error)) return 'sending';
    throw error;
  }
  const body = signals.map(signal => {
    const movement = (signal.distance * 100).toFixed(2) + '%';
    return `<li><b>${signal.name} ${DIRECTIONS[signal.direction]}</b> · 收盘 ${signal.close.toFixed(2)} · 距阶段极值 ${movement}（${signal.extremeAge} 个交易日）</li>`;
  }).join('');
  let receipt;
  try {
    receipt = await send({
      title: `宽基变盘提醒 ${snapshot.asOf} · ${signals.length} 个新信号`,
      content: `<ul>${body}</ul><p><a href="https://1.688680.xyz/bianpan">打开宽基变盘提醒</a></p>`,
    });
  } catch (error) {
    if (/^PUSHPLUS_NOT_CONFIGURED$/.test(error.message)) {
      await store.remove(key, claim.etag);
    } else {
      // Provider and network failures may occur after acceptance. Keep the
      // durable claim so a retry cannot send the same session twice.
      await store.write(key, { state: 'uncertain', date: snapshot.asOf, at: now.toISOString() }, claim.etag);
    }
    throw error;
  }
  await store.write(key, { state: 'accepted', date: snapshot.asOf, serial: receipt.serial, at: now.toISOString() }, claim.etag);
  return 'accepted';
}

async function refresh({ store, seed, send, fetcher = fetch, now = new Date() }) {
  const info = clockInfo(now);
  const record = await store.read(PATH);
  const saved = validSnapshot(record, seed);
  if (saved.asOf >= info.expected) {
    if (!record || saved === seed && record.value.asOf < seed.asOf) {
      try {
        await store.write(PATH, seed, record?.etag);
      } catch (error) {
        if (!conflict(store, error)) throw error;
      }
    }
    const delivery = await notify(store, saved, info, send, now);
    return { state: 'current', asOf: saved.asOf, delivery };
  }
  if (!await takeLock(store, LOCK_PATH, info, now)) return { state: 'refreshing', asOf: saved.asOf };
  try {
    const entries = await Promise.all(REGISTRY.map(async index => [index.code,
      await readBars(index, info.expected, saved.asOf, fetcher)]));
    const quotes = Object.fromEntries(entries);
    const anchorDates = ANCHORS.map(code => quotes[code].latest);
    const agree = anchorDates.every(day => day === anchorDates[0]);
    if (!agree || anchorDates[0] < info.expected || entries.some(([, bar]) => bar.latest !== info.expected)) {
      if (!info.calendarVerified && agree && entries.every(([, bar]) => bar.latest === anchorDates[0])) {
        // Beyond the published calendar, prove actual sessions using multiple
        // market anchors. A holiday remains quiet without inventing a close.
        if (anchorDates[0] > saved.asOf) {
          const previous = reconcile(saved, quotes, anchorDates[0], now);
          await store.write(PATH, previous, record?.etag);
        }
        return { ...await writeStatus(store, info, 'source_pending', '等待交易日收盘日线确认'),
          asOf: anchorDates[0] };
      }
      const state = info.beforeSourceDeadline ? 'source_pending' : 'failed';
      return { ...await writeStatus(store, info, state, '各指数同日收盘数据尚未齐备'), asOf: saved.asOf };
    }
    const next = reconcile(saved, quotes, info.expected, now);
    await store.write(PATH, next, record?.etag);
    const delivery = await notify(store, next, info, send, now);
    await writeStatus(store, info, 'current');
    return { state: 'current', asOf: next.asOf, delivery, signals: daySignals(next.states).length };
  } catch (error) {
    if (conflict(store, error)) return { state: 'refreshing', asOf: saved.asOf };
    await writeStatus(store, info, 'failed', '收盘校验、存储或推送暂未完成');
    throw error;
  }
}

async function readPublic({ store, seed, now = new Date() }) {
  const info = clockInfo(now);
  const [record, report, lock] = await Promise.all([
    store.read(PATH), store.read(STATUS_PATH), store.read(LOCK_PATH),
  ]);
  const snapshot = validSnapshot(record, seed);
  const locked = lock?.value?.expected === info.expected && lock.value.until > now.getTime();
  let status = { expected: info.expected, state: 'source_pending', detail: '等待收盘数据' };
  if (snapshot.asOf >= info.expected) {
    status = { ...status, state: 'current', detail: '' };
  } else if (report?.value?.expected === info.expected) {
    status = report.value;
  } else if (locked) {
    status = { ...status, state: 'refreshing', detail: '正在校验收盘日线' };
  }
  return { summary: publicSnapshot(snapshot, status), canRefresh: snapshot.asOf < info.expected && !locked };
}

async function verifySource({ store, seed, fetcher = fetch, now = new Date() }) {
  const info = clockInfo(now);
  const snapshot = validSnapshot(await store.read(PATH), seed);
  const pairs = await Promise.all(REGISTRY.map(async index => [index.code,
    await readBars(index, info.expected, snapshot.asOf, fetcher)]));
  if (pairs.some(([, feed]) => feed.latest !== info.expected)) {
    throw Error('行情探测未取得完整的目标收盘日');
  }
  if (snapshot.asOf < info.expected) {
    reconcile(snapshot, Object.fromEntries(pairs), info.expected, now);
  } else {
    for (const [code, feed] of pairs) {
      if (!(Math.abs(feed.map.get(snapshot.asOf) / snapshot.states[code].recent.at(-1) - 1) < .001)) {
        throw Error(code + ' 行情探测的收盘点位不一致');
      }
    }
  }
  return { state: 'source_verified', asOf: info.expected, coverage: pairs.length };
}

module.exports = { PATH, LOCK_PATH, STATUS_PATH, clockInfo, normalize, reconcile, publicSnapshot, refresh, readPublic, verifySource };
