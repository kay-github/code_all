const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', 'tools', 'bs');
const routes = require('../vercel.json').routes;
const host = '1.688680.xyz';

function loadData() {
  const sandbox = { window: null };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'data.js'), 'utf8'), sandbox, { filename: 'data.js' });
  return sandbox.BS_DATA;
}

test('/bs route on main host only, before filesystem, with strict CSP like /sk', () => {
  const route = routes.find(r => r.dest === '/tools/bs/index.html');
  assert.ok(route, 'missing /bs dest route');
  assert.equal(route.has[0].value, host);
  assert.ok(new RegExp(route.src).test('/bs'));
  assert.ok(new RegExp(route.src).test('/bs/'));
  assert.ok(new RegExp(route.src).test('/bs/index.html'));
  assert.ok(routes.indexOf(route) < routes.findIndex(r => r.handle === 'filesystem'));
  const hdr = routes.find(r => r.continue === true && /bs/.test(r.src) && r.headers && r.headers['Content-Security-Policy']);
  assert.ok(hdr, 'missing /bs CSP rule');
  assert.ok(new RegExp(hdr.src).test('/bs'));
  assert.ok(new RegExp(hdr.src).test('/bs/bs.js'));
  assert.ok(new RegExp(hdr.src).test('/tools/bs/index.html'));
  assert.match(hdr.headers['Content-Security-Policy'], /script-src 'self'/);
  assert.match(hdr.headers['Content-Security-Policy'], /style-src 'self'/);
  assert.ok(!require('../assets/site-defaults').items.some(i => String(i.url).endsWith('/bs')));
});

