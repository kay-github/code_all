import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { topRadarDate } from '../scripts/market-watchdog.mjs';

const load = file => JSON.parse(readFileSync(new URL('../apps/top-radar/data/' + file, import.meta.url), 'utf8'));

test('发布和推送前核对雷达、逃命顶与每个板块详情的交易日和信号', () => {
  const summary = load('summary.json');
  const shadow = load('escape_shadow.json');
  const day = topRadarDate(summary);
  assert.ok(day);
  assert.equal(topRadarDate(shadow, true), day);
  for (const [rows, entries] of [[summary.escape_references, shadow.references], [summary.sectors, shadow.sectors]]) {
    assert.equal(entries.length, rows.length);
    for (const row of rows) {
      const entry = entries.find(item => item.id === row.id);
      assert.equal(row.as_of, day, row.id);
      assert.equal(entry?.as_of, day, row.id);
      assert.equal(entry.state, row.escape_state ?? row.state, row.id);
    }
  }
  for (const row of summary.sectors) {
    const detail = load('sectors/' + row.id + '.json');
    assert.equal(detail.latest.date, day, row.id);
    assert.equal(detail.latest.tier, row.tier, row.id);
    assert.equal(detail.escape.latest.as_of, day, row.id);
    assert.equal(detail.escape.latest.state, row.escape_state, row.id);
  }
});

test('新增板块各用 20 只独立样本，主雷达与逃命顶均纳入监测', () => {
  const registry = load('../registry.json');
  const summary = load('summary.json');
  const shadow = load('escape_shadow.json');
  for (const [id, name] of Object.entries({
    food_beverage: '食品饮料', robotics: '机器人', cybersecurity: '网络安全',
  })) {
    const config = registry.sectors.find(s => s.id === id);
    assert.equal(config?.name, name);
    assert.ok(config.enabled && config.push.enabled && config.push.escape, id);
    const pool = load('../' + config.pool);
    assert.equal(pool.id, id);
    const codes = [...pool.core, ...pool.ext].map(s => s.code);
    assert.equal(codes.length, 20);
    assert.equal(new Set(codes).size, codes.length);
    assert.ok(codes.every(code => /^\d{6}$/.test(code)));
    assert.ok(pool.leaders.length && pool.leaders.every(code => codes.includes(code)));
    const row = summary.sectors.find(s => s.id === id);
    assert.ok(row?.coverage >= 0.85 && !row.stale, id);
    assert.equal(shadow.sectors.find(s => s.id === id)?.escape_push, row.escape_push, id);
  }
});
