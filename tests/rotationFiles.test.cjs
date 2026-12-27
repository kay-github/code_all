const test = require('node:test');
const assert = require('node:assert/strict');
const update = require('../scripts/update-rotation.cjs');
const handler = require('../api/investment-market');
const snapshot = require('../tools/sector-rotation/snapshot.json');
const ledger = require('../tools/sector-rotation/trial-state.json');

test('published rotation and trial serve matching snapshots offline', async () => {
  assert.equal(snapshot.asOf, ledger.asOf);
  assert.ok(ledger.days.length >= 20);
  for (const view of ['sector-rotation','sector-rotation-trial']) {
    const res = { setHeader(){}, end(text){ this.result = JSON.parse(text); } };
    await handler({method:'GET', query:{view}}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.result.asOf, snapshot.asOf);
    assert.equal(res.result.fallback, undefined);
    if (view.endsWith('trial')) assert.equal(res.result.days.length,ledger.days.length);
    await handler({method:'POST', query:{view}}, res);
    assert.equal(res.statusCode, 405);
  }
});
test('same-session refresh makes no requests or writes', async () => {
  const now = new Date(ledger.asOf+'T16:30:00+08:00');
  assert.equal(await update({now,loadSnapshot:assert.fail,loadMarket:assert.fail}),'current');
});