test('/bs page is CSP-safe: no inline script or style, only same-origin assets', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'no inline script');
  assert.doesNotMatch(html, /<style[\s>]|\sstyle=["']/i, 'no inline style');
  for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    const src = m[1].split('?')[0];
    if (src.startsWith('/tools/bs/')) assert.ok(fs.existsSync(path.join(root, src.slice('/tools/bs/'.length))), src);
    else assert.ok(src.startsWith('/assets/'), src);
  }
  for (const m of html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g)) {
    assert.match(m[1], /^\/assets\/|\/tools\/bs\/bs\.css/);
  }
  const js = fs.readFileSync(path.join(root, 'bs.js'), 'utf8');
  new vm.Script(js, { filename: 'bs.js' });
  assert.doesNotMatch(js, /\sstyle=["']/, 'no inline style attributes in generated HTML');
  assert.doesNotMatch(js, /\.style\./, 'no CSSOM inline style writes (CSP style-src self)');
  assert.doesNotMatch(js, /https?:\/\//, 'no remote URLs in bs.js');
  const css = fs.readFileSync(path.join(root, 'bs.css'), 'utf8');
  assert.ok(!/url\(\s*['"]?https?:/i.test(css), 'no remote assets in css');
  assert.ok(!/@import/i.test(css), 'no css @import');
});

test('short-answer pack: 72 items = 单选 42 + 判断 11 + 简短主观题 19 (<60 chars)', () => {
  const d = loadData();
  assert.equal(d.meta.course, '14070 企业运营管理');
  assert.equal(d.meta.generated, '2026-12-25');
  assert.deepEqual(JSON.parse(JSON.stringify(d.meta.counts)), { choice: 42, judge: 11, fill: 11, term: 6, short: 2, essay: 0, subjective: 19, objective: 53, total: 72 });
  assert.deepEqual(JSON.parse(JSON.stringify(d.meta.countsFull)), { choice: 42, judge: 11, fill: 11, term: 11, short: 9, essay: 3, subjective: 34, objective: 53, total: 87 });
  assert.equal(d.choice.length, 42);
  assert.equal(d.judge.length, 11);
  assert.equal(d.subjective.length, 19);
  assert.equal(d.subjectiveFull.length, 34);
  assert.equal(d.meta.selection.dropped.length, 15);
  assert.deepEqual(Array.from(d.meta.selection.dropped, x => x.no), ['名解-03', '名解-05', '名解-06', '名解-07', '名解-08', '简答-01', '简答-02', '简答-03', '简答-04', '简答-05', '简答-07', '简答-08', '论述-01', '论述-02', '论述-03']);
  assert.ok(d.meta.selection.dropped.every(x => x.chars >= 60), 'dropped items are all >= 60 chars');
});

test('choice + judge data: unique ids, 4 options, answers valid and consistent', () => {
  const d = loadData();
  const ids = new Set();
  const titles = new Set();
  for (const q of d.choice) {
    assert.match(q.id, /^c\d{2}$/);
    assert.ok(!ids.has(q.id), 'dup id ' + q.id); ids.add(q.id);
    assert.ok(!titles.has(q.title), 'dup title ' + q.title); titles.add(q.title);
    assert.equal(q.options.length, 4, q.id);
    assert.ok(q.options.every(o => typeof o === 'string' && o.length > 0 && o.length <= 24), q.id);
    assert.equal(new Set(q.options).size, 4, q.id);
    assert.ok(Number.isInteger(q.ans) && q.ans >= 0 && q.ans <= 3, q.id);
    assert.equal(q.score, 2);
  }
  assert.deepEqual(d.choice.map(q => q.ans).reduce((a, i) => { a[i] = (a[i] || 0) + 1; return a; }, {}), { 0: 7, 1: 11, 2: 15, 3: 9 });
  for (const q of d.judge) {
    assert.match(q.id, /^j\d{2}$/);
    assert.ok(!ids.has(q.id), 'dup id ' + q.id); ids.add(q.id);
    assert.ok(!titles.has(q.title), 'dup title ' + q.title); titles.add(q.title);
    assert.equal(typeof q.ans, 'boolean', q.id);
    assert.equal(q.score, 2);
  }
  assert.equal(d.judge.filter(q => q.ans === true).length, 6);
  assert.equal(d.judge.filter(q => q.ans === false).length, 5);
  // spot checks against the platform bank
  assert.equal(d.choice[0].itemId, 27206);
  assert.equal(d.choice[0].ans, 2);
  assert.equal(d.judge[0].itemId, 27266);
  assert.equal(d.judge[0].ans, true);
});

test('short subjective items only: 填空 11 + 名解 6 + 简答 2, all <60 chars; full list keeps 34', () => {
  const d = loadData();
  const ids = new Set();
  const byKind = { fill: [], term: [], short: [] };
  for (const q of d.subjective) {
    assert.ok(!ids.has(q.id), 'dup id ' + q.id); ids.add(q.id);
    assert.ok(byKind[q.kind], q.kind);
    byKind[q.kind].push(q);
    assert.ok(q.title && q.answer, q.id);
    const n = q.answer.replace(/\s+/g, '').length;
    assert.equal(q.chars, n, q.id);
    assert.notEqual(q.kind, 'essay');
    assert.ok(q.chars < 60, q.id + ' should be <60 chars, got ' + q.chars);
  }
  assert.deepEqual(byKind.fill.map(q => q.id), ['fill-01', 'fill-02', 'fill-03', 'fill-04', 'fill-05', 'fill-06', 'fill-07', 'fill-08', 'fill-09', 'fill-10', 'fill-11']);
  assert.deepEqual(byKind.term.map(q => q.id), ['term-01', 'term-02', 'term-04', 'term-09', 'term-10', 'term-11']);
  assert.deepEqual(byKind.short.map(q => q.id), ['short-06', 'short-09']);
  assert.ok(byKind.fill.every(q => q.chars <= 8 && q.title.includes('（　　）')), '填空 answers 3-7 chars with a blank');
  assert.ok(byKind.term.every(q => q.chars < 60), '名解 < 60 chars');
  assert.ok(byKind.short.every(q => q.chars < 60), '简答 < 60 chars');
  assert.ok(d.subjective.every(q => q.answer.length > 0 && !/^\s*$/.test(q.answer)));
  // spot checks
  assert.equal(byKind.fill[0].answer, '有形磨损');
  assert.equal(byKind.term.find(q => q.id === 'term-01').answer, '顾客愿意付费的活动');
  assert.equal(byKind.term.find(q => q.id === 'term-10').answer, '任何系统至少存在一个约束，而系统整体绩效完全由该约束决定');
  assert.equal(byKind.short.find(q => q.id === 'short-06').answer, '适时适量生产、质量保证、全员参与、拉动式生产');
  assert.equal(byKind.short.find(q => q.id === 'short-09').answer, '降低原材料成本、提高生产效率、减少浪费、优化管理流程、降低设备采购成本');
  // 只收 <60 字：被剔除的最短一道也 ≥60 字
  const keptMax = Math.max(...d.subjective.map(q => q.chars));
  assert.ok(d.meta.selection.dropped.every(x => x.chars >= 60), 'dropped items are all >= 60 chars');
  assert.ok(keptMax < 60, 'kept max ' + keptMax);
  // 全量主观题（一览“全量”模式）：34 道 = 填空 11 + 名解 11 + 简答 9 + 论述 3
  assert.deepEqual(d.subjectiveFull.filter(q => q.kind === 'fill').length, 11);
  assert.deepEqual(d.subjectiveFull.filter(q => q.kind === 'term').length, 11);
  assert.deepEqual(d.subjectiveFull.filter(q => q.kind === 'short').length, 9);
  assert.deepEqual(d.subjectiveFull.filter(q => q.kind === 'essay').length, 3);
  assert.deepEqual(Array.from(d.subjectiveFull.filter(q => q.kind === 'essay'), q => q.id), ['essay-01', 'essay-02', 'essay-03']);
  for (const q of d.subjectiveFull) {
    assert.ok(q.id && q.kind && q.label && q.title && q.answer, 'full item fields');
    assert.equal(q.chars, q.answer.replace(/\s+/g, '').length, q.id);
  }
  // 速记版每道题都能在全量里找到同一道
  const fullById = new Map(d.subjectiveFull.map(q => [q.id, q]));
  for (const q of d.subjective) {
    assert.ok(fullById.has(q.id), 'full missing ' + q.id);
    assert.equal(fullById.get(q.id).answer, q.answer, 'answer mismatch ' + q.id);
  }
});

test('bs.js wires the interactive pieces (tabs, quiz, self-rating, wrongbook, storage)', () => {
  const js = fs.readFileSync(path.join(root, 'bs.js'), 'utf8');
  for (const needle of ['bs14070:v1', 'data-act="pick"', 'data-act="reveal"', 'data-act="rate"', 'data-act="goto-item"', 'data-act="shuffle"', 'data-act="mix-new"', 'data-act="reset"', 'data-act="copy"', 'bs-typein', 'localStorage.setItem', 'hashchange', 'ArrowRight', 'ToolSiteTheme', 'showToast', 'navigator.clipboard', 'execCommand']) {
    assert.ok(js.includes(needle), 'missing hook: ' + needle);
  }
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /\/tools\/bs\/data\.js\?v=\d+/);
  assert.match(html, /\/tools\/bs\/bs\.js\?v=\d+/);
  assert.match(html, /\/tools\/bs\/bs\.css\?v=\d+/);
});

test('overview tab: PDF-style full read with jump TOC + quick answer table', () => {
  const js = fs.readFileSync(path.join(root, 'bs.js'), 'utf8');
  assert.match(js, /var ROUTES = \[[^\]]*'overview'/, 'overview route missing');
  for (const needle of ['function viewOverview', 'function ovChoiceList', 'function ovJudgeList', 'function ovSubList', 'function ovQuickTable', 'function ovJump', 'function ovTop', 'data-act="ov-jump"', 'data-act="ov-top"', 'data-act="ov-mode"', 'data-act="copy"', 'id="ov-toc"', 'bs-ov-key-ans', 'bs-ov-verdict', 'bs-ov-a', 'bs-ov-modes', 'bs-ov-mode', 'bs-copytag', 'SUB_FULL', 'overviewFull', '答案速查表', '↑ 回目录']) {
    assert.ok(js.includes(needle), 'missing overview hook: ' + needle);
  }
  for (const id of ['ov-choice', 'ov-judge', 'ov-fill', 'ov-term', 'ov-short', 'ov-essay', 'ov-quick']) {
    assert.ok(js.includes("'" + id + "'"), 'missing overview section ' + id);
  }
  assert.ok(js.includes("data-act=\"copy\""), 'copy hook missing');
  assert.ok(js.includes("data-act=\"ov-mode\""), 'overview mode switch missing');
  assert.ok(js.includes('id="ov-\' + q.id'), 'overview question anchors missing');
  assert.ok(js.includes('data-target="ov-\' + q.id'), 'quick-table jump targets missing');
  assert.ok(js.includes('href="#/overview"'), 'home entry to overview missing');
  // 6 tabs: 首页 / 单选 / 判断 / 主观 / 一览 / 错题
  assert.match(js, /\{ r: 'overview', label: '一览' \}/);
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /\/tools\/bs\/bs\.js\?v=3/);
  assert.match(html, /\/tools\/bs\/bs\.css\?v=3/);
  assert.match(html, /\/tools\/bs\/data\.js\?v=2/);
  assert.match(html, /id="bs-toast"/);
  assert.match(html, /72 题/);
  assert.doesNotMatch(html, /74 题/);
});