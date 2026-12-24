const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const handler = require('../api/site/config');
const routes = require('../vercel.json').routes;
const host = '1.688680.xyz';

const root = path.join(__dirname, '..', 'tools', 'sk');

async function send(method, headers = {}, query = {}, body) {
  const response = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(v) { this.data = v; } };
  await handler({ method, body, query: { study: '1', ...query }, headers: { host, origin: 'https://' + host, ...headers } }, response);
  return response;
}

function loadData() {
  const sandbox = {};
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['course.js', 'papers.js', 'practice.js', 'recite.js', 'sprint.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'data', file), 'utf8'), sandbox, { filename: file });
  }
  return sandbox;
}

test('public study route on main host only, not linked from defaults', () => {
  const route = routes.find(r => r.dest === '/tools/sk/index.html');
  assert.equal(route.has[0].value, host);
  assert.ok(new RegExp(route.src).test('/sk'));
  assert.ok(routes.indexOf(route) < routes.findIndex(r => r.handle === 'filesystem'));
  assert.ok(!require('../assets/site-defaults').items.some(i => i.url.endsWith('/sk')));
});

test('legacy encrypted study endpoint is retired with 410, no password and no upstream fetch', async () => {
  const orig = global.fetch;
  let called = 0;
  global.fetch = () => { called++; throw Error('unreachable'); };
  try {
    for (const [method, headers] of [['GET', {}], ['POST', {}], ['POST', { 'x-study-proof': '0'.repeat(64) }], ['POST', { origin: 'https://other.test' }]]) {
      const result = await send(method, headers, method === 'POST' ? { sync: '1' } : {});
      assert.equal(result.statusCode, 410);
      assert.match(result.headers['Cache-Control'], /no-store/);
      assert.equal(result.headers['X-Study-Envelope'], undefined);
      assert.doesNotMatch(String(result.data), /password|passwordHash|STUDY_SERVICE/i);
    }
    assert.equal(called, 0);
  } finally { global.fetch = orig; }
});

