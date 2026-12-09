import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import api from '../lib/marketOpinionsApi.js';
import { applyOperation, exportBoard, readImport, statistics } from '../tools/market-opinions/model.mjs';

const at = '2026-12-09T02:00:00.000Z';
const later = '2026-12-09T03:00:00.000Z';
const fields = (camp = 'bull') => ({
  name: '测试人物', camp, opinion: '第一行\n第二行', levels: [{ label: '支撑位', value: 3800.5 }],
});
const create = (id = randomUUID(), camp) => ({ action: 'create', personId: id, fields: fields(camp) });

test('观点、点位和阵营写入历史，排序保留观点时间', () => {
  const first = create();
  const second = create(undefined, 'neutral');
  let people = applyOperation([], first, at);
  people = applyOperation(people, second, at);
  const updated = { ...fields(), opinion: '新观点', levels: [{ label: '目标位', value: 4200 }] };
  people = applyOperation(people, { action: 'edit', personId: first.personId, fields: updated }, later);
  const moved = {
    action: 'move', personId: first.personId, target: { camp: 'neutral', anchorId: second.personId, side: 'after' },
  };
  people = applyOperation(people, moved, later);
  people = applyOperation(people, { ...moved, target: { ...moved.target, side: 'before' } }, at);
  assert.deepEqual(people.map(person => person.id), [first.personId, second.personId]);
  assert.equal(people[0].updatedAt, later);
  assert.deepEqual(people[0].history, [
    { at: later, before: { camp: 'bull', opinion: fields().opinion, levels: fields().levels }, after: { camp: 'bull', opinion: updated.opinion, levels: updated.levels } },
    { at: later, before: { camp: 'bull', opinion: updated.opinion, levels: updated.levels }, after: { camp: 'neutral', opinion: updated.opinion, levels: updated.levels } },
  ]);
  assert.deepEqual(statistics(people), { counts: { bull: 0, neutral: 2, bear: 0 }, total: 2, sentiment: 0 });
  assert.equal(statistics([]).sentiment, null);
  assert.equal(statistics(applyOperation([], create(undefined, 'bear'), at)).sentiment, -100);
});

test('JSON 往返保留顺序和历史，校验失败或 ID 冲突时保留已有数据', () => {
  const first = create();
  const second = create(undefined, 'bear');
  const people = applyOperation([], first, at);
  const incoming = applyOperation([{ ...people[0], name: '不能覆盖' }], second, later);
  const json = JSON.parse(JSON.stringify(exportBoard(incoming)));
  assert.deepEqual(readImport(json), incoming);
  assert.deepEqual(applyOperation(people, { action: 'import', backup: json }, later), [...people, incoming[1]]);
  assert.deepEqual(applyOperation(people, { action: 'delete', personId: first.personId }, later), []);
  assert.throws(() => readImport(exportBoard([people[0], people[0]])), /重复/);
  assert.throws(() => readImport(exportBoard([{ ...people[0], levels: [{ label: '点位', value: '10' }] }])), /有效数字/);
  assert.throws(() => readImport(exportBoard([{ ...people[0], history: [{ at, before: null }] }])), /JSON 对象/);
  assert.throws(() => readImport({ format: 'other', version: 1, people }), /本看板导出/);
});

test('访客共享同一份看板，写入检验来源和版本，重试不会重复应用', async () => {
  const oldPath = `market-opinions/v1/accounts/${randomUUID()}.json`;
  const privateRow = { value: { rev: 1, people: applyOperation([], create(), at) }, etag: randomUUID() };
  const rows = new Map([[oldPath, privateRow]]);
  const storage = {
    async read(path) { return structuredClone(rows.get(path)); },
    async write(path, value, etag = null) {
      if ((rows.get(path)?.etag ?? null) !== etag) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      rows.set(path, { value: structuredClone(value), etag: randomUUID() });
    },
    isConflict(error) { return error.code === 'conflict'; },
  };
  const handler = api.makeMarketOpinionsHandler({ storage, now: () => Date.parse(at) });

  async function call(method, body, { origin = 'https://site.test', cookie } = {}) {
    const headers = { host: 'site.test', origin, 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    const response = { setHeader() {}, end(value) { this.data = JSON.parse(value); } };
    await handler({ method, headers, body }, response);
    return { status: response.statusCode, data: response.data };
  }
  const first = create();
  const op = { operationId: randomUUID(), baseRev: null, operation: first };
  assert.deepEqual(await call('GET'), { status: 200, data: { rev: null, people: [] } });
  assert.equal((await call('PUT', op, { origin: 'https://unrelated.test' })).status, 403);
  const results = await Promise.all([
    call('PUT', op),
    call('PUT', { ...op, operationId: randomUUID(), operation: create() }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const original = results.find(result => result.status === 200).data.people[0];
  if (original.id === first.personId) assert.equal((await call('PUT', op)).data.rev, 1);
  assert.equal((await call('GET')).data.people[0].id, original.id);
  assert.equal((await call('GET', undefined, { cookie: 'grid_session=expired' })).data.people[0].id, original.id);
  const move = {
    operationId: randomUUID(), baseRev: 1,
    operation: { action: 'move', personId: original.id, target: { camp: 'bear', anchorId: null, side: 'after' } },
  };
  const saved = await call('PUT', move);
  const repeated = await call('PUT', move);
  assert.deepEqual(saved, repeated);
  assert.equal(repeated.data.people[0].history.length, 1);
  assert.equal(repeated.data.people[0].camp, 'bear');
  assert.deepEqual(rows.get(oldPath), privateRow);
});
