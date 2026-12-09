const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const seed = require('../lib/indexTurnSeed.json');
const { REGISTRY, VERSION, initialState, consume } = require('../lib/indexTurnModel');
const { PATH, clockInfo, normalize, refresh, readPublic, verifySource } = require('../lib/indexTurnService');
const { acceptReceipt, archiveNew, notify, publicBatch, publicFirst } = require('../lib/indexTurnNotices');
const { advanceResearch, publicResearch } = require('../lib/indexTurnResearch');

test('observes both directions only as they enter the frozen alert band', () => {
  function runs(prices) {
    let state = initialState();
    return prices.map((price, i) => {
      state = consume(state, `2026-11-${String(i + 1).padStart(2, '0')}`, price);
      return state.signal;
    });
  }
  assert.deepEqual(runs([100, 116, 120, 118, 115, 114, 111, 109, 108, 107]), [
    null, null, null, null, null, null, null, 'down', null, null,
  ]);
  assert.deepEqual(runs([120, 100, 95, 96, 98, 99, 102, 104, 105]), [
    null, null, null, null, null, null, null, 'up', null,
  ]);
});

test('uses the most recent completed Beijing session and discards unclosed price bars', () => {
  assert.equal(clockInfo(new Date('2026-12-09T07:00:00Z')).expected, '2026-12-08');
  assert.equal(clockInfo(new Date('2026-12-09T07:16:00Z')).expected, '2026-12-09');
  assert.equal(clockInfo(new Date('2026-12-12T09:00:00Z')).expected, '2026-12-11');
  const row = ['2026-12-08', '100', '105'];
  const today = ['2026-12-09', '105', '108'];
  const payload = { data: { sh000001: { day: [row, today] } } };
  assert.deepEqual([...normalize(payload, 'sh000001', '2026-12-08')], [['2026-12-08', 105]]);
});

function memoryStore() {
  const records = new Map();
  let increment = 0;
  return {
    async read(key) { return records.get(key) ?? null; },
    async write(key, value, etag = null) {
      if ((records.get(key)?.etag ?? null) !== etag) throw Object.assign(Error('conflict'), { code: 'conflict' });
      const record = { etag: String(++increment), value: structuredClone(value) };
      records.set(key, record);
      return record;
    },
    async remove(key, etag) {
      assert.equal(records.get(key)?.etag, etag);
      records.delete(key);
    },
    isConflict(error) { return error?.code === 'conflict'; },
  };
}

test('a full same-day close advances state only once and notifies only the triggered index', async () => {
  const store = memoryStore();
  const start = structuredClone(seed);
  const target = start.states['000300'];
  const high = { date: '2026-12-01', close: 4400, bar: target.bar - 5 };
  Object.assign(target, {
    phase: 1, high, recent: Array(5).fill(4130), active: null, signal: null,
    lastBars: { up: target.bar - 40, down: target.bar - 40 },
  });
  const date = '2026-12-09';
  const now = new Date(date + 'T08:10:00Z');
  const sent = [];
  const send = async payload => (sent.push(payload), { serial: 'accepted-for-test' });
  const fetcher = async url => {
    const symbol = new URL(url).searchParams.get('param').split(',')[0];
    const previous = start.states[symbol.slice(2)].recent.at(-1);
    const rows = [[start.asOf, previous, previous], [date, previous, symbol === 'sh000300' ? 3980 : previous]];
    return Response.json({ data: { [symbol]: { day: rows } } });
  };
  const options = { store, seed: start, send, now, fetcher };
  const first = await refresh(options);
  assert.equal(first.asOf, date);
  assert.equal(first.signals, 1);
  assert.equal(first.delivery, 'accepted');
  const second = await refresh(options);
  assert.equal(second.delivery, 'accepted');
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /沪深300 · 下跌风险/);
  const { summary } = await readPublic(options);
  assert.equal(summary.indexes.length, REGISTRY.length);
  assert.equal(summary.version, VERSION);
  const { status, sha256, ...snapshot } = summary;
  assert.equal(status.state, 'current');
  assert.equal(createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'), sha256);
  assert.equal((await store.read(PATH)).value.asOf, date);
});

test('a missing index prior to the publishing deadline leaves the entire snapshot intact and stays quiet', async () => {
  const store = memoryStore();
  const date = '2026-12-09';
  const now = new Date(date + 'T07:40:00Z');
  const send = async () => { throw Error('must not send'); };
  const fetcher = async url => {
    const symbol = new URL(url).searchParams.get('param').split(',')[0];
    const close = seed.states[symbol.slice(2)].recent.at(-1);
    const rows = [[seed.asOf, close, close]];
    if (symbol !== 'sh000852') rows.push([date, close, close]);
    return Response.json({ data: { [symbol]: { day: rows } } });
  };
  const options = { store, seed, send, fetcher, now };
  const result = await refresh(options);
  assert.equal(result.state, 'source_pending');
  assert.equal(result.asOf, seed.asOf);
  assert.equal(await store.read(PATH), null);
});