test('study site is public, password-free and CSP-safe', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /type=["']password["']|id=["']gate|学习密码/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'no inline script');
  assert.doesNotMatch(html, /<style[\s>]|\sstyle=["']/i, 'no inline style');
  for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    const src = m[1].split('?')[0];
    if (src.startsWith('/tools/sk/')) assert.ok(fs.existsSync(path.join(root, src.slice('/tools/sk/'.length))), src);
  }
  for (const m of html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g)) {
    assert.match(m[1], /^\/assets\/|\/tools\/sk\/style\.css/);
  }
  const js = fs.readFileSync(path.join(root, 'study.js'), 'utf8');
  new vm.Script(js, { filename: 'study.js' });
  assert.doesNotMatch(js, /\sstyle=["']/, 'no inline style attributes in generated HTML');
  assert.doesNotMatch(js, /X-Study-Proof|STUDY_PASSWORD|openStudy|decrypt\(/i, 'no password gate or crypto pack code');
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
  assert.ok(!/url\(\s*['"]?https?:/i.test(css), 'no remote assets in css');
});

test('study data covers the official textbook chapters, public papers and chapter practice', () => {
  const w = loadData();
  const course = w.SK_COURSE, papers = w.SK_PAPERS, practice = w.SK_PRACTICE;
  assert.equal(course.meta.code, '14070');
  assert.equal(course.meta.major.includes('W530601'), true);
  assert.equal(course.meta.textbook.authors.includes('王磊'), true);
  assert.equal(course.meta.textbook.isbn, '9787512138612');
  assert.equal(course.chapters.length, 12);
  assert.deepEqual(Array.from(course.chapters.map(c => c.no)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(course.chapters.reduce((a, c) => a + c.sections.length, 0), 38);
  assert.equal(course.meta.verification.status, 'pass');
  assert.ok(course.chapters.every(c => c.points.length >= 7 && c.sections.length >= 2 && c.pages && c.intro && c.tips.length));
  assert.ok(course.sources.length >= 18);
  assert.ok(course.formulas.length >= 6);
  assert.ok(course.plan.length >= 5);
  assert.equal(course.flow.length, 6);
  assert.ok(course.flow.every(f => f.title && f.desc && f.label && f.to.startsWith('#/')));

  assert.equal(papers.length, 4);
  const ids = new Set();
  let total = 0;
  for (const p of papers) {
    assert.ok(p.name && p.note && p.sourceUrl.startsWith('https://'));
    for (const s of p.sections) {
      for (const q of s.questions) {
        total++;
        assert.ok(!ids.has(q.id), 'duplicate id ' + q.id);
        ids.add(q.id);
        assert.ok(q.q && q.answer && q.exp, q.id);
        if (q.options) {
          assert.ok(q.options.length === 4 || (q.options.length === 2 && q.options[0] === '正确'));
          assert.match(q.answer, /^[A-D]$/);
        }
      }
    }
  }
  assert.equal(total, 154);
  assert.equal(papers[0].sections.reduce((a, s) => a + s.questions.length, 0), 41);
  assert.equal(papers[1].sections.reduce((a, s) => a + s.questions.length, 0), 41);
  assert.equal(papers[2].sections.reduce((a, s) => a + s.questions.length, 0), 41);
  assert.equal(papers[3].sections.reduce((a, s) => a + s.questions.length, 0), 31);

  const chIds = new Set(course.chapters.map(c => c.id));
  assert.equal(practice.singles.length, 62);
  assert.equal(practice.judges.length, 24);
  assert.equal(practice.calcs.length, 5);
  for (const q of practice.singles) {
    assert.ok(chIds.has(q.chapter) && q.options.length === 4 && /^[A-D]$/.test(q.answer) && q.exp, q.id);
  }
  for (const q of practice.judges) {
    assert.ok(chIds.has(q.chapter) && /^[AB]$/.test(q.answer) && q.exp, q.id);
  }
  for (const q of practice.calcs) {
    assert.ok(chIds.has(q.chapter) && q.q && q.answer && q.exp, q.id);
  }
  const perChapter = {};
  for (const q of [...practice.singles, ...practice.judges]) perChapter[q.chapter] = (perChapter[q.chapter] || 0) + 1;
  for (const id of chIds) assert.equal(perChapter[id], id === 'ch11' ? 9 : 7, 'chapter practice count ' + id);

  const recite = w.SK_RECITE;
  assert.ok(recite.meta.intro && recite.items.length >= 50);
  const rIds = new Set();
  for (const it of recite.items) {
    assert.ok(!rIds.has(it.id), 'duplicate recite id ' + it.id);
    rIds.add(it.id);
    assert.ok(chIds.has(it.chapter) && it.type && it.q && it.a && it.tip, it.id);
  }
  const paperSubj = papers.reduce((a, p) => a + p.sections.reduce((b, s) => b + (s.questions[0].options ? 0 : s.questions.length), 0), 0);
  assert.equal(paperSubj, 44);
});

test('sprint pack cleans four local files, keeps 74 answered quiz and hides 18 missing-answer items', () => {
  const w = loadData();
  const s = w.SK_SPRINT;
  assert.ok(s && s.meta && s.meta.align.includes('王磊'));
  assert.ok(s.meta.answerNote.includes('74') && s.meta.answerNote.includes('18') && s.meta.answerNote.includes('隐藏'));
  assert.ok(s.meta.hiddenNote.includes('18') && s.meta.hiddenNote.includes('隐藏'));
  assert.ok(s.meta.blankNote.includes('空白'));
  assert.deepEqual(Array.from(s.meta.sourceFiles, f => f.name), [
    '14070企业运营管理-速记宝典.pdf',
    '【补漏百题斩】企业运营管理（海南）.pdf',
    '冲刺演示文稿1.pptx',
    '主观题冲刺串讲上下.pptx'
  ]);

  assert.equal(s.recite.length, 22);
  const reciteIds = new Set();
  for (const it of s.recite) {
    assert.ok(!reciteIds.has(it.id), 'duplicate sprint recite id ' + it.id);
    reciteIds.add(it.id);
    assert.match(it.id, /^sp-rc-\d{2}$/);
    assert.ok(['ch01', 'ch02', 'ch03', 'ch04', 'ch05', 'ch06', 'ch07', 'ch08', 'ch09'].includes(it.chapter));
    assert.ok(it.q && it.a && !it.a.includes('BDR00758'), it.id);
  }

  assert.equal(s.bank.length, 120);
  const bankIds = new Set();
  const bankTypes = { single: 0, multi: 0, short: 0 };
  for (let i = 0; i < s.bank.length; i++) {
    const q = s.bank[i];
    assert.equal(q.no, i + 1);
    assert.ok(!bankIds.has(q.id), 'duplicate bank id ' + q.id);
    bankIds.add(q.id);
    assert.match(q.chapter, /^ch(0[1-9]|1[0-2])$/);
    assert.ok(q.q && q.sourceLabel.includes('补漏百题斩') && !q.q.includes('910206772') && !q.answer.includes('910206772'), q.id);
    bankTypes[q.type]++;
    if (q.type === 'short') {
      assert.ok(q.answer && q.refLabel.includes('补漏百题斩'), q.id);
    } else {
      assert.ok(q.options.length === 4 || q.options.length === 5, q.id);
      assert.match(q.answer, /^[A-E]+$/);
      assert.equal(q.answer, q.answer.split('').sort().join(''));
      assert.ok(q.answer.split('').every(c => c.charCodeAt(0) - 65 < q.options.length), q.id);
    }
  }
  assert.deepEqual(bankTypes, { single: 61, multi: 13, short: 46 });
  assert.equal(s.bank[99].answer, '准时制生产方式的目标：\n1.消除浪费\n2.消灭库存');
  assert.ok(s.bank[108].q.startsWith('（）被认为是第一个提出计算质量成本'));
  assert.equal(s.bank[92].answer, 'B');

  assert.equal(s.sprintQuiz.length, 74);
  const quizIds = new Set();
  const quizTypes = { single: 0, multi: 0 };
  for (const q of s.sprintQuiz) {
    assert.ok(!quizIds.has(q.id), 'duplicate sprint quiz id ' + q.id);
    quizIds.add(q.id);
    assert.match(q.chapter, /^ch(0[1-9]|1[0-2])$/);
    assert.ok(q.q && q.note && q.sourceLabel.includes('冲刺演示文稿1'), q.id);
    assert.ok(q.options.length === 4 || q.options.length === 5, q.id);
    assert.match(q.answer, /^[A-E]+$/);
    assert.equal(q.answer, q.answer.split('').sort().join(''));
    assert.ok(q.answer.split('').every(c => c.charCodeAt(0) - 65 < q.options.length), q.id);
    assert.match(q.answerFrom, /^百题斩第\d+题$/);
    quizTypes[q.type]++;
  }
  assert.deepEqual(quizTypes, { single: 61, multi: 13 });
  assert.ok(!JSON.stringify(s).includes('本站补答'));
  assert.ok(!JSON.stringify(s).includes('补答'));
  assert.equal(s.sprintQuiz.filter(q => q.chapter === 'ch06').length, 0);

  assert.equal(s.maps.length, 13);
  assert.equal(s.outlines.length, 12);
  for (const m of s.maps) assert.ok(fs.existsSync(path.join(root, m.file.replace('/tools/sk/', ''))), m.file);
  const courseChapters = Array.from(w.SK_COURSE.chapters, c => c.id);
  assert.deepEqual(Array.from(s.outlines, o => o.chapter), courseChapters);
  assert.ok(s.sprintQuiz.every(q => courseChapters.includes(q.chapter)));
  for (const o of s.outlines) assert.ok(o.points.length >= 5, o.chapter);
});

test('study app renders every view and grades answers locally (no network)', () => {
  const storage = {};
  const app = { innerHTML: '', handlers: {}, addEventListener(t, f) { this.handlers[t] = f; } };
  const tabs = { innerHTML: '', handlers: {}, addEventListener(t, f) { this.handlers[t] = f; } };
  const theme = { innerHTML: '', addEventListener() {} };
  const winHandlers = {};
  const sandbox = {
    console, Date, Math, JSON,
    localStorage: { getItem: k => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); } },
    location: { hash: '' },
    document: {
      getElementById(id) { return id === 'app' ? app : id === 'tabs' ? tabs : id === 'theme' ? theme : null; },
      addEventListener() {},
      createElement() { return { click() {}, remove() {} }; },
      body: { appendChild() {} }
    },
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout(fn) { fn(); },
    alert() {},
    confirm() { return true; },
    Blob: function () {},
    URL: { createObjectURL() { return ''; }, revokeObjectURL() {} },
    FileReader: function () {}
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = (t, f) => { winHandlers[t] = f; };
  sandbox.scrollTo = () => {};
  sandbox.fetch = () => { throw Error('study page must not call network'); };
  vm.createContext(sandbox);
  for (const file of ['data/course.js', 'data/papers.js', 'data/practice.js', 'data/recite.js', 'data/sprint.js', 'study.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
  }

  const assertClean = label => {
    assert.ok(app.innerHTML.length > 200, label + ' rendered');
    assert.ok(!app.innerHTML.includes('页面出错'), label + ' error page');
    assert.ok(!app.innerHTML.includes('数据加载失败'), label + ' data error');
  };
  assertClean('home');
  assert.ok(app.innerHTML.includes('14070 企业运营管理'));
  assert.ok(app.innerHTML.includes('王磊'));
  assert.ok(app.innerHTML.includes('已核验匹配'));
  assert.ok(app.innerHTML.includes('12 章'));
  assert.ok(!/type="password"/.test(app.innerHTML));

  // top navigation tabs live outside #app, so they must have their own delegated click handler
  assert.ok(tabs.innerHTML.includes('data-to="#/recite"'), 'top tabs rendered');
  assert.equal(typeof tabs.handlers.click, 'function', 'top tabs click handler attached');
  let tabPrevented = false;
  tabs.handlers.click({
    target: { closest: () => ({ getAttribute: k => (k === 'data-to' ? '#/recite' : null) }) },
    preventDefault() { tabPrevented = true; }
  });
  assert.equal(tabPrevented, true);
  assert.equal(sandbox.location.hash, '#/recite', 'clicking top tab navigates');
  winHandlers.hashchange();
  assertClean('recite via top tab');
  assert.ok(tabs.innerHTML.includes('aria-current="page">背诵页'), 'active top tab updated');

  for (const hash of ['#/home', '#/chapters', '#/chapters/ch05', '#/chapters/ch11', '#/chapters/ch12', '#/recite', '#/papers', '#/papers/p202604', '#/papers/p202410', '#/papers/p202510zj', '#/papers/p202410gz', '#/practice', '#/exam', '#/sprint', '#/sprint/recite', '#/sprint/bank', '#/sprint/choice', '#/sprint/maps', '#/mistakes', '#/sources', '#/no-such-page']) {
    sandbox.location.hash = hash;
    winHandlers.hashchange();
    assertClean(hash);
  }

  sandbox.location.hash = '#/sources';
  winHandlers.hashchange();
  assertClean('sources verification');
  assert.ok(app.innerHTML.includes('匹配核验 2026-12-19'));
  assert.ok(app.innerHTML.includes('12 章 38 节'));
  assert.ok(app.innerHTML.includes('27.3 次校考边界'));
  sandbox.location.hash = '#/chapters/ch12';
  winHandlers.hashchange();
  assertClean('ch12');
  assert.ok(app.innerHTML.includes('制造业发展与智能制造'));
  assert.ok(app.innerHTML.includes('智能制造'));

  const click = attrs => {
    const el = { getAttribute: k => (attrs[k] === undefined ? null : attrs[k]) };
    app.handlers.click({ target: { closest: () => el }, preventDefault() {} });
  };

  // answer a question correctly and another wrongly on the practice page
  sandbox.location.hash = '#/practice';
  winHandlers.hashchange();
  const first = sandbox.SK_PRACTICE.singles[0];
  click({ 'data-act': 'pick', 'data-qid': first.id, 'data-opt': first.answer });
  let saved = JSON.parse(storage['sk14070:v1']);
  assert.equal(saved.attempts[first.id].ok, true);
  assert.ok(app.innerHTML.includes('回答正确'));

  const second = sandbox.SK_PRACTICE.singles[1];
  click({ 'data-act': 'pick', 'data-qid': second.id, 'data-opt': second.answer === 'A' ? 'B' : 'A' });
  saved = JSON.parse(storage['sk14070:v1']);
  assert.ok(saved.wrong[second.id]);
  assert.ok(app.innerHTML.includes('回答错误'));

  click({ 'data-act': 'redo', 'data-qid': second.id });
  click({ 'data-act': 'pick', 'data-qid': second.id, 'data-opt': second.answer });
  saved = JSON.parse(storage['sk14070:v1']);
  assert.equal(saved.wrong[second.id], undefined);

  // mark a chapter as learned
  sandbox.location.hash = '#/chapters/ch03';
  winHandlers.hashchange();
  click({ 'data-act': 'markread', 'data-ch': 'ch03' });
  assert.ok(JSON.parse(storage['sk14070:v1']).read.ch03);

  // reveal a subjective reference answer
  sandbox.location.hash = '#/papers/p202604';
  winHandlers.hashchange();
  const subj = sandbox.SK_PAPERS[0].sections[1].questions[0];
  click({ 'data-act': 'reveal', 'data-qid': subj.id });
  assert.ok(JSON.parse(storage['sk14070:v1']).revealed[subj.id]);

  // start an exam, answer one item, submit and record the result
  sandbox.location.hash = '#/exam';
  winHandlers.hashchange();
  click({ 'data-act': 'exam-start' });
  let exam = JSON.parse(storage['sk14070:v1']).exam;
  assert.equal(exam.ids.length, 50);
  assert.equal(new Set(exam.ids).size, 50);
  click({ 'data-act': 'exam-pick', 'data-n': '0', 'data-opt': 'A' });
  assert.equal(JSON.parse(storage['sk14070:v1']).exam.answers['0'], 'A');
  click({ 'data-act': 'exam-submit' });
  saved = JSON.parse(storage['sk14070:v1']);
  assert.equal(saved.exam, undefined);
  assert.ok(saved.lastResult && saved.lastResult.total === 50);
  assert.equal(saved.exams.length, 1);
  assertClean('exam result');

  sandbox.location.hash = '#/mistakes';
  winHandlers.hashchange();
  assertClean('mistakes');
  assert.ok(app.innerHTML.includes('错题本'));

  // recite page: reveal, self-rate, filter by weak cards and filter by type/chapter
  sandbox.location.hash = '#/recite';
  winHandlers.hashchange();
  assertClean('recite');
  assert.ok(app.innerHTML.includes('背诵页'));
  assert.ok(app.innerHTML.includes('推荐学习流程') === false);
  const rc = sandbox.SK_RECITE.items[0];
  assert.ok(!app.innerHTML.includes('记忆锚点：' + rc.tip.slice(0, 6)));
  click({ 'data-act': 'recite-toggle', 'data-id': rc.id });
  assert.ok(app.innerHTML.includes('记忆锚点'));
  click({ 'data-act': 'recite-rate', 'data-id': rc.id, 'data-rate': 'no' });
  assert.equal(JSON.parse(storage['sk14070:v1']).recite[rc.id], 'no');
  click({ 'data-act': 'recite-rate', 'data-id': rc.id, 'data-rate': 'ok' });
  assert.equal(JSON.parse(storage['sk14070:v1']).recite[rc.id], 'ok');
  click({ 'data-act': 'recite-type', 'data-type': '真题主观' });
  assert.ok(app.innerHTML.includes('真题 ·'));
  assert.ok(app.innerHTML.includes('去原卷做这题'));
  click({ 'data-act': 'recite-type', 'data-type': 'all' });
  click({ 'data-act': 'recite-status', 'data-status': 'weak' });
  assert.ok(app.innerHTML.includes('没有符合当前筛选条件'));
  click({ 'data-act': 'recite-status', 'data-status': 'ok' });
  assert.ok(app.innerHTML.includes('会了 ✓'));
  click({ 'data-act': 'recite-toggle-all' });
  assert.ok(app.innerHTML.includes('收起当前全部答案'));
  click({ 'data-act': 'recite-random' });
  assertClean('recite random');
  // home reflects recite progress and learning flow
  sandbox.location.hash = '#/home';
  winHandlers.hashchange();
  assertClean('home after recite');
  assert.ok(app.innerHTML.includes('推荐学习流程'));
  assert.ok(app.innerHTML.includes('背诵卡片自评进度：1 / '));

  // sprint pack: recite cards, filters, multi-choice grading and maps
  sandbox.location.hash = '#/sprint/recite';
  winHandlers.hashchange();
  assertClean('sprint recite');
  assert.ok(tabs.innerHTML.includes('data-to="#/sprint"'), 'sprint top tab rendered');
  assert.ok(app.innerHTML.includes('速记宝典 · 22 条简答'));
  const sprc = sandbox.SK_SPRINT.recite[0];
  assert.ok(!app.innerHTML.includes(sprc.a.split('\n')[0]));
  click({ 'data-act': 'sprint-toggle', 'data-id': sprc.id });
  assert.ok(app.innerHTML.includes(sprc.a.split('\n')[0]));
  click({ 'data-act': 'sprint-rate', 'data-id': sprc.id, 'data-rate': 'no' });
  assert.equal(JSON.parse(storage['sk14070:v1']).recite[sprc.id], 'no');
  click({ 'data-act': 'sprint-toggle-all' });
  assert.ok(app.innerHTML.includes('收起当前全部答案'));
  click({ 'data-act': 'sprint-random' });
  assertClean('sprint random');

  sandbox.location.hash = '#/sprint/bank';
  winHandlers.hashchange();
  assertClean('sprint bank');
  assert.ok(app.innerHTML.includes('补漏百题斩 · 120 题'));
  click({ 'data-act': 'sprint-bank-type', 'data-type': 'multi' });
  assert.equal(JSON.parse(storage['sk14070:v1']).ui.sprintBankType, 'multi');
  assert.ok(app.innerHTML.includes('多选 1 ·'));
  click({ 'data-act': 'sprint-bank-type', 'data-type': 'all' });
  click({ 'data-act': 'sprint-bank-chapter', 'data-ch': 'ch06' });
  assert.ok(app.innerHTML.includes('当前筛选 <b>'));
  click({ 'data-act': 'sprint-bank-chapter', 'data-ch': 'all' });

  sandbox.location.hash = '#/sprint/choice';
  winHandlers.hashchange();
  assertClean('sprint choice');
  assert.ok(app.innerHTML.includes('冲刺演示文稿 · 74 道选择题'));
  assert.ok(app.innerHTML.includes('61 道单选 + 13 道多选'));
  assert.ok(app.innerHTML.includes('18 题'));
  assert.ok(app.innerHTML.includes('隐藏'));
  assert.ok(!app.innerHTML.includes('本站补答'));
  assert.ok(!app.innerHTML.includes('补答'));
  const mq = sandbox.SK_SPRINT.sprintQuiz.find(q => q.type === 'multi');
  for (const c of mq.answer) click({ 'data-act': 'mpick', 'data-qid': mq.id, 'data-opt': c });
  click({ 'data-act': 'msubmit', 'data-qid': mq.id });
  saved = JSON.parse(storage['sk14070:v1']);
  assert.equal(saved.attempts[mq.id].ok, true);
  assert.equal(saved.attempts[mq.id].p, mq.answer);
  assert.ok(app.innerHTML.includes('回答正确'));
  const mq2 = sandbox.SK_SPRINT.sprintQuiz.find(q => q.type === 'multi' && q.id !== mq.id && q.answer.length < q.options.length);
  const wrongOpt = 'ABCDE'.split('').find(c => mq2.answer.indexOf(c) === -1);
  click({ 'data-act': 'mpick', 'data-qid': mq2.id, 'data-opt': wrongOpt });
  click({ 'data-act': 'msubmit', 'data-qid': mq2.id });
  saved = JSON.parse(storage['sk14070:v1']);
  assert.equal(saved.attempts[mq2.id].ok, false);
  assert.ok(saved.wrong[mq2.id]);
  assert.ok(app.innerHTML.includes('正确答案：' + mq2.answer));

  sandbox.location.hash = '#/sprint/maps';
  winHandlers.hashchange();
  assertClean('sprint maps');
  assert.ok(app.innerHTML.includes('全书知识地图与章节框架图'));
  assert.ok(app.innerHTML.includes('/tools/sk/assets/sprint/map-overview.png'));
  assert.ok(app.innerHTML.includes('12 章主观题考点清单'));

  sandbox.location.hash = '#/sources';
  winHandlers.hashchange();
  assertClean('sources after sprint');
  assert.ok(app.innerHTML.includes('第 10 版'));
  assert.ok(app.innerHTML.includes('第 9 版'));
  assert.ok(app.innerHTML.includes('新增冲刺资料包（2026-12-24）'));
  assert.ok(app.innerHTML.includes('74 题'));
});