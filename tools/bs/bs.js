/* 14070 企业运营管理 · 省考速记包（/bs）交互逻辑：原生 JS，无依赖，无内联样式 */
(function () {
  'use strict';

  var D = window.BS_DATA;
  if (!D) return;

  var KEY = 'bs14070:v1';
  var LETTERS = ['A', 'B', 'C', 'D'];
  var ROUTES = ['home', 'choice', 'judge', 'subjective', 'overview', 'mix', 'wrong'];

  var ICON = {
    choice: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M3.5 6l1.3 1.3L7 5"/><path d="M3.5 12l1.3 1.3L7 11"/><path d="M3.5 18l1.3 1.3L7 17"/></svg>',
    judge: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l4.5 4.5L20 6"/><path d="M15.5 15.5l5 5M20.5 15.5l-5 5"/></svg>',
    subjective: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/></svg>',
    mix: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h3l10 10h5"/><path d="M3 17h3l3-3"/><path d="M15 7h6"/><path d="M18 4l3 3-3 3"/><path d="M18 14l3 3-3 3"/></svg>',
    wrong: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4v16"/><path d="M6 5h11l-2.5 4L17 13H6"/></svg>',
    eye: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>'
  };

  // ---------- 数据索引 ----------
  var byId = {};
  var TYPE = {};
  var ALL_IDS = { choice: [], judge: [] };
  D.choice.forEach(function (q) { byId[q.id] = q; TYPE[q.id] = 'choice'; ALL_IDS.choice.push(q.id); });
  D.judge.forEach(function (q) { byId[q.id] = q; TYPE[q.id] = 'judge'; ALL_IDS.judge.push(q.id); });
  D.subjective.forEach(function (q) { byId[q.id] = q; TYPE[q.id] = q.kind; });
  var OBJECTIVE = D.choice.concat(D.judge);
  var SUB_FULL = Array.isArray(D.subjectiveFull) && D.subjectiveFull.length ? D.subjectiveFull : D.subjective;

  // ---------- 本地记录 ----------
  function freshStore() { return { v: 1, obj: {}, sub: {}, ui: {} }; }
  var store = freshStore();
  try {
    var raw = localStorage.getItem(KEY);
    if (raw) {
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') {
        store.obj = o.obj && typeof o.obj === 'object' ? o.obj : {};
        store.sub = o.sub && typeof o.sub === 'object' ? o.sub : {};
        store.ui = o.ui && typeof o.ui === 'object' ? o.ui : {};
      }
    }
  } catch (e) { store = freshStore(); }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* 忽略存储失败 */ } }

  // ---------- 会话状态 ----------
  var S = {
    route: 'home',
    choiceIds: ALL_IDS.choice.slice(), choiceIdx: 0, shuffleChoice: false,
    judgeIds: ALL_IDS.judge.slice(), judgeIdx: 0, shuffleJudge: false,
    subIdx: 0, subType: 'all', subWeak: false,
    mixIds: [], mixIdx: 0,
    overviewFull: false,
    revealed: false, typed: '', typedResult: null,
    focusId: null
  };

  // ---------- 小工具 ----------
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtTitle(t) { return esc(t).replace(/（　　）/g, '<span class="bs-blank">（　　）</span>'); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function shuffled(arr) {
    var a = arr.slice(), i, j, t;
    for (i = a.length - 1; i > 0; i--) { j = Math.floor(Math.random() * (i + 1)); t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function countBy(list, fn) { var n = 0, i; for (i = 0; i < list.length; i++) if (fn(list[i])) n++; return n; }
  function stats() {
    var cDone = countBy(D.choice, function (q) { var r = store.obj[q.id]; return !!r && r.r === 1; });
    var cWrong = countBy(D.choice, function (q) { var r = store.obj[q.id]; return !!r && r.r === 0; });
    var cTried = countBy(D.choice, function (q) { return !!store.obj[q.id]; });
    var jDone = countBy(D.judge, function (q) { var r = store.obj[q.id]; return !!r && r.r === 1; });
    var jWrong = countBy(D.judge, function (q) { var r = store.obj[q.id]; return !!r && r.r === 0; });
    var jTried = countBy(D.judge, function (q) { return !!store.obj[q.id]; });
    var sDone = countBy(D.subjective, function (q) { return store.sub[q.id] === 1; });
    var sWeak = countBy(D.subjective, function (q) { return store.sub[q.id] === 0; });
    return {
      cDone: cDone, cWrong: cWrong, cTried: cTried,
      jDone: jDone, jWrong: jWrong, jTried: jTried,
      sDone: sDone, sWeak: sWeak, sTried: sDone + sWeak,
      wrong: cWrong + jWrong + sWeak, mastered: cDone + jDone + sDone
    };
  }
  function daysLeft() { return Math.ceil((new Date(D.meta.examStart).getTime() - Date.now()) / 86400000); }
  function examMonthDay() {
    var d = new Date(D.meta.examStart);
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  }

  // ---------- 复制答案到剪贴板 ----------
  var toastTimer = null;
  function showToast(msg) {
    var el = document.getElementById('bs-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('on');
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.classList.remove('on'); }, 1700);
  }
  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.setAttribute('aria-hidden', 'true');
    ta.className = 'bs-copy-helper';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { ta.setSelectionRange(0, text.length); } catch (e) { /* 忽略 */ }
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
  function copyAnswer(el) {
    var text = el && el.getAttribute ? el.getAttribute('data-copy') : '';
    if (!text) return;
    function done(ok) {
      if (!ok) { showToast('复制失败，请长按答案手动复制'); return; }
      el.classList.add('is-copied');
      var tag = el.querySelector('.bs-copytag');
      if (tag) {
        tag.textContent = '已复制 ✓';
        if (tag._bsT) window.clearTimeout(tag._bsT);
        tag._bsT = window.setTimeout(function () { tag.textContent = '⧉ 复制'; el.classList.remove('is-copied'); }, 1600);
      } else {
        if (el._bsT) window.clearTimeout(el._bsT);
        el._bsT = window.setTimeout(function () { el.classList.remove('is-copied'); }, 1600);
      }
      var preview = text.length > 30 ? text.slice(0, 30) + '…' : text;
      showToast('已复制：' + preview);
    }
    var clip = navigator.clipboard;
    if (clip && typeof clip.writeText === 'function') {
      clip.writeText(text).then(function () { done(true); }, function () { done(legacyCopy(text)); });
    } else {
      done(legacyCopy(text));
    }
  }

  // ---------- 客观题 ----------
  function quizInfo(route) {
    if (route === 'choice') return { ids: S.choiceIds, idx: S.choiceIdx, total: S.choiceIds.length };
    if (route === 'judge') return { ids: S.judgeIds, idx: S.judgeIdx, total: S.judgeIds.length };
    if (route === 'mix') return { ids: S.mixIds, idx: S.mixIdx, total: S.mixIds.length };
    return null;
  }
  function setQuizIdx(route, i) {
    if (route === 'choice') S.choiceIdx = i;
    else if (route === 'judge') S.judgeIdx = i;
    else if (route === 'mix') S.mixIdx = i;
  }
  function newMix() {
    S.mixIds = shuffled(OBJECTIVE.map(function (q) { return q.id; })).slice(0, 20);
    S.mixIdx = 0;
  }
  function pickAnswer(id, opt) {
    var q = byId[id], t = TYPE[id], ok;
    if (!q) return;
    if (t === 'choice') ok = q.ans === opt;
    else ok = (opt === 0) === q.ans;
    store.obj[id] = { r: ok ? 1 : 0, p: opt, t: Date.now() };
    save();
    render();
  }
  function quizNav(d) {
    var info = quizInfo(S.route);
    if (!info || !info.total) return;
    var i = info.idx + d;
    if (i < 0) return;
    if (i >= info.total) i = 0;
    setQuizIdx(S.route, i);
    render();
  }
  function jumpQuiz(i) {
    var info = quizInfo(S.route);
    if (!info || i < 0 || i >= info.total) return;
    setQuizIdx(S.route, i);
    render();
  }
  function toggleShuffle() {
    var r = S.route;
    if (r !== 'choice' && r !== 'judge') return;
    var on = r === 'choice' ? !S.shuffleChoice : !S.shuffleJudge;
    if (r === 'choice') { S.shuffleChoice = on; S.choiceIds = on ? shuffled(ALL_IDS.choice) : ALL_IDS.choice.slice(); S.choiceIdx = 0; }
    else { S.shuffleJudge = on; S.judgeIds = on ? shuffled(ALL_IDS.judge) : ALL_IDS.judge.slice(); S.judgeIdx = 0; }
    render();
  }
  function quizSummary(route) {
    if (route === 'choice') { var st = stats(); return { done: st.cTried, ok: st.cDone, bad: st.cWrong }; }
    if (route === 'judge') { var sj = stats(); return { done: sj.jTried, ok: sj.jDone, bad: sj.jWrong }; }
    var done = 0, ok = 0;
    S.mixIds.forEach(function (id) { var r = store.obj[id]; if (r) { done++; if (r.r === 1) ok++; } });
    return { done: done, ok: ok, bad: done - ok };
  }

  // ---------- 主观题 ----------
  function subList() {
    return D.subjective.filter(function (q) {
      if (S.subType !== 'all' && q.kind !== S.subType) return false;
      if (S.subWeak && store.sub[q.id] !== 0) return false;
      return true;
    }).map(function (q) { return q.id; });
  }
  function resetSubTransient() { S.revealed = false; S.typed = ''; S.typedResult = null; }
  function subNav(d) {
    var ids = subList();
    if (ids.length < 2) return;
    S.subIdx = (S.subIdx + d + ids.length) % ids.length;
    resetSubTransient();
    render();
  }
  function subRandom() {
    var ids = subList();
    if (ids.length < 2) return;
    var cur = ids[S.subIdx], i;
    do { i = Math.floor(Math.random() * ids.length); } while (i === S.subIdx);
    S.subIdx = i;
    resetSubTransient();
    render();
  }
  function rateSub(id, ok) {
    store.sub[id] = ok === 1 ? 1 : 0;
    save();
    render();
  }
  function rateCurrent(ok) {
    var ids = subList();
    var id = ids[S.subIdx];
    if (id) rateSub(id, ok);
  }
  function normText(s) {
    return String(s).replace(/[\s，。、；：！？,.;:!?（）()【】\[\]"'“”‘’…—\-·]/g, '').toLowerCase();
  }
  function checkTypein() {
    var ids = subList();
    var id = ids[S.subIdx];
    if (!id) return;
    var q = byId[id];
    if (S.typed.trim()) {
      var ok = normText(S.typed) === normText(q.answer);
      S.typedResult = ok;
      store.sub[id] = ok ? 1 : 0;
      save();
    }
    S.revealed = true;
    render();
  }

  // ---------- 路由 ----------
  function routeFromHash() {
    var h = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
    return ROUTES.indexOf(h) >= 0 ? h : 'home';
  }
  function enterRoute(r) {
    S.route = r;
    resetSubTransient();
    if (r === 'mix' && !S.mixIds.length) newMix();
    if (r === 'subjective') {
      var lens = subList().length;
      if (lens && S.subIdx >= lens) S.subIdx = 0;
    }
    if (S.focusId) {
      var id = S.focusId;
      S.focusId = null;
      var t = TYPE[id];
      if (t === 'choice' || t === 'judge') {
        var arr = t === 'choice' ? S.choiceIds : S.judgeIds;
        var i = arr.indexOf(id);
        if (i >= 0) setQuizIdx(t, i);
      } else if (t) {
        S.subType = 'all';
        S.subWeak = false;
        var k = subList().indexOf(id);
        if (k >= 0) S.subIdx = k;
      }
    }
    render(true);
  }
  function gotoItem(id) {
    var t = TYPE[id];
    if (!t) return;
    S.focusId = id;
    var target = t === 'choice' ? 'choice' : (t === 'judge' ? 'judge' : 'subjective');
    if (routeFromHash() === target) enterRoute(target);
    else location.hash = '#/' + target;
  }
  function resetProgress() {
    if (!window.confirm('确定清空本机的全部做题与背题记录吗？此操作不可恢复。')) return;
    store = freshStore();
    save();
    S.choiceIds = ALL_IDS.choice.slice(); S.choiceIdx = 0; S.shuffleChoice = false;
    S.judgeIds = ALL_IDS.judge.slice(); S.judgeIdx = 0; S.shuffleJudge = false;
    S.subType = 'all'; S.subWeak = false; S.subIdx = 0;
    S.mixIds = []; S.mixIdx = 0;
    resetSubTransient();
    render(true);
  }

  // ---------- 视图：顶栏标签 ----------
  function renderTabs() {
    var st = stats();
    var items = [
      { r: 'home', label: '首页' },
      { r: 'choice', label: '单选', n: D.choice.length },
      { r: 'judge', label: '判断', n: D.judge.length },
      { r: 'subjective', label: '主观', n: D.subjective.length },
      { r: 'overview', label: '一览' },
      { r: 'wrong', label: '错题', n: st.wrong, badge: true }
    ];
    var html = items.map(function (t) {
      var cur = t.r === S.route ? ' aria-current="page"' : '';
      var tail = '';
      if (t.badge) { if (t.n > 0) tail = '<i class="bs-badge">' + t.n + '</i>'; }
      else if (typeof t.n === 'number') tail = '<i>' + t.n + '</i>';
      return '<a class="bs-tab" href="#/' + t.r + '"' + cur + '>' + t.label + tail + '</a>';
    }).join('');
    document.getElementById('bs-tabs').innerHTML = html;
  }

  // ---------- 视图：首页 ----------
  function viewHome() {
    var st = stats();
    var total = D.meta.counts.total;
    var shortTotal = D.choice.length + D.judge.length + D.subjective.length;
    var nFill = countBy(D.subjective, function (q) { return q.kind === 'fill'; });
    var nTerm = countBy(D.subjective, function (q) { return q.kind === 'term'; });
    var nShort = countBy(D.subjective, function (q) { return q.kind === 'short'; });
    var fullSub = Array.isArray(D.subjectiveFull) && D.subjectiveFull.length ? D.subjectiveFull.length : D.subjective.length;
    var droppedN = D.meta.selection && D.meta.selection.dropped ? D.meta.selection.dropped.length : 0;
    var d = daysLeft();
    var pct = Math.round(st.mastered / total * 100);
    var countdown;
    if (d > 0) {
      countdown = '<div class="bs-cd-num">' + d + '<small>天</small></div><div class="bs-cd-cap">距 ' + esc(examMonthDay()) + ' 开考</div>';
    } else {
      countdown = '<div class="bs-cd-num bs-cd-now">已开考</div><div class="bs-cd-cap">' + esc(examMonthDay()) + ' 起考试周</div>';
    }
    function barRow(href, name, done, n, wrong) {
      return '<a class="bs-bar-row" href="' + href + '">' +
        '<span class="bs-bar-name">' + name + '<small>' + done + '/' + n + '</small></span>' +
        '<progress class="bs-prog thin" max="' + n + '" value="' + done + '"></progress>' +
        '<span class="bs-bar-extra">' + (wrong > 0 ? '错 ' + wrong : '—') + '</span></a>';
    }
    var mods =
      '<a class="bs-mod bs-anim" href="#/choice">' +
        '<div class="bs-mod-top"><span class="bs-mod-ic">' + ICON.choice + '</span><h3>单选专项 <i>42 题</i></h3></div>' +
        '<p>四选一，点选项立刻判对错；做错的自动进错题本。</p>' +
        '<div class="bs-mod-foot"><span>已掌握 ' + st.cDone + ' / ' + D.choice.length + '</span><span class="bs-arrow">去刷题 →</span></div></a>' +
      '<a class="bs-mod bs-anim" href="#/judge">' +
        '<div class="bs-mod-top"><span class="bs-mod-ic">' + ICON.judge + '</span><h3>判断专项 <i>11 题</i></h3></div>' +
        '<p>正确 / 错误两键秒判，11 道判断题几分钟过完。</p>' +
        '<div class="bs-mod-foot"><span>已掌握 ' + st.jDone + ' / ' + D.judge.length + '</span><span class="bs-arrow">去判断 →</span></div></a>' +
      '<a class="bs-mod bs-anim" href="#/subjective">' +
        '<div class="bs-mod-top"><span class="bs-mod-ic">' + ICON.subjective + '</span><h3>主观题速记 <i>' + D.subjective.length + ' 题</i></h3></div>' +
        '<p>只留最短最好背的：填空 ' + nFill + ' · 名词解释 ' + nTerm + ' · 简答 ' + nShort + '（答案都不到 60 字）。翻卡看答案，自评会不会。</p>' +
        '<div class="bs-mod-foot"><span>已背会 ' + st.sDone + ' / ' + D.subjective.length + '</span><span class="bs-arrow">去背题 →</span></div></a>' +
      '<a class="bs-mod bs-anim" href="#/mix">' +
        '<div class="bs-mod-top"><span class="bs-mod-ic">' + ICON.mix + '</span><h3>随机抽考 <i>20 题</i></h3></div>' +
        '<p>从 53 道客观题（单选 42 + 判断 11）里随机抽 20 题，混着来一遍。</p>' +
        '<div class="bs-mod-foot"><span>每次重新抽一组</span><span class="bs-arrow">随机抽考 →</span></div></a>';
    var wrongbar =
      '<a class="bs-wrongbar" href="#/wrong">' +
        '<span class="bs-mod-ic">' + ICON.wrong + '</span>' +
        '<span><strong>错题本' + (st.wrong > 0 ? ' · ' + st.wrong + ' 道待回炉' : '') + '</strong>' +
        '<small>' + (st.wrong > 0 ? '做错的单选、判断和标了「再背背」的主观题都在这里' : '目前没有错题；做错或标「再背背」的会自动进来') + '</small></span>' +
        '<span class="bs-arrow">→</span></a>';
    return '' +
      '<section class="bs-hero bs-anim">' +
        '<div class="bs-hero-copy">' +
          '<p class="bs-eyebrow">四川自考 · 273 次省考 · 成都文理学院</p>' +
          '<h1>14070 省考<em>速记包</em></h1>' +
          '<p class="bs-lead">从网考平台模拟练习题库里挑出的 <b>' + shortTotal + ' 道</b>：<br>' + D.choice.length + ' 单选 + ' + D.judge.length + ' 判断 + ' + D.subjective.length + ' 道答案最短、最好背的主观题。</p>' +
          '<div class="bs-hero-cta"><a class="bs-btn primary" href="#/choice">开始刷题</a><a class="bs-btn" href="#/subjective">直接背主观题</a><a class="bs-btn" href="#/overview">一览 ' + shortTotal + ' 题</a></div>' +
        '</div>' +
        '<div class="bs-countdown">' + countdown + '</div>' +
      '</section>' +
      '<section class="bs-card">' +
        '<div class="bs-sec-head"><h2>复习进度</h2><span class="bs-progress-num">已掌握 <b>' + st.mastered + '</b> / ' + total + ' · ' + pct + '%</span></div>' +
        '<progress class="bs-prog" max="' + total + '" value="' + st.mastered + '"></progress>' +
        '<div class="bs-bars">' +
          barRow('#/choice', '单选', st.cDone, D.choice.length, st.cWrong) +
          barRow('#/judge', '判断', st.jDone, D.judge.length, st.jWrong) +
          barRow('#/subjective', '主观题', st.sDone, D.subjective.length, st.sWeak) +
        '</div>' +
      '</section>' +
      '<section class="bs-mods" aria-label="复习模块">' + mods + '</section>' +
      wrongbar +
      '<section class="bs-card bs-notes">' +
        '<h2>怎么用这套速记包</h2>' +
        '<ol class="bs-steps">' +
          '<li><b>先过客观题</b>：单选 ' + D.choice.length + ' + 判断 ' + D.judge.length + '，点选项立刻出结果；答错的自动进「错题本」。</li>' +
          '<li><b>再背主观题</b>：' + D.subjective.length + ' 道全是短答案——填空 ' + nFill + ' 题（答案 3–7 字）、名词解释 ' + nTerm + ' 题（≤ 42 字）、简答 ' + nShort + ' 题（≤ 35 字）。先心里默背，再点「显示参考答案」自评；答案框点一下就能复制。</li>' +
          '<li><b>考前速览</b>：点顶部「一览」，默认是字数少、好背的 ' + shortTotal + ' 题；在一览顶部右侧可切到「全量」看全部 ' + fullSub + ' 道主观题（含论述）。题目按 单选 → 判断 → 填空 → 名解 → 简答' + (fullSub > D.subjective.length ? '（全量还有论述）' : '') + ' → 答案速查 连续排开，答案直接标出，点答案即可复制，像翻 PDF 一样一次看完；速查表点题号可跳回原题。</li>' +
          '<li><b>回炉</b>：错题本里的题重做或重背，答对 / 标「记住了」就自动移出；学习记录存在本机浏览器里。</li>' +
        '</ol>' +
        '<details class="bs-details"><summary>收录口径与说明</summary>' +
          '<p>速记版收录 <b>单选 ' + D.choice.length + ' + 判断 ' + D.judge.length + ' + 主观题 ' + D.subjective.length + '</b>（填空 ' + nFill + '、名词解释 ' + nTerm + '、简答 ' + nShort + '），共 <b>' + shortTotal + ' 题</b>。主观题只收答案不满 60 字的短题；答案 ≥ 60 字或较绕的 ' + droppedN + ' 道不计入速记版（论述 3、简答 7、名词解释 5），但仍可在「一览 → 全量」里查看，全量共 ' + (D.choice.length + D.judge.length + fullSub) + ' 题。</p>' +
          '<p>答案来自网考平台模拟练习「题目解析 · 参考答案」（平台口径），不等于官方阅卷标准，请以官方通知与指定教材为准。</p>' +
        '</details>' +
        '<div class="bs-notes-foot"><span class="bs-note-soft">建议节奏：单选 → 判断 → 主观题 → 错题回炉</span><button type="button" class="bs-linkbtn" data-act="reset">重置本机学习记录</button></div>' +
      '</section>';
  }

  // ---------- 视图：客观题 ----------
  function viewQuiz(route) {
    var info = quizInfo(route);
    var total = info.total;
    if (!total) {
      return '<section class="bs-card bs-empty"><div class="bs-empty-ic">!</div><h2>没有题目</h2><p class="bs-sub">请回到首页重新进入。</p></section>';
    }
    var idx = route === 'choice' ? S.choiceIdx : route === 'judge' ? S.judgeIdx : S.mixIdx;
    if (idx >= total) { idx = 0; setQuizIdx(route, 0); }
    var q = byId[info.ids[idx]];
    var t = TYPE[q.id];
    var isChoice = t === 'choice';
    var rec = store.obj[q.id];
    var sm = quizSummary(route);

    var title, subtitle;
    if (route === 'choice') { title = '单项选择题'; subtitle = '共 ' + total + ' 题 · 已做 ' + sm.done + ' · 答对 ' + sm.ok + ' · 答错 ' + sm.bad; }
    else if (route === 'judge') { title = '判断题'; subtitle = '共 ' + total + ' 题 · 已做 ' + sm.done + ' · 答对 ' + sm.ok + ' · 答错 ' + sm.bad; }
    else { title = '随机抽考'; subtitle = '20 题混合卷（单选 + 判断）· 已答 ' + sm.done + ' · 答对 ' + sm.ok; }

    var toolBtn;
    if (route === 'mix') {
      toolBtn = '<button type="button" class="bs-chip" data-act="mix-new">换一组</button>';
    } else {
      var on = route === 'choice' ? S.shuffleChoice : S.shuffleJudge;
      toolBtn = '<button type="button" class="bs-chip' + (on ? ' on' : '') + '" data-act="shuffle" aria-pressed="' + on + '">' + (on ? '乱序：开' : '乱序：关') + '</button>';
    }

    var ansOpt = isChoice ? q.ans : (q.ans ? 0 : 1);
    var fb = '';
    if (rec) {
      var ansLabel = isChoice ? (LETTERS[q.ans] + '. ' + esc(q.options[q.ans])) : (q.ans ? '正确' : '错误');
      if (rec.r === 1) {
        fb = '<div class="bs-fb ok" role="status"><span class="bs-fb-ic">✓</span><span>回答正确，答案 <b>' + ansLabel + '</b></span></div>';
      } else {
        var pickLabel = isChoice ? (LETTERS[rec.p] + '. ' + esc(q.options[rec.p])) : (rec.p === 0 ? '正确' : '错误');
        fb = '<div class="bs-fb bad" role="status"><span class="bs-fb-ic">✗</span><span>答错了。正确答案 <b>' + ansLabel + '</b>，你选了 <b>' + pickLabel + '</b></span></div>';
      }
    }

    var opts = '';
    if (isChoice) {
      opts = q.options.map(function (o, i) {
        var cls = 'bs-opt', tail = '';
        if (rec) {
          if (i === q.ans) { cls += ' is-answer'; if (rec.p === i) cls += ' is-picked'; tail = '<span class="bs-opt-mark">✓</span>'; }
          else if (rec.r === 0 && rec.p === i) { cls += ' is-picked-wrong'; tail = '<span class="bs-opt-mark">✗</span>'; }
        }
        return '<button type="button" class="' + cls + '" data-act="pick" data-id="' + q.id + '" data-opt="' + i + '">' +
          '<span class="bs-opt-key">' + LETTERS[i] + '</span><span class="bs-opt-text">' + esc(o) + '</span>' + tail + '</button>';
      }).join('');
    } else {
      var jt = ['正确', '错误'];
      opts = jt.map(function (text, i) {
        var cls = 'bs-opt bs-opt-judge', tail = '';
        if (rec) {
          if (i === ansOpt) { cls += ' is-answer'; if (rec.p === i) cls += ' is-picked'; tail = '<span class="bs-opt-mark">✓</span>'; }
          else if (rec.r === 0 && rec.p === i) { cls += ' is-picked-wrong'; tail = '<span class="bs-opt-mark">✗</span>'; }
        }
        return '<button type="button" class="' + cls + '" data-act="pick" data-id="' + q.id + '" data-opt="' + i + '">' +
          '<span class="bs-opt-key">' + (i === 0 ? '✓' : '✗') + '</span><span class="bs-opt-text">' + text + '</span>' + tail + '</button>';
      }).join('');
    }

    var tagPill = rec ? '<span class="bs-pill ' + (rec.r === 1 ? 'ok' : 'bad') + '">' + (rec.r === 1 ? '已答对' : '答错过') + '</span>' : '';
    var tagCls = isChoice ? 'bs-tag-choice' : 'bs-tag-judge';
    var tagText = isChoice ? '单选' : '判断';

    var qcard = '<section class="bs-card bs-qcard bs-anim">' +
      '<div class="bs-qmeta"><span class="bs-tag ' + tagCls + '">' + tagText + '</span>' +
      '<span class="bs-qpos">第 ' + (idx + 1) + ' / ' + total + ' 题</span><span class="bs-score">' + q.score + ' 分</span>' + tagPill + '</div>' +
      '<h2 class="bs-qtitle">' + fmtTitle(q.title) + '</h2>' +
      fb +
      '<div class="bs-opts">' + opts + '</div>' +
      (rec ? '<p class="bs-sub bs-again">点任意选项可重做这题。</p>' : '') +
      '</section>';

    var nav = '<nav class="bs-qnav" aria-label="题目导航">' +
      '<button type="button" class="bs-btn" data-act="quiz-nav" data-d="-1"' + (idx === 0 ? ' disabled' : '') + '>← 上一题</button>' +
      '<button type="button" class="bs-btn primary" data-act="quiz-nav" data-d="1">' + (idx === total - 1 ? '回到第 1 题' : '下一题 →') + '</button>' +
      '</nav>';

    var nums = info.ids.map(function (id, i) {
      var r = store.obj[id];
      var cls = 'bs-qnum' + (i === idx ? ' cur' : '') + (r ? (r.r === 1 ? ' ok' : ' bad') : '');
      return '<button type="button" class="' + cls + '" data-act="jump" data-i="' + i + '" aria-label="第 ' + (i + 1) + ' 题"' + (i === idx ? ' aria-current="true"' : '') + '>' + (i + 1) + '</button>';
    }).join('');
    var map = '<section class="bs-card bs-qmap">' +
      '<div class="bs-qmap-head"><h2>题卡</h2><span class="bs-legend"><i class="lg ok"></i>答对<i class="lg bad"></i>答错<i class="lg"></i>未做</span></div>' +
      '<div class="bs-qmap-grid">' + nums + '</div></section>';

    var kbdHint = '<p class="bs-kbd">键盘：<kbd>A</kbd>–<kbd>D</kbd> 或 <kbd>1</kbd>–<kbd>4</kbd> 作答 · <kbd>←</kbd> <kbd>→</kbd> 翻题 · 答完按 <kbd>空格</kbd> 下一题</p>';

    return '<section class="bs-view-head">' +
        '<div><h1>' + title + '</h1><p class="bs-sub">' + subtitle + '</p></div>' +
        '<div class="bs-head-tools">' + toolBtn + '</div>' +
      '</section>' + qcard + nav + map + kbdHint;
  }

  // ---------- 视图：主观题 ----------
  function viewSubjective() {
    var st = stats();
    var ids = subList();
    if (ids.length && S.subIdx >= ids.length) S.subIdx = 0;
    var counts = {
      all: D.subjective.length,
      fill: countBy(D.subjective, function (q) { return q.kind === 'fill'; }),
      term: countBy(D.subjective, function (q) { return q.kind === 'term'; }),
      short: countBy(D.subjective, function (q) { return q.kind === 'short'; })
    };
    var tabs = [['all', '全部', counts.all], ['fill', '填空', counts.fill], ['term', '名词解释', counts.term], ['short', '简答', counts.short]];
    var chips = tabs.map(function (t) {
      var on = S.subType === t[0];
      return '<button type="button" class="bs-chip' + (on ? ' on' : '') + '" data-act="sub-type" data-type="' + t[0] + '" aria-pressed="' + on + '">' + t[1] + '<small>' + t[2] + '</small></button>';
    }).join('');
    var weakChip = '<button type="button" class="bs-chip' + (S.subWeak ? ' on' : '') + '" data-act="sub-weak" aria-pressed="' + S.subWeak + '">只看待巩固' + (st.sWeak > 0 ? '<small>' + st.sWeak + '</small>' : '') + '</button>';

    var head = '<section class="bs-view-head"><div><h1>主观题速记</h1>' +
      '<p class="bs-sub">只收简短好背的 <b>' + D.subjective.length + '</b> 题 · 已背会 <b>' + st.sDone + '</b> · 待巩固 <b>' + st.sWeak + '</b> · 先默背，再翻答案</p></div></section>' +
      '<div class="bs-filter"><div class="bs-chips">' + chips + '</div>' + weakChip + '</div>';

    if (!ids.length) {
      return head + '<section class="bs-card bs-empty"><div class="bs-empty-ic">✓</div><h2>这里暂时没有题</h2>' +
        '<p class="bs-sub">当前筛选（' + (S.subType === 'all' ? '全部' : (S.subType === 'fill' ? '填空' : S.subType === 'term' ? '名词解释' : '简答')) + ' + 只看待巩固）下没有卡片；可能这些题都被你标成「记住了」了。</p>' +
        '<div class="bs-empty-cta"><button type="button" class="bs-btn primary" data-act="sub-weak">看全部主观题</button></div></section>';
    }

    var id = ids[S.subIdx];
    var q = byId[id];
    var rec = store.sub[id];
    var pill = rec === 1 ? '<span class="bs-pill ok">已掌握</span>' : (rec === 0 ? '<span class="bs-pill warn">待巩固</span>' : '');
    var titleCls = q.kind === 'fill' ? ' bs-qtitle-fill' : '';

    var body = '';
    if (q.kind === 'fill' && !S.revealed) {
      body += '<div class="bs-typein"><input id="bs-typein" data-role="typein" type="text" autocomplete="off" spellcheck="false" placeholder="选填：先敲下你的答案，再点核对" value="' + esc(S.typed) + '" aria-label="默写答案">' +
        '<button type="button" class="bs-btn" data-act="check-typein">核对</button></div>';
    }
    if (S.revealed) {
      body += '<button type="button" class="bs-answer bs-answer-copy' + (q.kind === 'fill' ? ' big' : '') + '" data-act="copy" data-copy="' + esc(q.answer) + '" aria-label="复制本题答案" title="点击复制答案">' +
        '<span class="bs-answer-head"><span class="bs-answer-label">参考答案</span><span class="bs-answer-meta"><span class="bs-answer-chars">' + q.chars + ' 字</span><span class="bs-copytag" aria-hidden="true">⧉ 复制</span></span></span>' +
        '<span class="bs-answer-text">' + esc(q.answer) + '</span></button>';
      if (S.typedResult === true) body += '<p class="bs-typed ok">✓ 默写正确，已记为「记住了」</p>';
      else if (S.typedResult === false) body += '<p class="bs-typed bad">✗ 和参考答案不一样，已记为「待巩固」</p>';
      body += '<div class="bs-rate"><span class="bs-rate-q">背会了吗？</span>' +
        '<button type="button" class="bs-rate-btn ok' + (rec === 1 ? ' on' : '') + '" data-act="rate" data-id="' + q.id + '" data-ok="1">✓ 记住了 <kbd>1</kbd></button>' +
        '<button type="button" class="bs-rate-btn warn' + (rec === 0 ? ' on' : '') + '" data-act="rate" data-id="' + q.id + '" data-ok="0">再背背 <kbd>2</kbd></button></div>';
    } else {
      body += '<button type="button" class="bs-reveal" data-act="reveal">' + ICON.eye + ' 显示参考答案 <kbd>空格</kbd></button>';
    }

    var card = '<section class="bs-card bs-qcard bs-anim">' +
      '<div class="bs-qmeta"><span class="bs-tag bs-tag-' + q.kind + '">' + q.label + '</span>' +
      '<span class="bs-qpos">第 ' + (S.subIdx + 1) + ' / ' + ids.length + ' 张</span><span class="bs-score">' + q.score + ' 分</span>' + pill + '</div>' +
      '<h2 class="bs-qtitle' + titleCls + '">' + fmtTitle(q.title) + '</h2>' + body + '</section>';

    var nav = '<nav class="bs-qnav" aria-label="卡片导航">' +
      '<button type="button" class="bs-btn" data-act="sub-nav" data-d="-1"' + (ids.length < 2 ? ' disabled' : '') + '>← 上一张</button>' +
      '<button type="button" class="bs-btn" data-act="sub-random"' + (ids.length < 2 ? ' disabled' : '') + '>随机一张</button>' +
      '<button type="button" class="bs-btn primary" data-act="sub-nav" data-d="1"' + (ids.length < 2 ? ' disabled' : '') + '>' + (S.subIdx >= ids.length - 1 ? '回到第 1 张 →' : '下一张 →') + '</button>' +
      '</nav>';
    var hide = S.revealed ? '<div class="bs-subtools"><button type="button" class="bs-linkbtn" data-act="unreveal">遮住答案，再默背一遍</button></div>' : '';
    var kbdHint = '<p class="bs-kbd">键盘：<kbd>空格</kbd> 看答案 · <kbd>←</kbd> <kbd>→</kbd> 翻卡 · <kbd>1</kbd> 记住了 · <kbd>2</kbd> 再背背 · <kbd>R</kbd> 随机一张</p>';

    return head + card + nav + hide + kbdHint;
  }

  // ---------- 一览（PDF 式通读） ----------
  function ovTop() {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  }
  function ovJump(id) {
    var el = id ? document.getElementById(id) : null;
    if (!el) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    if (el.classList.contains('bs-ov-q')) {
      el.classList.remove('is-flash');
      void el.offsetWidth;
      el.classList.add('is-flash');
      if (el._bsFlashT) window.clearTimeout(el._bsFlashT);
      el._bsFlashT = window.setTimeout(function () { el.classList.remove('is-flash'); }, 1700);
    }
  }
  function ovChoiceList() {
    return D.choice.map(function (q, i) {
      var opts = q.options.map(function (o, oi) {
        var isAns = oi === q.ans;
        return '<div class="bs-ov-opt' + (isAns ? ' is-ans' : '') + '">' +
          '<span class="bs-ov-key">' + LETTERS[oi] + '</span>' +
          '<span class="bs-ov-otext">' + esc(o) + '</span>' +
          (isAns ? '<span class="bs-ov-tick" aria-hidden="true">✓</span>' : '') +
          '</div>';
      }).join('');
      var copyText = LETTERS[q.ans] + '. ' + q.options[q.ans];
      return '<li class="bs-ov-q" id="ov-' + q.id + '">' +
        '<div class="bs-ov-qtop">' +
          '<span class="bs-ov-num">' + pad2(i + 1) + '</span>' +
          '<p class="bs-ov-title">' + fmtTitle(q.title) + '</p>' +
          '<button type="button" class="bs-ov-key-ans" data-act="copy" data-copy="' + esc(copyText) + '" aria-label="复制答案 ' + esc(copyText) + '" title="点击复制答案">' +
            '<span>' + LETTERS[q.ans] + '</span><span class="bs-ov-copyic" aria-hidden="true">⧉</span>' +
          '</button>' +
        '</div>' +
        '<div class="bs-ov-opts">' + opts + '</div>' +
        '</li>';
    }).join('');
  }
  function ovJudgeList() {
    return D.judge.map(function (q, i) {
      var ansText = q.ans ? '正确' : '错误';
      return '<li class="bs-ov-q" id="ov-' + q.id + '">' +
        '<div class="bs-ov-qtop">' +
          '<span class="bs-ov-num">' + pad2(i + 1) + '</span>' +
          '<p class="bs-ov-title">' + fmtTitle(q.title) + '</p>' +
          '<button type="button" class="bs-ov-verdict" data-act="copy" data-copy="' + ansText + '" aria-label="复制答案：' + ansText + '" title="点击复制答案"><small>答案</small>' + ansText + '<span class="bs-ov-copyic" aria-hidden="true">⧉</span></button>' +
        '</div>' +
        '</li>';
    }).join('');
  }
  function ovSubList(kind, list) {
    return list.filter(function (q) { return q.kind === kind; }).map(function (q, i) {
      var isFill = kind === 'fill';
      return '<li class="bs-ov-q" id="ov-' + q.id + '">' +
        '<div class="bs-ov-qtop">' +
          '<span class="bs-ov-num">' + pad2(i + 1) + '</span>' +
          '<p class="bs-ov-title' + (isFill ? ' bs-ov-title-fill' : '') + '">' + fmtTitle(q.title) + '</p>' +
          '<span class="bs-ov-chars">' + q.chars + ' 字</span>' +
        '</div>' +
        '<button type="button" class="bs-ov-a' + (isFill ? ' big' : '') + '" data-act="copy" data-copy="' + esc(q.answer) + '" aria-label="复制本题答案" title="点击复制答案">' +
          '<span class="bs-ov-atext">' + esc(q.answer) + '</span>' +
          '<span class="bs-copytag" aria-hidden="true">⧉ 复制</span>' +
        '</button>' +
        '</li>';
    }).join('');
  }
  function ovQuickTable(note) {
    var cells = D.choice.map(function (q, i) {
      return '<button type="button" class="bs-ov-cell" data-act="ov-jump" data-target="ov-' + q.id + '" aria-label="单选第 ' + (i + 1) + ' 题，答案 ' + LETTERS[q.ans] + '">' +
        '<span>' + pad2(i + 1) + '</span><b>' + LETTERS[q.ans] + '</b></button>';
    }).join('');
    var jcells = D.judge.map(function (q, i) {
      var ans = q.ans ? '正确' : '错误';
      return '<button type="button" class="bs-ov-cell bs-ov-cell-judge" data-act="ov-jump" data-target="ov-' + q.id + '" aria-label="判断第 ' + (i + 1) + ' 题，答案 ' + ans + '">' +
        '<span>' + pad2(i + 1) + '</span><b>' + ans + '</b></button>';
    }).join('');
    return '<h3>单项选择题 01–' + pad2(D.choice.length) + '</h3>' +
      '<div class="bs-ov-grid">' + cells + '</div>' +
      '<h3>判断题 01–' + pad2(D.judge.length) + '</h3>' +
      '<div class="bs-ov-grid bs-ov-grid-judge">' + jcells + '</div>' +
      '<p class="bs-ov-quicknote">' + note + '</p>';
  }
  function viewOverview() {
    var full = !!S.overviewFull;
    var list = full ? SUB_FULL : D.subjective;
    var shortTotal = D.choice.length + D.judge.length + D.subjective.length;
    var fullTotal = D.choice.length + D.judge.length + SUB_FULL.length;
    var nFill = countBy(list, function (q) { return q.kind === 'fill'; });
    var nTerm = countBy(list, function (q) { return q.kind === 'term'; });
    var nShort = countBy(list, function (q) { return q.kind === 'short'; });
    var nEssay = countBy(list, function (q) { return q.kind === 'essay'; });
    var total = D.choice.length + D.judge.length + list.length;
    var tocList = [
      ['ov-choice', '单选', D.choice.length],
      ['ov-judge', '判断', D.judge.length],
      ['ov-fill', '填空', nFill],
      ['ov-term', '名解', nTerm],
      ['ov-short', '简答', nShort]
    ];
    if (nEssay) tocList.push(['ov-essay', '论述', nEssay]);
    tocList.push(['ov-quick', '答案速查', 0]);
    var toc = tocList.map(function (t) {
      return '<button type="button" class="bs-chip" data-act="ov-jump" data-target="' + t[0] + '">' + t[1] + (t[2] ? '<small>' + t[2] + '</small>' : '') + '</button>';
    }).join('');
    var modes = '<div class="bs-ov-modes" role="group" aria-label="一览范围">' +
      '<button type="button" class="bs-ov-mode' + (full ? '' : ' on') + '" data-act="ov-mode" data-mode="short" aria-pressed="' + (!full) + '">字数少 · 好背<small>' + shortTotal + ' 题</small></button>' +
      '<button type="button" class="bs-ov-mode' + (full ? ' on' : '') + '" data-act="ov-mode" data-mode="full" aria-pressed="' + full + '">全量<small>' + fullTotal + ' 题</small></button>' +
      '</div>';
    var subline = full
      ? '共 <b>' + total + '</b> 题全展开 · 全量模式：含全部 ' + SUB_FULL.length + ' 道主观题（含论述）· 答案直接标出，点答案即可复制'
      : '共 <b>' + total + '</b> 题全展开 · 主观题只放字数少、好背的 ' + list.length + ' 题（答案都不到 60 字）· 答案直接标出，点答案即可复制';
    var back = '<button type="button" class="bs-linkbtn" data-act="ov-top">↑ 回目录</button>';
    function section(id, title, meta, listHtml) {
      return '<section class="bs-card bs-ov-sec" id="' + id + '" aria-labelledby="' + id + '-h">' +
        '<div class="bs-ov-head"><h2 id="' + id + '-h">' + title + '<small>' + meta + '</small></h2>' + back + '</div>' +
        listHtml +
        '</section>';
    }
    var subMeta = ' 题 · 点黄框答案直接复制';
    var quickNo = full ? '七' : '六';
    var quickNote = '点题号可跳回对应题目并高亮；填空题、名词解释、简答题' + (nEssay ? '、论述题' : '') + '的参考答案见上文对应小节。';
    return '<section class="bs-view-head"><div><h1>一览速记</h1>' +
        '<p class="bs-sub">' + subline + '</p></div>' + modes + '</section>' +
      '<nav class="bs-ov-nav" id="ov-toc" aria-label="一览目录">' + toc + '</nav>' +
      section('ov-choice', '一、单项选择题', D.choice.length + ' 题 · 每题 2 分 · 点答案复制', '<ol class="bs-ov-list">' + ovChoiceList() + '</ol>') +
      section('ov-judge', '二、判断题', D.judge.length + ' 题 · 每题 2 分 · 点答案复制', '<ol class="bs-ov-list">' + ovJudgeList() + '</ol>') +
      section('ov-fill', '三、填空题', nFill + subMeta, '<ol class="bs-ov-list">' + ovSubList('fill', list) + '</ol>') +
      section('ov-term', '四、名词解释', nTerm + subMeta, '<ol class="bs-ov-list">' + ovSubList('term', list) + '</ol>') +
      section('ov-short', '五、简答题', nShort + subMeta, '<ol class="bs-ov-list">' + ovSubList('short', list) + '</ol>') +
      (nEssay ? section('ov-essay', '六、论述题', nEssay + subMeta, '<ol class="bs-ov-list">' + ovSubList('essay', list) + '</ol>') : '') +
      '<section class="bs-card bs-ov-sec bs-ov-quickwrap" id="ov-quick" aria-labelledby="ov-quick-h">' +
        '<div class="bs-ov-head"><h2 id="ov-quick-h">' + quickNo + '、答案速查表<small>点题号跳回题目</small></h2>' + back + '</div>' +
        ovQuickTable(quickNote) +
        '<div class="bs-ov-foot"><button type="button" class="bs-btn" data-act="ov-top">↑ 回到顶部</button></div>' +
        '<p class="bs-ov-source">题目与参考答案来自网考平台模拟练习题库（平台口径），不等于官方阅卷标准；仅供个人复习参考。</p>' +
      '</section>';
  }

  // ---------- 视图：错题本 ----------
  function viewWrong() {
    var objW = OBJECTIVE.filter(function (q) { var r = store.obj[q.id]; return !!r && r.r === 0; });
    var subW = D.subjective.filter(function (q) { return store.sub[q.id] === 0; });
    var head = '<section class="bs-view-head"><div><h1>错题本</h1><p class="bs-sub">' +
      (objW.length + subW.length > 0 ? '共 <b>' + (objW.length + subW.length) + '</b> 道待回炉 · 答对或标「记住了」自动移出' : '做错的客观题和标「再背背」的主观题会自动进来') +
      '</p></div></section>';
    if (!objW.length && !subW.length) {
      return head + '<section class="bs-card bs-empty"><div class="bs-empty-ic">✓</div><h2>暂无错题</h2>' +
        '<p class="bs-sub">去刷几道题吧——做错的单选、判断，和标了「再背背」的主观题，会自动收进这里，方便回炉。</p>' +
        '<div class="bs-empty-cta"><a class="bs-btn primary" href="#/choice">去刷单选题</a><a class="bs-btn" href="#/judge">去练判断题</a><a class="bs-btn" href="#/subjective">去背主观题</a></div></section>';
    }
    var rows = objW.map(function (q) {
      var t = TYPE[q.id], rec = store.obj[q.id], correct, yours;
      if (t === 'choice') { correct = LETTERS[q.ans] + '. ' + q.options[q.ans]; yours = LETTERS[rec.p] + '. ' + q.options[rec.p]; }
      else { correct = q.ans ? '正确' : '错误'; yours = rec.p === 0 ? '正确' : '错误'; }
      return '<div class="bs-wrow"><div class="bs-wrow-main">' +
        '<div class="bs-qmeta"><span class="bs-tag bs-tag-' + t + '">' + (t === 'choice' ? '单选' : '判断') + '</span>' +
        '<span class="bs-wrow-ans">你选：<s>' + esc(yours) + '</s> · 正确：<b>' + esc(correct) + '</b></span></div>' +
        '<p class="bs-wrow-title">' + fmtTitle(q.title) + '</p></div>' +
        '<button type="button" class="bs-btn sm" data-act="goto-item" data-id="' + q.id + '">重做</button></div>';
    }).join('');
    var srows = subW.map(function (q) {
      return '<div class="bs-wrow"><div class="bs-wrow-main">' +
        '<div class="bs-qmeta"><span class="bs-tag bs-tag-' + q.kind + '">' + q.label + '</span><span class="bs-wrow-ans">上次标了「再背背」</span></div>' +
        '<p class="bs-wrow-title">' + fmtTitle(q.title) + '</p></div>' +
        '<button type="button" class="bs-btn sm" data-act="goto-item" data-id="' + q.id + '">重背</button></div>';
    }).join('');
    return head +
      (objW.length ? '<h2 class="bs-sec-title">客观错题 <span>' + objW.length + '</span></h2><div class="bs-wlist">' + rows + '</div>' : '') +
      (subW.length ? '<h2 class="bs-sec-title">主观待巩固 <span>' + subW.length + '</span></h2><div class="bs-wlist">' + srows + '</div>' : '');
  }

  // ---------- 渲染 ----------
  function updateThemeBtn() {
    var btn = document.getElementById('bs-theme');
    if (!btn) return;
    var dark = document.documentElement.getAttribute('data-site-theme') === 'dark';
    btn.textContent = dark ? '切到浅色' : '切到深色';
    btn.setAttribute('aria-label', dark ? '切换到浅色主题' : '切换到深色主题');
  }
  function render(scrollTop) {
    renderTabs();
    var app = document.getElementById('app');
    var y = window.scrollY;
    var html;
    if (S.route === 'home') html = viewHome();
    else if (S.route === 'choice' || S.route === 'judge' || S.route === 'mix') html = viewQuiz(S.route);
    else if (S.route === 'subjective') html = viewSubjective();
    else if (S.route === 'overview') html = viewOverview();
    else html = viewWrong();
    app.innerHTML = html;
    updateThemeBtn();
    if (scrollTop) window.scrollTo(0, 0);
    else window.scrollTo(0, y);
  }

  // ---------- 事件 ----------
  function onClick(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'pick') { pickAnswer(el.getAttribute('data-id'), parseInt(el.getAttribute('data-opt'), 10)); return; }
    if (act === 'quiz-nav') { quizNav(parseInt(el.getAttribute('data-d'), 10)); return; }
    if (act === 'jump') { jumpQuiz(parseInt(el.getAttribute('data-i'), 10)); return; }
    if (act === 'shuffle') { toggleShuffle(); return; }
    if (act === 'mix-new') { newMix(); render(true); return; }
    if (act === 'sub-type') { S.subType = el.getAttribute('data-type'); S.subIdx = 0; resetSubTransient(); render(); return; }
    if (act === 'sub-weak') { S.subWeak = !S.subWeak; S.subIdx = 0; resetSubTransient(); render(); return; }
    if (act === 'sub-nav') { subNav(parseInt(el.getAttribute('data-d'), 10)); return; }
    if (act === 'sub-random') { subRandom(); return; }
    if (act === 'reveal') { S.revealed = true; render(); return; }
    if (act === 'unreveal') { S.revealed = false; S.typedResult = null; render(); return; }
    if (act === 'check-typein') { checkTypein(); return; }
    if (act === 'rate') { rateSub(el.getAttribute('data-id'), parseInt(el.getAttribute('data-ok'), 10)); return; }
    if (act === 'goto-item') { gotoItem(el.getAttribute('data-id')); return; }
    if (act === 'ov-jump') { ovJump(el.getAttribute('data-target')); return; }
    if (act === 'ov-top') { ovTop(); return; }
    if (act === 'ov-mode') { setOverviewMode(el.getAttribute('data-mode') === 'full'); return; }
    if (act === 'copy') { copyAnswer(el); return; }
    if (act === 'reset') { resetProgress(); return; }
  }
  function setOverviewMode(full) {
    if (!!S.overviewFull === !!full) return;
    S.overviewFull = !!full;
    render();
    var head = document.getElementById('ov-toc');
    if (head && head.scrollIntoView) {
      var y = window.scrollY;
      if (y > 220) window.scrollTo(0, 0);
    }
  }

  function onDocKeydown(e) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (t && t.closest && t.closest('button, a, summary') && (e.key === ' ' || e.key === 'Enter')) return;
    var key = e.key, low = key.length === 1 ? key.toLowerCase() : key;

    if (S.route === 'choice' || S.route === 'judge' || S.route === 'mix') {
      var info = quizInfo(S.route);
      if (!info || !info.total) return;
      var q = byId[info.ids[info.idx]];
      if (!q) return;
      if (TYPE[q.id] === 'choice') {
        var i = 'abcd'.indexOf(low);
        if (i >= 0) { e.preventDefault(); pickAnswer(q.id, i); return; }
        if (key >= '1' && key <= '4' && key.length === 1) { e.preventDefault(); pickAnswer(q.id, parseInt(key, 10) - 1); return; }
      } else {
        if (key === '1' || low === 'a') { e.preventDefault(); pickAnswer(q.id, 0); return; }
        if (key === '2' || low === 'b') { e.preventDefault(); pickAnswer(q.id, 1); return; }
      }
      if (key === 'ArrowRight') { e.preventDefault(); quizNav(1); }
      else if (key === 'ArrowLeft') { e.preventDefault(); quizNav(-1); }
      else if ((key === ' ' || key === 'Enter') && store.obj[q.id]) { e.preventDefault(); quizNav(1); }
      return;
    }
    if (S.route === 'subjective') {
      if (key === ' ' || key === 'Enter') {
        if (!S.revealed) { e.preventDefault(); S.revealed = true; render(); }
      } else if (key === 'ArrowRight') { e.preventDefault(); subNav(1); }
      else if (key === 'ArrowLeft') { e.preventDefault(); subNav(-1); }
      else if (key === '1' && S.revealed) { e.preventDefault(); rateCurrent(1); }
      else if (key === '2' && S.revealed) { e.preventDefault(); rateCurrent(0); }
      else if (low === 'r') { e.preventDefault(); subRandom(); }
    }
  }

  function init() {
    var app = document.getElementById('app');
    app.addEventListener('click', onClick);
    app.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'bs-typein') S.typed = e.target.value;
    });
    app.addEventListener('keydown', function (e) {
      if (e.target && e.target.id === 'bs-typein' && e.key === 'Enter') { e.preventDefault(); checkTypein(); }
    });
    document.addEventListener('keydown', onDocKeydown);
    document.addEventListener('sitethemechange', updateThemeBtn);
    var themeBtn = document.getElementById('bs-theme');
    if (themeBtn) themeBtn.addEventListener('click', function () { if (window.ToolSiteTheme) window.ToolSiteTheme.toggle(); });
    window.addEventListener('hashchange', function () { enterRoute(routeFromHash()); });
    S.route = routeFromHash();
    if (S.route === 'mix' && !S.mixIds.length) newMix();
    render(true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();