import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import grid from '../lib/gridService.js';
import http from '../lib/gridHttp.js';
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

test('API 验证会话和请求来源，拒绝跨账号修改与并发覆盖，重试不会重复应用', async () => {
  const rows = new Map();
  const storage = {
    async read(path) { return structuredClone(rows.get(path)); },
    async write(path, value, etag = null) {
      if ((rows.get(path)?.etag ?? null) !== etag) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      rows.set(path, { value: structuredClone(value), etag: randomUUID() });
    },
    isConflict(error) { return error.code === 'conflict'; },
  };
  const service = grid.makeGridService({ store: storage, secret: 'market-opinions-test-secret-at-least-32' });
  const owner = await service.register({ username: 'owner', password: 'local-password' });
  const other = await service.register({ username: 'other', password: 'local-password' });
  const handler = api.makeMarketOpinionsHandler({
    authenticate: request => service.me(http.sessionToken(request)), storage, now: () => Date.parse(at),
  });

  async function call(method, account, body, { origin = 'https://site.test', accountId = account?.user.id } = {}) {
    const headers = { host: 'site.test', origin, 'content-type': 'application/json', 'x-opinions-account': accountId };
    if (account) headers.cookie = `grid_session=${account.token}`;
    const response = { setHeader() {}, end(value) { this.data = JSON.parse(value); } };
    await handler({ method, headers, body }, response);
    return { status: response.statusCode, data: response.data };
  }
  const first = create();
  const op = { operationId: randomUUID(), baseRev: null, operation: first };
  assert.equal((await call('GET')).status, 401);
  assert.equal((await call('PUT', null, op)).status, 401);
  assert.equal((await call('PUT', owner, op, { origin: 'https://unrelated.test' })).status, 403);
  assert.equal((await call('PUT', other, op, { accountId: owner.user.id })).status, 401);
  const results = await Promise.all([
    call('PUT', owner, op),
    call('PUT', owner, { ...op, operationId: randomUUID(), operation: create() }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const original = results.find(result => result.status === 200).data.people[0];
  if (original.id === first.personId) assert.equal((await call('PUT', owner, op)).data.rev, 1);
  const anotherLogin = await service.login({ username: 'owner', password: 'local-password' });
  assert.equal((await call('GET', anotherLogin)).data.people[0].id, original.id);
  assert.deepEqual((await call('GET', other)).data.people, []);
  assert.deepEqual(await service.pull(anotherLogin.token), { kind: 'empty' });
  const move = {
    operationId: randomUUID(), baseRev: 1,
    operation: { action: 'move', personId: original.id, target: { camp: 'bear', anchorId: null, side: 'after' } },
  };
  const saved = await call('PUT', owner, move);
  const repeated = await call('PUT', owner, move);
  assert.deepEqual(saved, repeated);
  assert.equal(repeated.data.people[0].history.length, 1);
  assert.equal(repeated.data.people[0].camp, 'bear');
});