test('the production source probe checks all closes without persisting a snapshot', async () => {
  const store = memoryStore();
  const now = new Date('2026-12-09T06:30:00Z');
  const fetcher = async url => {
    const code = new URL(url).searchParams.get('param').split(',')[0];
    const close = seed.states[code.slice(2)].recent.at(-1);
    return Response.json({ data: { [code]: { day: [[seed.asOf, close, close]] } } });
  };
  assert.deepEqual(await verifySource({ store, seed, now, fetcher }), {
    state: 'source_verified', asOf: seed.asOf, coverage: REGISTRY.length,
  });
  assert.equal(await store.read(PATH), null);
});

test('first live alert remains dated, and provider acceptance is distinct from a valid delivered callback', async () => {
  const store = memoryStore();
  const date = '2026-12-10';
  const now = new Date(date + 'T08:18:00Z');
  const event = { code: '000300', name: '沪深300', date, direction: 'down', close: 3990,
    distance: -.092, momentum: -.028, extremeDate: '2026-11-30', extremeAge: 8 };
  const snapshot = { ...seed, asOf: date, generatedAt: now.toISOString(), recent: [event] };
  await archiveNew(store, snapshot, [event]);
  assert.equal((await publicFirst(store, seed, now)).state, 'watching');
  assert.equal((await publicFirst(store, snapshot, now)).signals[0].code, '000300');
  let sent = 0;
  let parameters;
  const send = async packet => {
    sent++;
    assert.match(packet.content, /bianpan\/alert\?date=2026-12-10/);
    assert.match(packet.content, /下跌风险/);
    parameters = Object.fromEntries(new URL(packet.callbackUrl).searchParams.entries());
    return { serial: 'sample_serial' };
  };
  assert.equal(await notify(store, snapshot, date, send, now), 'accepted');
  assert.equal((await publicBatch(store, snapshot, date)).delivery.state, 'accepted');
  const callback = { ...parameters, body: { event: 'message_complate',
    messageInfo: { shortCode: 'sample_serial', sendStatus: 2 } }, now };
  assert.equal(await acceptReceipt(store, { ...callback, key: 'x'.repeat(43) }), 401);
  assert.equal(await acceptReceipt(store, callback), 200);
  assert.equal(await acceptReceipt(store, callback), 200);
  const first = await publicFirst(store, { ...snapshot, asOf: '2027-01-05', recent: [] });
  assert.equal(first.date, date);
  assert.equal(first.delivery.state, 'sent');
  assert.equal(first.delivery.serial, undefined);
  assert.equal(first.delivery.digest, undefined);
  assert.equal(await notify(store, snapshot, date, send, now), 'sent');
  assert.equal(sent, 1);
});

test('a correlated callback that arrives before the send response cannot be overwritten by acceptance', async () => {
  const store = memoryStore();
  const date = '2026-12-10';
  const snapshot = { ...seed, asOf: date, recent: [{ code: '000300', name: '沪深300', date,
    direction: 'up', close: 4010, distance: .09, momentum: .03 }] };
  const now = new Date(date + 'T08:18:00Z');
  const send = async packet => {
    const parameters = Object.fromEntries(new URL(packet.callbackUrl).searchParams.entries());
    assert.equal(await acceptReceipt(store, { ...parameters, now, body: { event: 'message_complate',
      messageInfo: { shortCode: 'early_serial', sendStatus: 3 } } }), 200);
    return { serial: 'early_serial' };
  };
  assert.equal(await notify(store, snapshot, date, send, now), 'failed');
  assert.equal((await publicBatch(store, snapshot, date)).delivery.state, 'failed');
});

test('live research counts a turn once, and matures a successful alert only after 63 sessions', () => {
  const state = (bar, phase, close, peakBar = 0) => ({
    bar, phase, recent: [close], high: { bar: peakBar }, low: { bar: peakBar },
  });
  const pack = row => ({ '000300': row });
  const first = pack(state(0, 1, 110));
  let result = advanceResearch(null, first, first, '2026-12-10', []);
  const previous = pack(state(20, 1, 100, 12));
  result = advanceResearch(result, previous, previous, '2027-01-08',
    [{ code: '000300', direction: 'down', close: 100 }]);
  result = advanceResearch(result, previous, pack(state(27, -1, 95, 27)), '2027-01-19', []);
  assert.equal(result.totals.down.turns, 1);
  assert.equal(result.totals.down.covered, 1);
  assert.equal(result.totals.down.alerts, 0);
  const horizon = pack(state(83, -1, 98, 27));
  result = advanceResearch(result, horizon, horizon, '2027-04-12', []);
  assert.deepEqual(publicResearch(result).outcomes.down, { alerts: 1, matched: 1, turns: 1, covered: 1 });
  assert.equal(result.pending.length, 0);
  assert.ok(result.weekly.length);
});
