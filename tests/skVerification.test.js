/*
 * 14070 企业运营管理 · 权威目录匹配核验测试
 * 依据：清华大学出版社《企业运营管理》（王磊等，ISBN 9787512138612）完整图书目录快照
 *        tests/fixtures/14070-tup-toc.json（采集自 https://www.tup.tsinghua.edu.cn/bookscenter/bookcatalog?id=08227501）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', 'tools', 'sk');
const official = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', '14070-tup-toc.json'), 'utf8'));

function loadData() {
  const sandbox = {};
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['course.js', 'papers.js', 'practice.js', 'recite.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'data', file), 'utf8'), sandbox, { filename: file });
  }
  return sandbox;
}

function startPage(pages) {
  const m = String(pages || '').match(/\d+/);
  return m ? Number(m[0]) : NaN;
}

test('14070 identity: course code, name, major and textbook metadata match official evidence', () => {
  const c = loadData().SK_COURSE;
  assert.equal(c.meta.code, '14070');
  assert.equal(c.meta.name, '企业运营管理');
  assert.equal(c.meta.credits, '2 学分');
  assert.match(c.meta.major, /W530601/);
  assert.match(c.meta.major, /2025/);
  assert.equal(c.meta.textbook.title, '企业运营管理');
  assert.match(c.meta.textbook.authors, /王磊/);
  assert.equal(c.meta.textbook.isbn, '9787512138612');
  assert.match(c.meta.textbook.edition, /2019/);
  assert.equal(c.meta.verification.status, 'pass');
  assert.equal(c.meta.verification.date, '2026-12-19');
});

test('publisher TOC exact match: 12/12 chapters, 38/38 sections, all start pages', () => {
  const c = loadData().SK_COURSE;
  assert.equal(official.chapters.length, 12);
  assert.equal(official.chapters.reduce((a, ch) => a + ch.sections.length, 0), 38);
  assert.equal(c.chapters.length, official.chapters.length);

  const diffs = [];
  official.chapters.forEach((oc, i) => {
    const sc = c.chapters[i];
    if (!sc) { diffs.push(`missing chapter ${oc.no}`); return; }
    if (sc.no !== oc.no) diffs.push(`chapter no ${sc.no} != ${oc.no}`);
    if (sc.title !== oc.title) diffs.push(`chapter ${oc.no} title "${sc.title}" != "${oc.title}"`);
    if (startPage(sc.pages) !== oc.page) diffs.push(`chapter ${oc.no} start page ${startPage(sc.pages)} != ${oc.page}`);
    if (sc.sections.length !== oc.sections.length) diffs.push(`chapter ${oc.no} sections ${sc.sections.length} != ${oc.sections.length}`);
    oc.sections.forEach((os, j) => {
      const ss = sc.sections[j];
      if (!ss) { diffs.push(`missing section ${os.title}`); return; }
      if (ss.t !== os.title) diffs.push(`section "${ss.t}" != "${os.title}"`);
      if (Number(ss.p) !== os.page) diffs.push(`section "${os.title}" page ${ss.p} != ${os.page}`);
    });
  });
  assert.deepEqual(diffs, []);
  assert.equal(c.chapters.reduce((a, ch) => a + ch.sections.length, 0), 38);
});

test('newly restored parts exist: ch11 5 sections + ch12 4 sections with notes, practice, recite cards', () => {
  const w = loadData();
  const c = w.SK_COURSE;
  assert.equal(c.chapters[10].title, '企业质量管理');
  assert.deepEqual(Array.from(c.chapters[10].sections.map(s => s.t)), [
    '第一节 质量的相关概念', '第二节 质量管理的发展', '第三节 质量管理的工具',
    '第四节 质量管理体系', '第五节 六西格玛管理法'
  ]);
  assert.equal(c.chapters[11].title, '制造业发展与智能制造');
  assert.deepEqual(Array.from(c.chapters[11].sections.map(s => s.t)), [
    '第一节 工业4.0', '第二节 中国制造2025', '第三节 网络化制造', '第四节 智能制造'
  ]);

  const chIds = new Set(c.chapters.map(ch => ch.id));
  for (const id of chIds) {
    assert.ok(c.chapters.find(ch => ch.id === id).points.length >= 7, 'points ' + id);
    assert.ok(w.SK_PRACTICE.singles.concat(w.SK_PRACTICE.judges).some(q => q.chapter === id), 'practice ' + id);
    assert.ok(w.SK_PRACTICE.calcs.every(q => chIds.has(q.chapter)));
    assert.ok(w.SK_RECITE.items.some(it => it.chapter === id), 'recite ' + id);
  }

  const ch11Text = JSON.stringify(w.SK_COURSE.chapters[10].points) + JSON.stringify(w.SK_RECITE.items.filter(x => x.chapter === 'ch11'));
  assert.ok(ch11Text.includes('ISO 9001'));
  assert.ok(ch11Text.includes('六西格玛'));
  assert.ok(ch11Text.includes('DMAIC'));
  const ch12Text = JSON.stringify(w.SK_COURSE.chapters[11].points) + JSON.stringify(w.SK_RECITE.items.filter(x => x.chapter === 'ch12'));
  for (const word of ['工业4.0', '中国制造2025', '网络化制造', '智能制造', 'CPS']) assert.ok(ch12Text.includes(word), word);
});

test('no cross-subject or wrong-textbook residue in /sk data', () => {
  const banned = ['00144', '生产与作业管理', '企业管理概论', '国际企业管理', '质量管理学', '运营管理：从知识', '曲立', '刘蕾', '孙慧', '马凤才', '李新然'];
  const files = ['course.js', 'papers.js', 'practice.js', 'recite.js'];
  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, 'data', file), 'utf8');
    for (const word of banned) if (text.includes(word)) hits.push(file + ': ' + word);
  }
  assert.deepEqual(hits, []);
  assert.equal(files.length, 4);
});

test('papers: four 14070 papers, 154 questions, explicit non-official / textbook-version caveats', () => {
  const w = loadData();
  const papers = w.SK_PAPERS;
  assert.equal(papers.length, 4);
  let total = 0;
  for (const p of papers) {
    assert.ok(p.name.includes('14070') && p.name.includes('企业运营管理'), p.id);
    assert.ok(p.sourceUrl.startsWith('https://'), p.id);
    assert.match(p.note, /教材/, p.id);
    assert.match(p.note, /非官方|自行整理|按教材知识整理/, p.id);
    assert.match(p.note, /可能/, p.id);
    const count = p.sections.reduce((a, s) => a + s.questions.length, 0);
    total += count;
  }
  assert.equal(total, 154);
  assert.deepEqual(Array.from(papers, p => p.sections.reduce((a, s) => a + s.questions.length, 0)), [41, 41, 41, 31]);
  assert.equal(w.SK_PRACTICE.singles.length + w.SK_PRACTICE.judges.length + w.SK_PRACTICE.calcs.length, 91);
  assert.equal(w.SK_RECITE.items.length, 68);
});