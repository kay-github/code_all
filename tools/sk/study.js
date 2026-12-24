(function () {
  'use strict';

  var COURSE = window.SK_COURSE;
  var PAPERS = window.SK_PAPERS;
  var PRACTICE = window.SK_PRACTICE;
  var RECITE = window.SK_RECITE || { meta: {}, items: [] };
  var SPRINT = window.SK_SPRINT || { meta: {}, recite: [], bank: [], sprintQuiz: [], maps: [], outlines: [], chapters: [] };
  var APP = document.getElementById('app');
  var TABS_EL = document.getElementById('tabs');

  if (!COURSE || !PAPERS || !PRACTICE || !APP) {
    if (APP) APP.innerHTML = '<section class="card"><h1>数据加载失败</h1><p>请刷新页面重试。</p></section>';
    return;
  }

  var STORE_KEY = 'sk14070:v1';
  var LETTERS = ['A', 'B', 'C', 'D', 'E'];
  var EXAM_START = '2027-01-09T09:00:00+08:00';
  var EXAM_END = '2027-01-17T23:59:00+08:00';
  var SIGNUP_END = '2026-12-22T22:00:00+08:00';

  var TABS = [
    ['home', '首页'],
    ['chapters', '章节学习'],
    ['recite', '背诵页'],
    ['papers', '真题演练'],
    ['practice', '章节练习'],
    ['exam', '模拟考试'],
    ['sprint', '冲刺资料'],
    ['mistakes', '错题本'],
    ['sources', '资料与来源']
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function loadSaved() {
    var base = {
      attempts: {}, wrong: {}, fav: {}, read: {}, revealed: {}, recite: {},
      ui: {
        chapter: 'ch01', pracChapter: 'all', pracType: 'single', reciteType: 'all', reciteChapter: 'all', reciteStatus: 'all',
        sprintBankType: 'all', sprintBankChapter: 'all', sprintChoiceType: 'all', sprintChoiceChapter: 'all'
      },
      exams: [], lastResult: null, exam: null
    };
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return base;
      var obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return base;
      Object.keys(base).forEach(function (k) {
        if (obj[k] === undefined) obj[k] = base[k];
      });
      ['attempts', 'wrong', 'fav', 'read', 'revealed', 'recite', 'ui'].forEach(function (k) {
        if (!obj[k] || typeof obj[k] !== 'object') obj[k] = base[k];
      });
      if (!Array.isArray(obj.exams)) obj.exams = [];
      if (!obj.ui.chapter) obj.ui.chapter = 'ch01';
      if (!obj.ui.pracChapter) obj.ui.pracChapter = 'all';
      if (!obj.ui.pracType) obj.ui.pracType = 'single';
      if (!obj.ui.reciteType) obj.ui.reciteType = 'all';
      if (!obj.ui.reciteChapter) obj.ui.reciteChapter = 'all';
      if (!obj.ui.reciteStatus) obj.ui.reciteStatus = 'all';
      if (!obj.ui.sprintBankType) obj.ui.sprintBankType = 'all';
      if (!obj.ui.sprintBankChapter) obj.ui.sprintBankChapter = 'all';
      if (!obj.ui.sprintChoiceType) obj.ui.sprintChoiceType = 'all';
      if (!obj.ui.sprintChoiceChapter) obj.ui.sprintChoiceChapter = 'all';
      return obj;
    } catch (e) {
      return base;
    }
  }

  var saved = loadSaved();
  var state = { revealAll: false, reciteOpen: {}, reciteAllOpen: false, multiPick: {}, sprintOpen: {}, sprintAllOpen: false };
  var timerId = null;
  var routeKey = '';

  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(saved)); } catch (e) { /* 存储满或被禁用时忽略 */ }
  }

  /* ---------- 题目索引 ---------- */
  var QINDEX = {};
  var PAPER_Q = {};
  PAPERS.forEach(function (paper) {
    var ids = [];
    paper.sections.forEach(function (sec) {
      sec.questions.forEach(function (q) {
        var isChoice = Array.isArray(q.options) && q.options.length > 0;
        QINDEX[q.id] = {
          id: q.id, type: isChoice ? 'choice' : 'subjective', source: 'paper',
          paperId: paper.id, paperShort: paper.short, sectionId: sec.id, section: sec.title,
          no: q.no, q: q.q, options: q.options || null,
          answer: q.answer, exp: q.exp || '', perScore: sec.perScore
        };
        ids.push(q.id);
      });
    });
    PAPER_Q[paper.id] = ids;
  });

  var PRACTICE_Q = { singles: [], judges: [], calcs: [] };
  PRACTICE.singles.forEach(function (q) {
    QINDEX[q.id] = {
      id: q.id, type: 'single', source: 'practice', sourceLabel: '章节练习 · 单选',
      chapter: q.chapter, q: q.q, options: q.options, answer: q.answer, exp: q.exp || ''
    };
    PRACTICE_Q.singles.push(QINDEX[q.id]);
  });
  PRACTICE.judges.forEach(function (q) {
    QINDEX[q.id] = {
      id: q.id, type: 'judge', source: 'practice', sourceLabel: '章节练习 · 判断',
      chapter: q.chapter, q: q.q, options: null, answer: q.answer, exp: q.exp || ''
    };
    PRACTICE_Q.judges.push(QINDEX[q.id]);
  });
  PRACTICE.calcs.forEach(function (q) {
    QINDEX[q.id] = {
      id: q.id, type: 'calc', source: 'practice', sourceLabel: '章节练习 · 计算',
      chapter: q.chapter, title: q.title || '', q: q.q, options: null,
      answer: q.answer, exp: q.exp || ''
    };
    PRACTICE_Q.calcs.push(QINDEX[q.id]);
  });

  SPRINT.bank.concat(SPRINT.sprintQuiz).forEach(function (q) {
    QINDEX[q.id] = {
      id: q.id, no: q.no, type: q.type, source: 'sprint', sourceLabel: q.sourceLabel || '冲刺资料',
      chapter: q.chapter, q: q.q, options: q.options || null, answer: q.answer,
      exp: q.exp || '', note: q.note || '', refLabel: q.refLabel || ''
    };
  });

  /* ---------- 背诵卡片索引（本站整理 + 真题主观题自动汇入） ---------- */
  var RECITE_Q = [];
  var RECITE_TYPE_LABEL = { '名解': '名词解释', '简答': '简答', '论述': '论述', '计算': '计算', '易错': '易错判断', '真题主观': '真题主观题' };
  (RECITE.items || []).forEach(function (it) {
    RECITE_Q.push({
      id: it.id, chapter: it.chapter || '', type: it.type, q: it.q, answer: it.a,
      tip: it.tip || '', sourceLabel: '', authored: true
    });
  });
  var PAPER_SUBJ_TYPE = { term: '名解', short: '简答', essay: '论述', calc: '计算' };
  PAPERS.forEach(function (paper) {
    paper.sections.forEach(function (sec) {
      if (Array.isArray(sec.questions) && sec.questions.length && Array.isArray(sec.questions[0].options)) return;
      sec.questions.forEach(function (q) {
        RECITE_Q.push({
          id: 'rcp-' + q.id, paperQid: q.id, paperId: paper.id, chapter: '', type: '真题主观',
          paperType: PAPER_SUBJ_TYPE[sec.id] || '主观', q: q.q, answer: q.answer, tip: q.exp || '',
          sourceLabel: paper.short + ' · ' + sec.title + ' 第 ' + q.no + ' 题', authored: false
        });
      });
    });
  });
  var RECITE_INDEX = {};
  RECITE_Q.forEach(function (c) { RECITE_INDEX[c.id] = c; });

  function chapterTitle(chId) {
    for (var i = 0; i < COURSE.chapters.length; i++) {
      if (COURSE.chapters[i].id === chId) return '第 ' + COURSE.chapters[i].no + ' 章 ' + COURSE.chapters[i].title;
    }
    return '';
  }

  /* ---------- 工具函数 ---------- */
  function fmtClock(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }

  function fmtDur(sec) {
    var m = Math.floor(sec / 60);
    var r = sec % 60;
    return m + ' 分 ' + r + ' 秒';
  }

  function fmtDate(t) {
    try {
      return new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    } catch (e) { return ''; }
  }

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function daysLeft(iso) {
    return Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
  }

  function answerText(q) {
    if (q.type === 'judge') return q.answer === 'A' ? 'A（正确）' : 'B（错误）';
    return q.answer;
  }

  function optList(q) {
    if (q.type === 'judge') return [{ k: 'A', t: '正确' }, { k: 'B', t: '错误' }];
    return (q.options || []).map(function (t, i) { return { k: LETTERS[i], t: t }; });
  }

  /* ---------- 通用题目卡片 ---------- */
  function renderQuestion(q, o) {
    o = o || {};
    var isObj = q.type === 'single' || q.type === 'judge' || q.type === 'choice' || q.type === 'multi';
    var isMulti = q.type === 'multi';
    var attempt = o.override || saved.attempts[q.id] || null;
    var pick = state.multiPick[q.id] || {};
    var noteHtml = q.exp ? '解析：' + esc(q.exp) : (q.note ? esc(q.note) : '');
    var badges = [];
    if (q.source === 'paper') badges.push('<span class="badge accent">' + esc(q.paperShort) + '</span>');
    else if (q.sourceLabel) badges.push('<span class="badge accent">' + esc(q.sourceLabel) + '</span>');
    if (saved.fav[q.id]) badges.push('<span class="badge warn">★ 收藏</span>');
    if (saved.wrong[q.id]) badges.push('<span class="badge bad">错题本</span>');

    var h = '<article class="q-card" id="q-' + esc(q.id) + '">';
    h += '<div class="q-head"><span class="q-no">' + esc(o.label || '') + '</span><span>' + badges.join(' ') + '</span></div>';
    h += '<div class="q-text">' + esc(q.q) + '</div>';

    if (isObj) {
      var opts = optList(q);
      h += '<div class="opts">';
      opts.forEach(function (op) {
        var cls = 'opt';
        var disabled = attempt ? ' disabled' : '';
        var isAns = isMulti ? q.answer.indexOf(op.k) !== -1 : op.k === q.answer;
        if (attempt) {
          if (isAns) cls += ' correct';
          else if (attempt.p && attempt.p.indexOf(op.k) !== -1) cls += ' wrong';
          else cls += ' dim';
        } else if (isMulti && pick[op.k]) {
          cls += ' picked';
        }
        var act = isMulti ? 'mpick' : 'pick';
        h += '<button type="button" class="' + cls + '" data-act="' + act + '" data-qid="' + esc(q.id) + '" data-opt="' + op.k + '"' + disabled + ' aria-pressed="' + ((isMulti && !attempt && pick[op.k]) ? 'true' : 'false') + '">' +
          '<span class="letter">' + op.k + '</span><span>' + esc(op.t) + '</span></button>';
      });
      h += '</div>';
      if (isMulti && !attempt) {
        var pickCount = Object.keys(pick).length;
        h += '<div class="btn-row multi-actions"><button type="button" class="btn small primary" data-act="msubmit" data-qid="' + esc(q.id) + '"' + (pickCount ? '' : ' disabled') + '>提交答案' + (pickCount ? '（已选 ' + pickCount + ' 项）' : '') + '</button><span class="muted">多选题：选好全部选项后提交，提交前可反复修改。</span></div>';
      }

      if (attempt) {
        if (attempt.ok) {
          h += '<div class="answer-box ok"><b class="label">✅ 回答正确 · 你的答案：' + esc(attempt.p) + '</b>';
          if (noteHtml) h += '<div class="exp">' + noteHtml + '</div>';
          h += '</div>';
        } else {
          h += '<div class="answer-box bad"><b class="label">❌ 回答错误 · ' + (attempt.p ? '你的答案：' + esc(attempt.p) + ' · ' : '未作答 · ') + '正确答案：' + esc(answerText(q)) + '</b>';
          if (noteHtml) h += '<div class="exp">' + noteHtml + '</div>';
          h += '</div>';
        }
      }
    } else {
      var reveal = o.forceAnswer || state.revealAll || saved.revealed[q.id];
      if (q.title) h += '<p class="muted">【' + esc(q.title) + '】</p>';
      if (reveal) {
        h += '<div class="answer-box ref"><b class="label">' + esc(q.refLabel || '参考答案（本站自行整理，非官方答案）') + '</b><div class="body">' + esc(q.answer) + '</div>';
        var subNote = q.exp ? '说明：' + esc(q.exp) : (q.note ? esc(q.note) : '');
        if (subNote) h += '<div class="exp">' + subNote + '</div>';
        h += '</div>';
      } else {
        h += '<div class="btn-row"><button type="button" class="btn small" data-act="reveal" data-qid="' + esc(q.id) + '">查看参考答案</button></div>';
      }
    }

    if (!o.noTools) {
      h += '<div class="q-tools">';
      h += '<button type="button" class="icon-btn" data-act="fav" data-qid="' + esc(q.id) + '" aria-pressed="' + (saved.fav[q.id] ? 'true' : 'false') + '">' + (saved.fav[q.id] ? '★ 已收藏' : '☆ 收藏') + '</button>';
      if (saved.wrong[q.id]) {
        h += '<button type="button" class="icon-btn" data-act="wrongdel" data-qid="' + esc(q.id) + '">移出错题本</button>';
      } else if (!isObj && (saved.revealed[q.id] || state.revealAll || o.forceAnswer)) {
        h += '<button type="button" class="icon-btn" data-act="wrongadd" data-qid="' + esc(q.id) + '">加入错题本</button>';
      }
      if (!isObj && !saved.revealed[q.id] && !o.forceAnswer && !state.revealAll) {
        h += '<button type="button" class="icon-btn" data-act="wrongadd" data-qid="' + esc(q.id) + '">加入错题本</button>';
      }
      if (isObj && saved.attempts[q.id] && !o.override) {
        h += '<button type="button" class="icon-btn" data-act="redo" data-qid="' + esc(q.id) + '">重做</button>';
      }
      if (q.source === 'practice' && q.chapter) {
        h += '<button type="button" class="icon-btn" data-act="go-chapter" data-ch="' + esc(q.chapter) + '">看 ' + esc(chapterTitle(q.chapter)) + '</button>';
      }
      h += '</div>';
    }
    h += '</article>';
    return h;
  }

  /* ---------- 首页 ---------- */
  function statOfAttempts() {
    var ids = Object.keys(saved.attempts);
    var right = 0;
    ids.forEach(function (id) { if (saved.attempts[id].ok) right++; });
    return { total: ids.length, right: right, rate: ids.length ? Math.round(right / ids.length * 100) : 0 };
  }

  function renderHome() {
    var meta = COURSE.meta;
    var readCount = COURSE.chapters.filter(function (c) { return saved.read[c.id]; }).length;
    var st = statOfAttempts();
    var totalPoints = COURSE.chapters.reduce(function (a, c) { return a + c.points.length; }, 0);
    var totalPaperQ = PAPERS.reduce(function (a, p) {
      return a + p.sections.reduce(function (b, s) { return b + s.questions.length; }, 0);
    }, 0);
    var totalPractice = PRACTICE.singles.length + PRACTICE.judges.length + PRACTICE.calcs.length;
    var totalRecite = RECITE_Q.length;
    var reciteRated = 0;
    RECITE_Q.forEach(function (c) { if (saved.recite[c.id]) reciteRated++; });
    var dExam = daysLeft(EXAM_START);
    var dSignup = daysLeft(SIGNUP_END);
    var now = Date.now();
    var examLine;
    if (now >= new Date(EXAM_START).getTime() && now <= new Date(EXAM_END).getTime()) {
      examLine = '考试进行中';
    } else if (dExam > 0) {
      examLine = dExam + ' 天';
    } else {
      examLine = '已结束';
    }
    var signupLine = dSignup > 0 ? '还剩 ' + dSignup + ' 天' : '已截止';
    var best = 0;
    saved.exams.forEach(function (e) { if (e.score > best) best = e.score; });

    var h = '';
    h += '<section class="hero">';
    h += '<div class="hero-grid"><div>';
    h += '<div class="eyebrow">四川省高等教育自学考试 · 27.3 次应用型省考 · 成都文理学院</div>';
    h += '<h1>14070 企业运营管理 · 自习室</h1>';
    h += '<p>专业：' + esc(meta.major) + ' · ' + esc(meta.credits) + '</p>';
    h += '<p class="muted">指定教材：王磊、王成飞 主编《企业运营管理》（清华大学出版社 2019 年 5 月第 1 版）</p>';
    h += '<p><span class="badge ok">已核验匹配 · 12 章 38 节</span> <button type="button" class="btn small ghost" data-to="#/sources">查看核验依据</button></p>';
    h += '<div class="btn-row"><button type="button" class="btn primary" data-to="#/chapters">开始学习</button>';
    h += '<button type="button" class="btn" data-to="#/recite">背主观题</button>';
    h += '<button type="button" class="btn" data-to="#/papers">做套真题</button>';
    h += '<button type="button" class="btn ghost" data-to="#/practice">章节练习</button></div>';
    h += '</div><div class="countdown">';
    h += '<div><span class="muted">距 2027-01-09 考试开始</span><div class="big">' + esc(examLine) + '</div></div>';
    h += '<div class="muted">考试窗口：' + esc(meta.examWindow) + '</div>';
    h += '<div class="muted">报考缴费：' + esc(meta.signup) + ' <b>' + esc(signupLine) + '</b></div>';
    h += '<div class="muted">准考证打印：' + esc(meta.ticket) + '</div>';
    h += '</div></div></section>';

    h += '<section class="grid five">';
    h += '<div class="stat"><b>' + COURSE.chapters.length + ' 章</b><span>' + totalPoints + ' 个知识要点</span></div>';
    h += '<div class="stat"><b>' + PAPERS.length + ' 套</b><span>全卷真题 · ' + totalPaperQ + ' 题</span></div>';
    h += '<div class="stat"><b>' + totalRecite + ' 张</b><span>背诵卡片（含真题主观）</span></div>';
    h += '<div class="stat"><b>' + totalPractice + ' 道</b><span>章节练习与计算</span></div>';
    h += '<div class="stat"><b>' + readCount + ' / ' + COURSE.chapters.length + '</b><span>已学章节</span></div>';
    h += '</section>';

    h += '<section class="card">';
    h += '<h2>从这里开始</h2><div class="grid four">';
    h += '<button type="button" class="quick" data-to="#/chapters"><b>章节学习</b><span>按教材 ' + COURSE.chapters.length + ' 章整理要点与页码，5–10 分钟一章</span></button>';
    h += '<button type="button" class="quick" data-to="#/recite"><b>背诵页</b><span>' + totalRecite + ' 张卡片：名解、简答、论述、计算模板与真题主观题，遮答案自测</span></button>';
    h += '<button type="button" class="quick" data-to="#/practice"><b>章节练习</b><span>单选、判断、计算按章刷题，即时判分</span></button>';
    h += '<button type="button" class="quick" data-to="#/papers"><b>真题演练</b><span>4 套全卷 ' + totalPaperQ + ' 题：全国卷 2 套 + 外省同代码卷 2 套</span></button>';
    h += '</div></section>';

    var sprintTotal = (SPRINT.bank || []).length + (SPRINT.sprintQuiz || []).length;
    h += '<section class="card"><div class="q-head"><div><h2>冲刺资料包</h2><p class="muted">新整理的冲刺课四份资料：速记宝典 ' + (SPRINT.recite || []).length + ' 条简答、补漏百题斩 ' + (SPRINT.bank || []).length + ' 题、冲刺演示文稿 ' + (SPRINT.sprintQuiz || []).length + ' 道选择题、全书导图 + 12 章章节框架图与考点清单。</p></div><span class="badge accent">2026-12-24 新增</span></div>';
    h += '<div class="btn-row"><button type="button" class="btn small primary" data-to="#/sprint/recite">速记简答 · ' + (SPRINT.recite || []).length + ' 条</button>';
    h += '<button type="button" class="btn small" data-to="#/sprint/bank">补漏百题 · ' + (SPRINT.bank || []).length + ' 题</button>';
    h += '<button type="button" class="btn small" data-to="#/sprint/choice">冲刺选择 · ' + (SPRINT.sprintQuiz || []).length + ' 题</button>';
    h += '<button type="button" class="btn small ghost" data-to="#/sprint/maps">框架图与考点清单</button>';
    h += '<span class="muted">刷题记录与背诵自评和现有错题本 / 背诵页共用；共 ' + sprintTotal + ' 道新题。</span></div></section>';

    h += '<section class="card" id="flow"><h2>推荐学习流程（6 步）</h2>';
    h += '<p class="muted">按“理解 → 背诵 → 练习 → 真题 → 模考 → 回炉”的顺序走，每天 1–1.5 小时即可在考前完成两轮。</p>';
    h += '<div class="flow">';
    (COURSE.flow || []).forEach(function (f) {
      h += '<div class="flow-step"><div class="flow-no">' + f.no + '</div><div class="flow-body"><div class="flow-head"><b>' + esc(f.title) + '</b><button type="button" class="btn small" data-to="' + esc(f.to) + '">' + esc(f.label) + ' →</button></div><p>' + esc(f.desc) + '</p></div></div>';
    });
    h += '</div></section>';

    h += '<section class="card"><h2>考试与报考时间</h2>';
    COURSE.timeline.forEach(function (t) {
      h += '<div class="formula"><b>' + esc(t.k) + '</b><div><div>' + esc(t.v) + '</div><small class="muted">' + esc(t.note) + '</small></div></div>';
    });
    h += '<div class="note warn">更新于 ' + esc(meta.updated) + '：27.3 次省考报考缴费窗口为 ' + esc(meta.signup) + '，35 元/科，缴费成功才算报考成功。若已报考，请保留缴费凭证并在 2027-01-07 后打印准考证。</div>';
    h += '</section>';

    h += '<section class="card"><h2>课程简表所列教材与核验依据</h2>';
    h += '<div class="formula"><b>教材</b><div>' + esc(meta.textbook.title) + '（' + esc(meta.textbook.authors) + '）</div></div>';
    h += '<div class="formula"><b>出版信息</b><div>' + esc(meta.textbook.publisher) + ' · ' + esc(meta.textbook.edition) + ' · ISBN ' + esc(meta.textbook.isbn) + ' · ' + esc(meta.textbook.pages) + '</div></div>';
    h += '<div class="formula"><b>官方依据</b><div>' + esc(meta.textbook.basis) + '</div></div>';
    h += '<div class="btn-row"><a class="btn small" href="' + esc(meta.textbook.url) + '" target="_blank" rel="noopener noreferrer">查看清华大学出版社页面 ↗</a>';
    h += '<button type="button" class="btn small ghost" data-to="#/sources">全部资料来源</button></div>';
    h += '</section>';

    h += '<section class="card"><h2>我的学习进度</h2>';
    h += '<div class="grid four">';
    h += '<div class="stat"><b>' + st.total + '</b><span>已做题目（不含模考）</span></div>';
    h += '<div class="stat"><b>' + st.rate + '%</b><span>作答正确率</span></div>';
    h += '<div class="stat"><b>' + Object.keys(saved.wrong).length + '</b><span>错题本题目</span></div>';
    h += '<div class="stat"><b>' + saved.exams.length + ' 次</b><span>模拟考试' + (best ? ' · 最高 ' + best + ' 分' : '') + '</span></div>';
    h += '</div>';
    h += '<label class="muted" for="read-progress">已学章节进度：' + readCount + ' / ' + COURSE.chapters.length + '</label>';
    h += '<progress id="read-progress" max="' + COURSE.chapters.length + '" value="' + readCount + '"></progress>';
    h += '<label class="muted" for="recite-progress">背诵卡片自评进度：' + reciteRated + ' / ' + totalRecite + '</label>';
    h += '<progress id="recite-progress" max="' + totalRecite + '" value="' + reciteRated + '"></progress>';
    h += '<div class="btn-row"><button type="button" class="btn small" data-to="#/mistakes">打开错题本</button>';
    h += '<button type="button" class="btn small" data-act="export">导出学习记录备份</button>';
    h += '<span class="muted">记录保存在本机浏览器，无需登录；换设备可在错题本页导出 / 导入备份。</span></div>';
    h += '</section>';

    h += '<section class="card"><h2>复习计划（约 24 天，可按实际调整）</h2>';
    COURSE.plan.forEach(function (p) {
      h += '<div class="formula"><b>' + esc(p.stage) + '</b><div><b>' + esc(p.focus) + '</b><div>' + esc(p.desc) + '</div></div></div>';
    });
    h += '</section>';

    h += '<section class="card"><h2>使用说明</h2><ul class="clean">';
    COURSE.guide.forEach(function (g) { h += '<li>' + esc(g) + '</li>'; });
    h += '</ul></section>';

    return h;
  }

  /* ---------- 章节学习 ---------- */
  function renderChapters(sub) {
    var chs = COURSE.chapters;
    var cur = null;
    chs.forEach(function (c) { if (c.id === sub) cur = c; });
    if (!cur) cur = chs[0];

    var h = '<div class="chapter-layout">';
    h += '<nav class="chapter-nav" aria-label="章节列表">';
    chs.forEach(function (c) {
      h += '<button type="button" class="chapter-btn" data-to="#/chapters/' + c.id + '" aria-current="' + (c.id === cur.id ? 'true' : 'false') + '">' +
        '<span class="num">' + c.no + '</span><span>' + esc(c.title) + '</span>' +
        (saved.read[c.id] ? '<span class="done-dot">✓ 已学</span>' : '') + '</button>';
    });
    h += '</nav>';

    h += '<div class="chapter-main">';
    h += '<section class="card">';
    h += '<div class="q-head"><span class="badge accent">第 ' + cur.no + ' 章 · 教材第 ' + esc(cur.pages) + ' 页</span>';
    h += '<button type="button" class="icon-btn" data-act="markread" data-ch="' + esc(cur.id) + '" aria-pressed="' + (saved.read[cur.id] ? 'true' : 'false') + '">' + (saved.read[cur.id] ? '✓ 已学（点击取消）' : '标记为已学') + '</button></div>';
    h += '<h1>' + esc(cur.title) + '</h1>';
    h += '<div class="section-list">';
    cur.sections.forEach(function (s) {
      h += '<span class="badge">' + esc(s.t) + ' · P' + esc(s.p) + '</span>';
    });
    h += '</div>';
    h += '<p>' + esc(cur.intro) + '</p>';
    h += '</section>';

    h += '<section class="card"><h2>核心知识要点（' + cur.points.length + ' 条）</h2>';
    cur.points.forEach(function (p, i) {
      h += '<div class="point"><h3><span class="idx">' + (i + 1 < 10 ? '0' : '') + (i + 1) + '</span>' + esc(p.t) + '</h3><p>' + esc(p.b) + '</p></div>';
    });
    h += '</section>';

    if (cur.tips && cur.tips.length) {
      h += '<section class="card"><h2>考点提示</h2><ul class="clean">';
      cur.tips.forEach(function (t) { h += '<li>' + esc(t) + '</li>'; });
      h += '</ul></section>';
    }

    var chPractice = PRACTICE_Q.singles.filter(function (q) { return q.chapter === cur.id; }).length +
      PRACTICE_Q.judges.filter(function (q) { return q.chapter === cur.id; }).length +
      PRACTICE_Q.calcs.filter(function (q) { return q.chapter === cur.id; }).length;

    h += '<div class="btn-row mb">';
    h += '<button type="button" class="btn primary" data-act="practice-chapter" data-ch="' + esc(cur.id) + '">练本章题（' + chPractice + ' 道）</button>';
    if (cur.no > 1) h += '<button type="button" class="btn" data-to="#/chapters/' + chs[cur.no - 2].id + '">← 上一章</button>';
    if (cur.no < chs.length) h += '<button type="button" class="btn" data-to="#/chapters/' + chs[cur.no].id + '">下一章 →</button>';
    h += '</div>';

    h += '</div></div>';
    return h;
  }

  /* ---------- 背诵页 ---------- */
  var RECITE_STATUS_LABEL = { ok: '会了 ✓', mid: '有点模糊', no: '不会 ✗', todo: '未自评' };

  function reciteStatusOf(id) { return saved.recite[id] || ''; }

  function reciteFiltered() {
    var ui = saved.ui;
    return RECITE_Q.filter(function (c) {
      if (ui.reciteType !== 'all' && c.type !== ui.reciteType) return false;
      if (ui.reciteChapter !== 'all' && c.chapter !== ui.reciteChapter) return false;
      if (ui.reciteStatus !== 'all') {
        var st = reciteStatusOf(c.id);
        if (ui.reciteStatus === 'todo') { if (st) return false; }
        else if (ui.reciteStatus === 'weak') { if (st !== 'mid' && st !== 'no') return false; }
        else if (st !== ui.reciteStatus) return false;
      }
      return true;
    });
  }

  function renderRecite() {
    var ui = saved.ui;
    var total = RECITE_Q.length;
    var counts = { ok: 0, mid: 0, no: 0 };
    RECITE_Q.forEach(function (c) { var st = reciteStatusOf(c.id); if (counts[st] !== undefined) counts[st]++; });
    var rated = counts.ok + counts.mid + counts.no;

    var h = '<section class="card">';
    h += '<h1>背诵页</h1>';
    h += '<p>' + esc((RECITE.meta && RECITE.meta.intro) || '') + '</p>';
    h += '<div class="grid four">';
    h += '<div class="stat"><b>' + total + ' 张</b><span>全部卡片</span></div>';
    h += '<div class="stat"><b>' + rated + ' 张</b><span>已自评</span></div>';
    h += '<div class="stat"><b>' + counts.ok + ' 张</b><span>会了</span></div>';
    h += '<div class="stat"><b>' + (counts.mid + counts.no) + ' 张</b><span>模糊 + 不会（待二刷）</span></div>';
    h += '</div>';
    h += '<div class="scorebar"><span>自评进度 <b>' + rated + ' / ' + total + '</b></span><span>' + (total ? Math.round(rated / total * 100) : 0) + '%</span></div>';
    h += '<div class="note"><b>怎么用：</b>先看题干，在心里或纸上列出答题要点（名解 2–3 句，简答列 4–6 点，论述“定义 + 分点 + 小结”，计算先写公式）；再点“显示答案”对照，按真实掌握程度点“会了 / 有点模糊 / 不会”。二轮复习时用“待二刷（模糊 + 不会）”或“未自评”筛选，只看没掌握的卡。</div>';
    h += '<div class="btn-row"><button type="button" class="btn small" data-act="recite-toggle-all">' + (state.reciteAllOpen ? '收起当前全部答案' : '展开当前全部答案') + '</button>';
    h += '<button type="button" class="btn small ghost" data-act="recite-random">随机抽一张背</button></div>';
    h += '</section>';

    /* 筛选：题型 */
    h += '<section class="card"><h2>筛选</h2>';
    var typeOrder = ['all', '名解', '简答', '论述', '计算', '易错', '真题主观'];
    h += '<h3>按题型</h3><div class="chips">';
    typeOrder.forEach(function (t) {
      var n = t === 'all' ? total : RECITE_Q.filter(function (c) { return c.type === t; }).length;
      var label = t === 'all' ? '全部' : (t === '真题主观' ? '真题主观题' : (RECITE_TYPE_LABEL[t] || t));
      h += '<button type="button" class="chip' + (ui.reciteType === t ? ' on' : '') + '" data-act="recite-type" data-type="' + t + '" aria-pressed="' + (ui.reciteType === t ? 'true' : 'false') + '">' + label + ' · ' + n + '</button>';
    });
    h += '</div>';

    h += '<h3>按章节</h3><div class="chips">';
    h += '<button type="button" class="chip' + (ui.reciteChapter === 'all' ? ' on' : '') + '" data-act="recite-chapter" data-ch="all" aria-pressed="' + (ui.reciteChapter === 'all' ? 'true' : 'false') + '">全部章节</button>';
    COURSE.chapters.forEach(function (ch) {
      var n = RECITE_Q.filter(function (c) { return c.chapter === ch.id; }).length;
      h += '<button type="button" class="chip' + (ui.reciteChapter === ch.id ? ' on' : '') + '" data-act="recite-chapter" data-ch="' + ch.id + '" aria-pressed="' + (ui.reciteChapter === ch.id ? 'true' : 'false') + '">第' + ch.no + '章 · ' + n + '</button>';
    });
    h += '</div>';

    h += '<h3>按掌握程度</h3><div class="chips">';
    var statuses = [
      ['all', '全部', total],
      ['todo', '未自评', total - rated],
      ['weak', '待二刷（模糊 + 不会）', counts.mid + counts.no],
      ['no', '不会', counts.no],
      ['mid', '有点模糊', counts.mid],
      ['ok', '会了', counts.ok]
    ];
    statuses.forEach(function (it) {
      h += '<button type="button" class="chip' + (ui.reciteStatus === it[0] ? ' on' : '') + '" data-act="recite-status" data-status="' + it[0] + '" aria-pressed="' + (ui.reciteStatus === it[0] ? 'true' : 'false') + '">' + it[1] + ' · ' + it[2] + '</button>';
    });
    h += '</div></section>';

    var list = reciteFiltered();
    h += '<section class="card"><div class="scorebar"><span>当前筛选 <b>' + list.length + '</b> 张</span><span class="muted">点击“显示答案”对照，按真实掌握程度自评</span></div>';
    if (!list.length) {
      h += '<div class="note">没有符合当前筛选条件的卡片。换一个筛选条件，或点上面“全部”重置。</div>';
    }
    list.forEach(function (c, i) {
      var st = reciteStatusOf(c.id);
      var open = state.reciteAllOpen || !!state.reciteOpen[c.id];
      var typeLabel = c.type === '真题主观' ? ('真题 · ' + (c.paperType || '主观')) : (RECITE_TYPE_LABEL[c.type] || c.type);
      var meta = [];
      if (c.chapter) meta.push(chapterTitle(c.chapter));
      if (c.sourceLabel) meta.push(c.sourceLabel);
      h += '<article class="recite-card" id="rc-' + esc(c.id) + '">';
      h += '<div class="q-head"><span class="q-no">' + (i + 1) + '</span><span class="badge accent">' + esc(typeLabel) + '</span>';
      if (st) h += '<span class="badge recite-tag-' + st + '">' + RECITE_STATUS_LABEL[st] + '</span>';
      h += '<span class="q-meta">' + esc(meta.join(' · ')) + '</span></div>';
      h += '<div class="q-text recite-q">' + esc(c.q) + '</div>';
      if (open) {
        h += '<div class="answer-box ref"><b class="label">参考答案（本站按教材与公开资料整理，非官方答案）</b><div class="answer-body">' + esc(c.answer) + '</div>';
        if (c.tip) h += '<div class="exp">记忆锚点：' + esc(c.tip) + '</div>';
        h += '</div>';
      }
      h += '<div class="btn-row recite-actions">';
      h += '<button type="button" class="btn small" data-act="recite-toggle" data-id="' + esc(c.id) + '">' + (open ? '收起答案' : '显示答案') + '</button>';
      h += '<button type="button" class="btn small rate-ok" data-act="recite-rate" data-id="' + esc(c.id) + '" data-rate="ok" aria-pressed="' + (st === 'ok' ? 'true' : 'false') + '">会了 ✓</button>';
      h += '<button type="button" class="btn small rate-mid" data-act="recite-rate" data-id="' + esc(c.id) + '" data-rate="mid" aria-pressed="' + (st === 'mid' ? 'true' : 'false') + '">有点模糊</button>';
      h += '<button type="button" class="btn small rate-no" data-act="recite-rate" data-id="' + esc(c.id) + '" data-rate="no" aria-pressed="' + (st === 'no' ? 'true' : 'false') + '">不会 ✗</button>';
      if (c.paperQid) h += '<button type="button" class="btn small ghost" data-to="#/papers/' + esc(c.paperId) + '">去原卷做这题 →</button>';
      h += '</div></article>';
    });
    h += '</section>';

    if (COURSE.formulas && COURSE.formulas.length) {
      h += '<section class="card"><h2>计算题公式速记（' + COURSE.formulas.length + ' 条）</h2><p class="muted">计算题先写公式再代入数据，步骤分比结果更重要。可点开真题计算题对照完整步骤。</p>';
      COURSE.formulas.forEach(function (f) {
        h += '<div class="formula"><b>' + esc(f.t) + '</b><div><div class="formula-f">' + esc(f.f) + '</div><small class="muted">' + esc(f.note) + '</small></div></div>';
      });
      h += '<div class="btn-row"><button type="button" class="btn small" data-to="#/practice">去做计算题练习</button><button type="button" class="btn small ghost" data-to="#/papers">看真题计算题</button></div></section>';
    }
    return h;
  }

  /* ---------- 冲刺资料包 ---------- */
  var SPRINT_TABS = [['recite', '速记简答'], ['bank', '补漏百题'], ['choice', '冲刺选择'], ['maps', '框架与清单']];

  function sprintSubNav(active) {
    var h = '<nav class="sprint-nav" aria-label="冲刺资料子栏目">';
    SPRINT_TABS.forEach(function (t) {
      var n = t[0] === 'recite' ? (SPRINT.recite || []).length : t[0] === 'bank' ? (SPRINT.bank || []).length : t[0] === 'choice' ? (SPRINT.sprintQuiz || []).length : (SPRINT.maps || []).length + ' 图 / ' + (SPRINT.outlines || []).length + ' 章';
      h += '<button type="button" class="sprint-tab" data-to="#/sprint/' + t[0] + '"' + (active === t[0] ? ' aria-current="page"' : '') + '>' + t[1] + ' <span class="muted">' + n + '</span></button>';
    });
    return h + '</nav>';
  }

  function sprintHeader(sub) {
    var meta = SPRINT.meta || {};
    var h = '<section class="card sprint-head">';
    h += '<div class="eyebrow">冲刺资料包 · 2026-12-24 清洗上线</div>';
    h += '<h1>' + esc(meta.title || '14070 冲刺资料包') + '</h1>';
    h += '<p>' + esc(meta.intro || '') + '</p>';
    h += '<div class="grid four">';
    h += '<div class="stat"><b>' + (SPRINT.recite || []).length + ' 条</b><span>速记宝典简答（第 1–9 章）</span></div>';
    h += '<div class="stat"><b>' + (SPRINT.bank || []).length + ' 题</b><span>补漏百题斩 · 答案齐全</span></div>';
    h += '<div class="stat"><b>' + (SPRINT.sprintQuiz || []).length + ' 题</b><span>冲刺演示选择题 · 含多选</span></div>';
    h += '<div class="stat"><b>' + (SPRINT.maps || []).length + ' 图 / ' + (SPRINT.outlines || []).length + ' 章</b><span>知识地图 + 章节框架图 + 考点清单</span></div>';
    h += '</div>';
    h += sprintSubNav(sub);
    h += '<div class="note"><b>答案说明：</b>《补漏百题斩》120 题答案齐全；《冲刺演示文稿1》共 92 题，其中 74 题与百题斩同题并沿用其答案，页面只展示这 74 题；其余 18 题原 PPT 与四份资料均缺答案，已隐藏不放入复习页面；《主观题冲刺串讲上下》的 12 页“主观题汇总”原文件为空白页，只展示可核实的考点清单。</div>';
    h += '<details class="sprint-detail"><summary>对齐与核验依据（点击展开）</summary>';
    h += '<p><b>教材对齐：</b>' + esc(meta.align || '') + '</p>';
    h += '<p><b>核验记录：</b>' + esc(meta.verifyNote || '') + '</p>';
    if (meta.sourceFiles && meta.sourceFiles.length) {
      h += '<p><b>原资料文件：</b></p><ul class="clean">';
      meta.sourceFiles.forEach(function (f) { h += '<li><b>' + esc(f.name) + '</b> — ' + esc(f.used) + '</li>'; });
      h += '</ul>';
    }
    h += '<p><b>主观题空白核验：</b>' + esc(meta.blankNote || '') + '</p></details>';
    h += '</section>';
    return h;
  }

  function renderSprintRecite() {
    var items = SPRINT.recite || [];
    var counts = { ok: 0, mid: 0, no: 0 };
    items.forEach(function (it) { var st = saved.recite[it.id]; if (counts[st] !== undefined) counts[st]++; });
    var rated = counts.ok + counts.mid + counts.no;
    var h = '<section class="card"><h2>速记宝典 · ' + items.length + ' 条简答</h2>';
    h += '<p class="muted">原资料按考点列出简答题干和分点答案，已去除广告水印、合并 PDF 换行并修正个别笔误（如考点 17“多周期需求”）。先看题干在纸上列要点，再点“显示答案”对照自评。</p>';
    h += '<div class="grid four">';
    h += '<div class="stat"><b>' + items.length + ' 条</b><span>全部速记简答</span></div>';
    h += '<div class="stat"><b>' + rated + ' 条</b><span>已自评</span></div>';
    h += '<div class="stat"><b>' + counts.ok + ' 条</b><span>会了</span></div>';
    h += '<div class="stat"><b>' + (counts.mid + counts.no) + ' 条</b><span>模糊 + 不会（待二刷）</span></div>';
    h += '</div>';
    h += '<div class="note">速记宝典只覆盖第 1–9 章；第 10–12 章原资料没有简答背诵点，可到“框架与清单”看这三章考点，或做“补漏百题”里的简答题。</div>';
    h += '<div class="btn-row"><button type="button" class="btn small" data-act="sprint-toggle-all">' + (state.sprintAllOpen ? '收起当前全部答案' : '展开当前全部答案') + '</button>';
    h += '<button type="button" class="btn small ghost" data-act="sprint-random">随机抽一条背</button></div></section>';

    items.forEach(function (it, i) {
      var st = saved.recite[it.id] || '';
      var open = state.sprintAllOpen || !!state.sprintOpen[it.id];
      h += '<article class="recite-card" id="spc-' + esc(it.id) + '">';
      h += '<div class="q-head"><span class="q-no">' + (i + 1) + '</span><span class="badge accent">冲刺简答</span>';
      if (st) h += '<span class="badge recite-tag-' + st + '">' + RECITE_STATUS_LABEL[st] + '</span>';
      h += '<span class="q-meta">' + esc(chapterTitle(it.chapter) + ' · 速记宝典考点' + it.no) + '</span></div>';
      h += '<div class="q-text recite-q">' + esc(it.q) + '</div>';
      if (open) {
        h += '<div class="answer-box ref"><b class="label">参考答案（来自《速记宝典》原资料）</b><div class="answer-body">' + esc(it.a) + '</div></div>';
      }
      h += '<div class="btn-row recite-actions">';
      h += '<button type="button" class="btn small" data-act="sprint-toggle" data-id="' + esc(it.id) + '">' + (open ? '收起答案' : '显示答案') + '</button>';
      h += '<button type="button" class="btn small rate-ok" data-act="sprint-rate" data-id="' + esc(it.id) + '" data-rate="ok" aria-pressed="' + (st === 'ok' ? 'true' : 'false') + '">会了 ✓</button>';
      h += '<button type="button" class="btn small rate-mid" data-act="sprint-rate" data-id="' + esc(it.id) + '" data-rate="mid" aria-pressed="' + (st === 'mid' ? 'true' : 'false') + '">有点模糊</button>';
      h += '<button type="button" class="btn small rate-no" data-act="sprint-rate" data-id="' + esc(it.id) + '" data-rate="no" aria-pressed="' + (st === 'no' ? 'true' : 'false') + '">不会 ✗</button>';
      h += '</div></article>';
    });
    return h;
  }

  function sprintFiltered(arr, typeKey, chapterKey) {
    var ty = saved.ui[typeKey] || 'all';
    var ch = saved.ui[chapterKey] || 'all';
    return arr.filter(function (q) {
      if (ty !== 'all' && q.type !== ty) return false;
      if (ch !== 'all' && q.chapter !== ch) return false;
      return true;
    });
  }

  function sprintTypeChips(arr, current, act, groups) {
    var h = '<div class="chips">';
    groups.forEach(function (g) {
      var n = g[0] === 'all' ? arr.length : arr.filter(function (q) { return q.type === g[0]; }).length;
      h += '<button type="button" class="chip' + (current === g[0] ? ' on' : '') + '" data-act="' + act + '" data-type="' + g[0] + '" aria-pressed="' + (current === g[0] ? 'true' : 'false') + '">' + g[1] + ' · ' + n + '</button>';
    });
    return h + '</div>';
  }

  function sprintChapterChips(arr, current, act) {
    var h = '<div class="chips">';
    h += '<button type="button" class="chip' + (current === 'all' ? ' on' : '') + '" data-act="' + act + '" data-ch="all" aria-pressed="' + (current === 'all' ? 'true' : 'false') + '">全部章节</button>';
    COURSE.chapters.forEach(function (ch) {
      var n = arr.filter(function (q) { return q.chapter === ch.id; }).length;
      h += '<button type="button" class="chip' + (current === ch.id ? ' on' : '') + '" data-act="' + act + '" data-ch="' + ch.id + '" aria-pressed="' + (current === ch.id ? 'true' : 'false') + '">第 ' + ch.no + ' 章 · ' + n + '</button>';
    });
    return h + '</div>';
  }

  function sprintStats(list) {
    var answered = 0, right = 0;
    list.forEach(function (q) { var a = saved.attempts[q.id]; if (a) { answered++; if (a.ok) right++; } });
    return { answered: answered, right: right, rate: answered ? Math.round(right / answered * 100) : 0 };
  }

  function renderSprintBank() {
    var all = SPRINT.bank || [];
    var ty = saved.ui.sprintBankType || 'all';
    var ch = saved.ui.sprintBankChapter || 'all';
    var list = sprintFiltered(all, 'sprintBankType', 'sprintBankChapter');
    var st = sprintStats(list);
    var h = '<section class="card"><h2>补漏百题斩 · ' + all.length + ' 题</h2>';
    h += '<p class="muted">覆盖 12 章：61 道单选、13 道多选、46 道简答 / 论述；所有答案均来自《补漏百题斩》原资料，无缺题、无缺答案。简答题先自己列要点，再点“查看参考答案”。</p>';
    h += '<div class="note">原 PDF 每页有 Q 群广告水印，已清洗掉；题干和答案中的换行、编号已整理，个别 OCR 明显错误（如第 109、117 题）已修正。</div>';
    h += '<h3>按题型</h3>' + sprintTypeChips(all, ty, 'sprint-bank-type', [['all', '全部'], ['single', '单选'], ['multi', '多选'], ['short', '简答/论述']]);
    h += '<h3>按章节</h3>' + sprintChapterChips(all, ch, 'sprint-bank-chapter');
    h += '<div class="scorebar"><span>当前筛选 <b>' + list.length + '</b> 题</span><span>已作答 <b>' + st.answered + '</b></span><span>答对 <b>' + st.right + '</b></span><span>正确率 <b>' + st.rate + '%</b></span></div>';
    h += '</section>';
    if (!list.length) return h + '<section class="card"><p>这个筛选条件下没有题目，换一个筛选条件试试。</p></section>';
    var counters = { single: 0, multi: 0, short: 0 };
    var names = { single: '单选', multi: '多选', short: '简答/论述' };
    list.forEach(function (q) {
      counters[q.type]++;
      h += renderQuestion(q, { label: names[q.type] + ' ' + counters[q.type] + ' · ' + chapterTitle(q.chapter) });
    });
    h += '<div class="btn-row"><button type="button" class="btn ghost" data-to="#/mistakes">查看错题本</button><button type="button" class="btn ghost" data-to="#/sprint/choice">去做冲刺选择题</button></div>';
    return h;
  }

  function renderSprintChoice() {
    var all = SPRINT.sprintQuiz || [];
    var ty = saved.ui.sprintChoiceType || 'all';
    var ch = saved.ui.sprintChoiceChapter || 'all';
    var list = sprintFiltered(all, 'sprintChoiceType', 'sprintChoiceChapter');
    var st = sprintStats(list);
    var h = '<section class="card"><h2>冲刺演示文稿 · ' + all.length + ' 道选择题</h2>';
    h += '<p class="muted">来自《冲刺演示文稿1》12 组经典练习中有原资料答案的 74 题：61 道单选 + 13 道多选，按 PPT 原顺序整理。多选题选好后点“提交答案”，答错自动进入错题本。</p>';
    h += '<div class="note warn"><b>答案来源与隐藏说明：</b>页面展示的 74 题均与《补漏百题斩》为同一道原题，答案沿用百题斩原资料；原 PPT 另有 18 题（17 多选、1 单选）在 PPT 和四份资料中均无答案，已按要求隐藏，不放入复习页面。</div>';
    h += '<h3>按题型</h3>' + sprintTypeChips(all, ty, 'sprint-choice-type', [['all', '全部'], ['single', '单选'], ['multi', '多选']]);
    h += '<h3>按章节</h3>' + sprintChapterChips(all, ch, 'sprint-choice-chapter');
    h += '<div class="scorebar"><span>当前筛选 <b>' + list.length + '</b> 题</span><span>已作答 <b>' + st.answered + '</b></span><span>答对 <b>' + st.right + '</b></span><span>正确率 <b>' + st.rate + '%</b></span></div>';
    h += '</section>';
    if (!list.length) return h + '<section class="card"><p>这个筛选条件下没有题目，换一个筛选条件试试。</p></section>';
    var counters = { single: 0, multi: 0 };
    var names = { single: '单选', multi: '多选' };
    list.forEach(function (q) {
      counters[q.type]++;
      h += renderQuestion(q, { label: names[q.type] + ' ' + counters[q.type] + ' · ' + chapterTitle(q.chapter) });
    });
    h += '<div class="btn-row"><button type="button" class="btn ghost" data-to="#/mistakes">查看错题本</button><button type="button" class="btn ghost" data-to="#/sprint/bank">去做补漏百题</button></div>';
    return h;
  }

  function renderSprintMaps() {
    var h = '<section class="card"><h2>全书知识地图与章节框架图</h2>';
    h += '<p class="muted">全书 1 张总图 + 12 章章节框架图，均来自《冲刺演示文稿1》原页面导出，点击图片可打开大图查看。</p>';
    h += '<div class="map-grid">';
    (SPRINT.maps || []).forEach(function (m) {
      var cap = m.chapter === 'all' ? m.title : chapterTitle(m.chapter) + ' · 章节框架图';
      h += '<figure class="map-card"><a href="' + esc(m.file) + '" target="_blank" rel="noopener noreferrer"><img src="' + esc(m.file) + '" alt="' + esc(cap) + '" loading="lazy"></a><figcaption>' + esc(cap) + '</figcaption></figure>';
    });
    h += '</div></section>';

    h += '<section class="card"><h2>12 章主观题考点清单</h2>';
    h += '<p class="muted">来自《主观题冲刺串讲上下》的“本章考点归纳”页，按章列出可展开查看。原 PPT 每章后的“主观题汇总”页均为空白，只有标题、没有题目和答案；这里只整理可核实的考点清单，不编造主观题。</p>';
    (SPRINT.outlines || []).forEach(function (o, idx) {
      h += '<details class="outline"' + (idx === 0 ? ' open' : '') + '><summary>' + esc(chapterTitle(o.chapter)) + ' · ' + o.points.length + ' 个考点</summary><ol class="steps">';
      o.points.forEach(function (p) { h += '<li>' + esc(p) + '</li>'; });
      h += '</ol></details>';
    });
    h += '<div class="note">速记宝典只覆盖第 1–9 章；第 10–12 章可结合这里的考点清单与“补漏百题”第 95–120 题复习。</div></section>';
    return h;
  }

  function renderSprint(sub) {
    var which = ['recite', 'bank', 'choice', 'maps'].indexOf(sub) === -1 ? 'recite' : sub;
    var h = sprintHeader(which);
    if (which === 'recite') h += renderSprintRecite();
    else if (which === 'bank') h += renderSprintBank();
    else if (which === 'choice') h += renderSprintChoice();
    else h += renderSprintMaps();
    return h;
  }

  /* ---------- 真题 ---------- */
  function paperTotal(paper) {
    return paper.sections.reduce(function (a, s) { return a + s.questions.length; }, 0);
  }

  function renderPapers() {
    var h = '<section class="card"><h1>真题演练</h1>';
    h += '<p>四川 27.3 次省考为主考学校组织的机（网）考，校方未公开历年省考卷。以下为公开的全国卷及外省同代码卷，供熟悉题型、练习考点使用；外省卷所用教材版本可能不同，个别术语请以王磊、王成飞《企业运营管理》（2019）为准。</p>';
    h += '<div class="note warn">所有试卷原卷均无官方答案，本站答案与解析为按教材知识自行整理，仅供复习参考。单选题点击选项后立即判分并显示解析；名词解释、简答、论述、计算题请先自己作答，再点“查看参考答案”对照要点自评。</div>';
    h += '</section>';
    h += '<div class="grid two">';
    PAPERS.forEach(function (p) {
      var ids = PAPER_Q[p.id];
      var done = 0, right = 0;
      ids.forEach(function (id) {
        var a = saved.attempts[id];
        if (a) { done++; if (a.ok) right++; }
      });
      h += '<section class="card paper-card">';
      h += '<div class="q-head"><span class="badge accent">' + esc(p.short) + '</span><span class="badge">' + paperTotal(p) + ' 题</span></div>';
      h += '<h2>' + esc(p.name) + '</h2>';
      h += '<p class="muted">' + esc(p.note) + '</p>';
      if (done > 0) {
        var pct = Math.round(done / ids.length * 100);
        h += '<div><small class="muted">已作答 ' + done + ' / ' + ids.length + ' 题，客观题正确 ' + right + ' 题</small><progress max="' + ids.length + '" value="' + done + '"></progress></div>';
      }
      h += '<div class="btn-row"><button type="button" class="btn primary" data-to="#/papers/' + p.id + '">进入试卷</button>';
      h += '<a class="btn small ghost" href="' + esc(p.sourceUrl) + '" target="_blank" rel="noopener noreferrer">原始来源 ↗</a></div>';
      h += '</section>';
    });
    h += '</div>';
    return h;
  }

  function renderPaper(sub) {
    var paper = null;
    PAPERS.forEach(function (p) { if (p.id === sub) paper = p; });
    if (!paper) return renderPapers();

    var ids = PAPER_Q[paper.id];
    var total = ids.length;
    var answered = 0, right = 0, objTotal = 0;
    ids.forEach(function (id) {
      var q = QINDEX[id];
      if (q.type !== 'subjective') objTotal++;
      var a = saved.attempts[id];
      if (a) { answered++; if (a.ok) right++; }
    });

    var h = '<div class="btn-row mb"><button type="button" class="btn small" data-to="#/papers">← 返回试卷列表</button></div>';
    h += '<section class="card">';
    h += '<div class="q-head"><h1>' + esc(paper.name) + '</h1><span class="badge accent">' + esc(paper.short) + '</span></div>';
    h += '<p class="muted">' + esc(paper.note) + '</p>';
    h += '<div class="btn-row"><a class="btn small ghost" href="' + esc(paper.sourceUrl) + '" target="_blank" rel="noopener noreferrer">原始来源：' + esc(paper.source) + ' ↗</a>';
    h += '<button type="button" class="btn small" data-act="toggle-reveal-all">' + (state.revealAll ? '收起全部参考答案' : '显示全部参考答案（主观题）') + '</button></div>';
    h += '<div class="scorebar"><span>客观题已答 <b>' + answered + '</b> / ' + objTotal + '</span><span>答对 <b>' + right + '</b> 题</span><span>正确率 <b>' + (answered ? Math.round(right / answered * 100) : 0) + '%</b></span></div>';
    h += '<div class="note">单选题点击选项立即判分。作答记录自动保存在本机浏览器；做错的题会自动进入“错题本”，重做答对后自动移出。</div>';
    h += '</section>';

    paper.sections.forEach(function (sec) {
      h += '<section class="card"><h2>' + esc(sec.title) + '</h2>';
      if (sec.desc) h += '<p class="muted">' + esc(sec.desc) + '</p>';
      sec.questions.forEach(function (q) {
        var qq = QINDEX[q.id];
        var label = (sec.id === 'single' ? '单选 ' : '') + q.no + '.';
        h += renderQuestion(qq, { label: label });
      });
      h += '</section>';
    });

    h += '<div class="btn-row mb"><button type="button" class="btn" data-to="#/papers">← 返回试卷列表</button><button type="button" class="btn ghost" data-to="#/practice">去做章节练习</button></div>';
    return h;
  }

  /* ---------- 章节练习 ---------- */
  function practiceList() {
    var ch = saved.ui.pracChapter || 'all';
    var ty = saved.ui.pracType || 'all';
    var list = [];
    function add(arr, type) {
      arr.forEach(function (q) {
        if (ch !== 'all' && q.chapter !== ch) return;
        if (ty !== 'all' && ty !== type) return;
        list.push(q);
      });
    }
    if (ty === 'all' || ty === 'single') add(PRACTICE_Q.singles, 'single');
    if (ty === 'all' || ty === 'judge') add(PRACTICE_Q.judges, 'judge');
    if (ty === 'all' || ty === 'calc') add(PRACTICE_Q.calcs, 'calc');
    return list;
  }

  function renderPractice() {
    var h = '<section class="card"><h1>章节练习</h1>';
    h += '<p>按教材 ' + COURSE.chapters.length + ' 章编写的配套练习：' + PRACTICE_Q.singles.length + ' 道单选、' + PRACTICE_Q.judges.length + ' 道判断、' + PRACTICE_Q.calcs.length + ' 道计算。单选题点击选项立即判分并显示解析；判断题选项为“正确 / 错误”；计算题请先动笔再对照参考答案。</p>';
    h += '<p class="muted">章节练习为本站依据教材目录与知识要点自行编写，用于巩固基础，不是考试原题。</p>';
    h += '<h3>选择题型</h3><div class="chips">';
    [['single', '单选 ' + PRACTICE_Q.singles.length], ['judge', '判断 ' + PRACTICE_Q.judges.length], ['calc', '计算 ' + PRACTICE_Q.calcs.length], ['all', '全部']].forEach(function (t) {
      h += '<button type="button" class="chip" data-act="prac-type" data-type="' + t[0] + '" aria-pressed="' + (saved.ui.pracType === t[0] ? 'true' : 'false') + '">' + t[1] + '</button>';
    });
    h += '</div><h3>选择章节</h3><div class="chips">';
    h += '<button type="button" class="chip" data-act="prac-chapter" data-ch="all" aria-pressed="' + (saved.ui.pracChapter === 'all' ? 'true' : 'false') + '">全部章节</button>';
    COURSE.chapters.forEach(function (c) {
      h += '<button type="button" class="chip" data-act="prac-chapter" data-ch="' + c.id + '" aria-pressed="' + (saved.ui.pracChapter === c.id ? 'true' : 'false') + '">第 ' + c.no + ' 章 ' + esc(c.title) + '</button>';
    });
    h += '</div></section>';

    var list = practiceList();
    var answered = 0, right = 0, objCount = 0;
    list.forEach(function (q) {
      var isObj = q.type !== 'calc';
      if (isObj) objCount++;
      var a = saved.attempts[q.id];
      if (a) { answered++; if (a.ok) right++; }
    });

    h += '<div class="scorebar"><span>当前筛选：<b>' + list.length + '</b> 题</span><span>已作答 <b>' + answered + '</b></span><span>答对 <b>' + right + '</b></span><span>正确率 <b>' + (answered ? Math.round(right / answered * 100) : 0) + '%</b></span></div>';

    if (!list.length) {
      h += '<section class="card"><p>这个筛选条件下暂时没有题目。</p></section>';
      return h;
    }

    var counters = { single: 0, judge: 0, calc: 0 };
    var names = { single: '单选', judge: '判断', calc: '计算' };
    list.forEach(function (q) {
      counters[q.type]++;
      var label = names[q.type] + ' ' + counters[q.type] + ' · ' + chapterTitle(q.chapter);
      h += renderQuestion(q, { label: label });
    });
    h += '<div class="btn-row"><button type="button" class="btn ghost" data-to="#/exam">做一套模拟考试</button><button type="button" class="btn ghost" data-to="#/mistakes">查看错题本</button></div>';
    return h;
  }

  /* ---------- 模拟考试 ---------- */
  function submitExam() {
    var ex = saved.exam;
    if (!ex) return;
    stopTimer();
    var right = 0, detail = [];
    ex.ids.forEach(function (id, i) {
      var q = QINDEX[id];
      var p = ex.answers[i] || null;
      var ok = !!p && p === q.answer;
      if (ok) right++;
      detail.push({ id: id, p: p, ok: ok });
    });
    var secs = Math.max(1, Math.floor((Date.now() - ex.startedAt) / 1000));
    var score = right * 2;
    saved.lastResult = { t: Date.now(), score: score, right: right, total: ex.ids.length, seconds: secs, detail: detail };
    saved.exams.unshift({ t: Date.now(), score: score, right: right, total: ex.ids.length, seconds: secs });
    if (saved.exams.length > 12) saved.exams.length = 12;
    delete saved.exam;
    persist();
  }

  function renderExam() {
    var ex = saved.exam;
    var h = '<section class="card"><h1>模拟考试</h1>';
    h += '<p>从章节练习题库中随机抽题组成：<b>单项选择题 30 题 × 2 分 + 判断题 20 题 × 2 分 = 100 分</b>，限时 60 分钟，交卷后自动判分并逐题回顾。</p>';
    h += '<div class="note warn">这是客观题模拟卷，用于检验知识要点掌握情况；真实笔试卷还包含名词解释、简答、论述和计算题，请配合「真题演练」练习主观题。</div>';

    if (!ex) {
      h += '<div class="btn-row"><button type="button" class="btn primary" data-act="exam-start">' + (saved.lastResult ? '再考一次（重新抽题）' : '开始模拟考试') + '</button></div></section>';
    } else {
      h += '</section>';
      var remain = ex.startedAt + ex.duration - Date.now();
      var answered = Object.keys(ex.answers).length;
      h += '<div class="exam-timer"><div><span class="muted">剩余时间</span> <span class="clock" id="exam-clock">' + fmtClock(remain) + '</span></div>';
      h += '<div class="muted">已答 <b>' + answered + '</b> / ' + ex.ids.length + '</div>';
      h += '<button type="button" class="btn primary" data-act="exam-submit">交卷</button></div>';
      h += '<section class="card tight"><div class="exam-qnav">';
      ex.ids.forEach(function (id, i) {
        h += '<button type="button" data-act="exam-goto" data-n="' + i + '" class="' + (ex.answers[i] ? 'done' : '') + '" aria-label="跳到第 ' + (i + 1) + ' 题">' + (i + 1) + '</button>';
      });
      h += '</div><p class="muted">点击题号可跳到对应题目。切换页面不会暂停计时；考试中途刷新页面可继续作答。</p></section>';
      ex.ids.forEach(function (id, i) {
        var q = QINDEX[id];
        var picked = ex.answers[i] || '';
        h += '<article class="q-card" id="exam-q-' + i + '">';
        h += '<div class="q-head"><span class="q-no">第 ' + (i + 1) + ' 题 · ' + (q.type === 'judge' ? '判断题' : '单选题') + ' · 2 分</span><span>' + (picked ? '<span class="badge ok">已答</span>' : '') + '</span></div>';
        h += '<div class="q-text">' + esc(q.q) + '</div><div class="opts">';
        optList(q).forEach(function (op) {
          var cls = 'opt' + (picked === op.k ? ' picked' : '');
          h += '<button type="button" class="' + cls + '" data-act="exam-pick" data-n="' + i + '" data-opt="' + op.k + '" aria-pressed="' + (picked === op.k ? 'true' : 'false') + '">' +
            '<span class="letter">' + op.k + '</span><span>' + esc(op.t) + '</span></button>';
        });
        h += '</div></article>';
      });
      h += '<div class="btn-row mb"><button type="button" class="btn primary" data-act="exam-submit">交卷并查看成绩</button><button type="button" class="btn danger" data-act="exam-quit">放弃本次考试</button></div>';
      return h;
    }

    /* 结果与历史 */
    if (saved.lastResult) {
      var r = saved.lastResult;
      h += '<section class="card"><h2>最近一次成绩</h2>';
      h += '<div class="scorebar"><b>' + r.score + ' 分</b><span>答对 ' + r.right + ' / ' + r.total + ' 题</span><span>用时 ' + fmtDur(r.seconds) + '</span><span class="muted">' + esc(fmtDate(r.t)) + '</span></div>';
      h += '<p class="muted">' + (r.score >= 85 ? '掌握得不错，可以重点看错题和主观题。' : r.score >= 60 ? '基础基本过关，建议把错题重做一遍，再练主观题。' : '基础还需要巩固：先回「章节学习」过要点，再做「章节练习」。') + ' 及格线按 60 分参考。</p>';
      h += '<details><summary>展开逐题回顾（正确答案与解析）</summary>';
      r.detail.forEach(function (d, i) {
        var q = QINDEX[d.id];
        if (!q) return;
        h += renderQuestion(q, { label: '第 ' + (i + 1) + ' 题 · ' + (d.p ? '你的答案 ' + d.p : '未作答'), override: { p: d.p, ok: d.ok }, noTools: true });
      });
      h += '</details></section>';
    }

    if (saved.exams.length) {
      h += '<section class="card"><h2>模拟考试记录（最近 ' + saved.exams.length + ' 次）</h2><table class="tbl"><thead><tr><th>时间</th><th>得分</th><th>答对</th><th>用时</th></tr></thead><tbody>';
      saved.exams.forEach(function (e) {
        h += '<tr><td>' + esc(fmtDate(e.t)) + '</td><td>' + e.score + ' 分</td><td>' + e.right + ' / ' + e.total + '</td><td>' + fmtDur(e.seconds) + '</td></tr>';
      });
      h += '</tbody></table></section>';
    }
    return h;
  }

  function stopTimer() {
    if (timerId) { clearInterval(timerId); timerId = null; }
  }

  function tick() {
    var ex = saved.exam;
    if (!ex) { stopTimer(); return; }
    var remain = ex.startedAt + ex.duration - Date.now();
    var clock = document.getElementById('exam-clock');
    if (clock) clock.textContent = fmtClock(remain);
    if (remain <= 0) {
      submitExam();
      render(true);
    }
  }

  /* ---------- 错题本 ---------- */
  function renderMistakes() {
    var ids = Object.keys(saved.wrong);
    var h = '<section class="card"><h1>错题本</h1>';
    h += '<p>做错或手动加入的题目会收在这里；重做答对后自动移出，也可以手动移出。错题与收藏保存在本机浏览器（localStorage），没有账号、无需登录。</p>';
    h += '<div class="btn-row"><button type="button" class="btn small" data-act="export">导出学习记录备份</button>';
    h += '<button type="button" class="btn small ghost" data-act="import">导入备份</button>';
    if (ids.length) h += '<button type="button" class="btn small danger" data-act="clearmistakes">清空错题本</button>';
    h += '<input type="file" id="import-file" accept="application/json,.json" class="hidden" aria-label="选择备份文件"></div>';
    h += '<p class="muted">共 ' + ids.length + ' 道错题。收藏题目：' + Object.keys(saved.fav).length + ' 道。</p></section>';

    if (!ids.length) {
      h += '<section class="card"><p>错题本还是空的。去做「真题演练」或「章节练习」，答错的题会自动进来。</p><div class="btn-row"><button type="button" class="btn primary" data-to="#/practice">去做章节练习</button><button type="button" class="btn" data-to="#/papers">去做真题</button></div></section>';
      return h;
    }

    ids.sort(function (a, b) { return (saved.wrong[b].t || 0) - (saved.wrong[a].t || 0); });
    ids.forEach(function (id) {
      var q = QINDEX[id];
      if (!q) return;
      var label = q.source === 'paper' ? (q.paperShort + ' · 第 ' + q.no + ' 题') : (q.sourceLabel + ' · ' + chapterTitle(q.chapter));
      h += renderQuestion(q, { label: label, forceAnswer: true, wrongbook: true });
    });
    return h;
  }

  /* ---------- 资料与来源 ---------- */
  function renderSources() {
    var chCount = COURSE.chapters.length;
    var secCount = COURSE.chapters.reduce(function (a, c) { return a + c.sections.length; }, 0);
    var h = '<section class="card"><h1>资料与来源</h1>';
    h += '<p>本站点由公开资料整理而成，所有依据都列在下面，方便核对。</p>';
    if (COURSE.meta.verification) {
      var vr = COURSE.meta.verification;
      h += '<div class="note ok"><b>匹配核验 ' + esc(vr.date) + ' · ' + (vr.status === 'pass' ? '通过' : '待确认') + '</b><p>' + esc(vr.summary) + '</p></div>';
      h += '<ul class="clean">';
      vr.checks.forEach(function (c) { h += '<li><b>' + esc(c.k) + '：</b>' + esc(c.v) + ' — ' + esc(c.r) + '</li>'; });
      h += '</ul>';
    }
    h += '<h2>资料局限与说明</h2><ul class="clean">';
    h += '<li><b>考试与教材依据：</b>四川省教育考试院 2025 年 10 月（252 次）与 2026 年 10 月（262 次）两次课程简表均列 14070 企业运营管理教材为王磊等《企业运营管理》（清华大学出版社 2019 年版）；2025 版 W530601 专业计划第 15 项列 14070（2 学分）。本页 ' + chCount + ' 章 ' + secCount + ' 节目录、页码已与清华大学出版社官方完整目录（ISBN 9787512138612）逐项核对一致。</li>';
    h += '<li><b>27.3 次校考边界：</b>四川省应用型省考由主考学校组织机（网）考；27.3 次独立校考大纲 / 教材清单目前未公开。本站依据同省同代码连续两次官方课程简表与 2025 版专业计划核对教材，属当前可公开核验的最高置信依据；考前请以成都文理学院继续教育学院 / 助学点最新通知复核。</li>';
    h += '<li><b>省考没有公开历年卷：</b>四川应用型省考由主考学校组织机（网）考，成都文理学院继续教育学院官网未见公开的 14070 省考真题或大纲；本站收录的 4 套卷（共 154 题，均为全卷）为全国卷或外省同代码卷，部分题目所用教材版本与四川指定教材不完全一致，仅供题型和考点练习。</li>';
    h += '<li><b>答案非官方：</b>所有真题原卷均无官方答案，本站答案与解析为按教材知识自行整理、交叉核对后的参考版本，个别题可能有争议，发现错误欢迎反馈修正。</li>';
    h += '<li><b>章节笔记与章节练习：</b>为本站依据教材目录、章节结构及公开考点编写的学习提纲和配套练习，不是教材原文，也不保证覆盖全部考纲细节；复习请以正式出版的指定教材为准。</li>';
    h += '<li><b>新增冲刺资料包（2026-12-24）：</b>清洗自四份本地课程资料（速记宝典、补漏百题斩、冲刺演示文稿1、主观题冲刺串讲上下），12 章章名与目录已按王磊、王成飞《企业运营管理》（2019）核对；资料为“海南 / 湖北 / 四川 / 陕西”共用第三方版，未印教材 ISBN / 版次页。百题斩 120 题答案齐全；冲刺演示文稿原 92 题中 74 题与百题斩同题沿用其答案并展示，其余 18 题原 PPT 与四份资料均缺答案，已隐藏不放入复习页面；主观题冲刺 PPT 的 12 页“主观题汇总”经检查确为空白，只展示可核实考点清单。详见「冲刺资料」标签页。</li>';
    h += '</ul></section>';

    h += '<section class="card"><h2>全部来源（' + COURSE.sources.length + ' 条）</h2>';
    COURSE.sources.forEach(function (s) {
      var tagCls = s.tag === '官方' ? 'ok' : (s.tag === '教材' ? 'accent' : (s.tag === '真题' ? 'warn' : ''));
      h += '<div class="point"><h3><span class="badge ' + tagCls + '">' + esc(s.tag) + '</span><span>' + esc(s.title) + '</span></h3>';
      h += '<p class="muted">' + esc(s.note) + '</p>';
      h += '<p><a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' + esc(s.url) + ' ↗</a></p></div>';
    });
    h += '</section>';

    h += '<section class="card"><h2>更新记录</h2><ul class="clean">';
    h += '<li><b>2026-12-24 · 第 10 版：</b>按要求隐藏《冲刺演示文稿1》中 18 道原资料缺答案的题目，冲刺选择只保留 74 道有百题斩原答案的题目（61 单选 / 13 多选）；首页、冲刺页与资料页计数同步更新，不再展示缺答案题目。</li>';
    h += '<li><b>2026-12-24 · 第 9 版：</b>新增「冲刺资料」独立标签页：速记宝典 22 条简答、补漏百题斩 120 题（61 单选 / 13 多选 / 46 简答论述，答案齐全）、冲刺演示文稿 74 道有原资料答案的选择题（支持多选作答与自动判分）、全书知识地图 + 12 章章节框架图与考点清单；首页增加冲刺资料入口。四份资料 12 章目录已与王磊 2019 版核对，原 PPT 缺失答案与空白主观题页的核验依据已写入冲刺页和来源页。</li>';
    h += '<li><b>2026-12-20 · 第 8 版：</b>修复顶部导航标签在手机端点按无响应的问题：标签栏独立于内容区，原先没有绑定点击事件；现已补上独立委托点击处理，并优化移动端横向滚动与触控反馈，增加自动化回归测试。</li>';
    h += '<li><b>2026-12-19 · 第 7 版：</b>重新核验科目与教材：对照清华大学出版社完整目录发现旧版漏掉第 12 章“制造业发展与智能制造”和第 11 章第四、五节；已补齐 12 章 38 节（知识要点扩至 90 个、章节背诵卡 68 张、章节练习 91 道），并在首页与来源页展示核验结果与依据。</li>';
    h += '<li><b>2026-12-16 · 第 6 版：</b>浙江 2025-10、贵州 2024-10 两套外省卷补齐为全卷（41 + 31 题），4 套真题共 154 题；新增「背诵页」：59 张按教材章节整理的名词解释、简答、论述、计算模板与易错判断卡片 + 4 套真题 44 道主观题自动汇入（共 103 张），支持遮答案自测、会 / 模糊 / 不会自评、按题型 / 章节 / 掌握程度筛选与随机抽背；首页新增 6 步推荐学习流程与背诵进度。</li>';
    h += '<li><b>2026-12-16 · 第 5 版：</b>取消密码门禁，公开访问；围绕四川指定教材王磊、王成飞《企业运营管理》（2019）重建教材知识要点、公式、6 阶段复习计划；收录 2026-04、2024-10 全国卷全卷及浙江 2025-10、贵州 2024-10 节选（共 108 题，含逐题解析）；新增 82 道章节练习（55 单选、22 判断、5 计算）与随机模拟考试；学习记录改为本机 localStorage，可导出备份。</li>';
    h += '<li><b>此前版本：</b>旧版曾使用与四川指定教材不对应的英文开放教材内容，核对后已全部下架，仅保留历史备份，不再展示。</li>';
    h += '</ul></section>';
    return h;
  }

  /* ---------- 路由与事件 ---------- */
  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    var parts = h.split('/').filter(Boolean);
    return { page: parts[0] || 'home', sub: parts[1] ? decodeURIComponent(parts[1]) : null };
  }

  function navigate(hash) {
    if (location.hash === hash) render(false);
    else location.hash = hash;
  }

  function render(keepScroll) {
    var route = parseHash();
    var page = route.page;
    var valid = ['home', 'chapters', 'recite', 'papers', 'practice', 'exam', 'sprint', 'mistakes', 'sources'];
    if (valid.indexOf(page) === -1) page = 'home';

    if (page !== 'exam') stopTimer();
    if (page === 'exam' && saved.exam && Date.now() >= saved.exam.startedAt + saved.exam.duration) {
      submitExam();
    }

    var key = page + '/' + (route.sub || '');
    if (key !== routeKey) {
      routeKey = key;
      state.revealAll = false;
    }

    var html;
    try {
      if (page === 'home') html = renderHome();
      else if (page === 'chapters') html = renderChapters(route.sub || saved.ui.chapter || 'ch01');
      else if (page === 'recite') html = renderRecite();
      else if (page === 'papers') html = route.sub ? renderPaper(route.sub) : renderPapers();
      else if (page === 'practice') html = renderPractice();
      else if (page === 'exam') html = renderExam();
      else if (page === 'sprint') html = renderSprint(route.sub || 'recite');
      else if (page === 'mistakes') html = renderMistakes();
      else html = renderSources();
    } catch (err) {
      html = '<section class="card"><h1>页面出错</h1><p class="muted">' + esc(err && err.message ? err.message : String(err)) + '</p></section>';
    }

    APP.innerHTML = html;

    if (page === 'chapters') {
      var r = parseHash();
      var cur = r.sub || saved.ui.chapter || 'ch01';
      if (cur !== saved.ui.chapter) { saved.ui.chapter = cur; }
    }

    /* 顶部标签 */
    var tabHtml = '';
    var activeTab = (page === 'chapters' || page === 'papers') ? page : page;
    TABS.forEach(function (t) {
      var active = t[0] === activeTab;
      tabHtml += '<button type="button" class="tab-btn" data-to="#/' + t[0] + '"' + (active ? ' aria-current="page"' : '') + '>' + t[1] + '</button>';
    });
    if (TABS_EL) TABS_EL.innerHTML = tabHtml;

    if (!keepScroll) window.scrollTo(0, 0);

    if (page === 'exam' && saved.exam) {
      tick();
      if (!timerId) timerId = setInterval(tick, 1000);
    }
  }

  function handlePick(qid, opt) {
    var q = QINDEX[qid];
    if (!q || saved.attempts[qid]) return;
    var ok = opt === q.answer;
    saved.attempts[qid] = { p: opt, ok: ok, t: Date.now() };
    if (ok) {
      if (saved.wrong[qid]) delete saved.wrong[qid];
    } else {
      saved.wrong[qid] = { t: Date.now() };
    }
    persist();
    render(true);
  }

  function handleMultiPick(qid, opt) {
    var q = QINDEX[qid];
    if (!q || q.type !== 'multi' || saved.attempts[qid]) return;
    var pick = state.multiPick[qid] || (state.multiPick[qid] = {});
    if (pick[opt]) delete pick[opt];
    else pick[opt] = true;
    render(true);
  }

  function handleMultiSubmit(qid) {
    var q = QINDEX[qid];
    if (!q || q.type !== 'multi' || saved.attempts[qid]) return;
    var pick = state.multiPick[qid] || {};
    var sel = Object.keys(pick).sort().join('');
    if (!sel) return;
    var ok = sel === q.answer;
    saved.attempts[qid] = { p: sel, ok: ok, t: Date.now() };
    if (ok) {
      if (saved.wrong[qid]) delete saved.wrong[qid];
    } else {
      saved.wrong[qid] = { t: Date.now() };
    }
    delete state.multiPick[qid];
    persist();
    render(true);
  }

  function startExam() {
    if (saved.exam) return;
    var singles = shuffle(PRACTICE_Q.singles.slice()).slice(0, 30).map(function (q) { return q.id; });
    var judges = shuffle(PRACTICE_Q.judges.slice()).slice(0, 20).map(function (q) { return q.id; });
    saved.exam = {
      startedAt: Date.now(), duration: 60 * 60 * 1000,
      ids: singles.concat(judges), answers: {}
    };
    persist();
    render(true);
  }

  function exportBackup() {
    var payload = { app: 'sk14070', version: 2, exportedAt: new Date().toISOString(), data: saved };
    try {
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'sk14070-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    } catch (e) {
      alert('导出失败：' + (e && e.message ? e.message : e));
    }
  }

  function importBackup(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var obj = JSON.parse(String(reader.result));
        var data = obj && obj.data ? obj.data : obj;
        if (!data || typeof data !== 'object' || !data.attempts) throw new Error('不是有效的学习记录备份文件');
        if (!confirm('导入将覆盖当前浏览器里的学习记录（错题、收藏、背诵自评、已学章节、模考成绩），确定继续吗？')) return;
        var iu = data.ui || {};
        saved = {
          attempts: data.attempts || {}, wrong: data.wrong || {}, fav: data.fav || {},
          read: data.read || {}, revealed: data.revealed || {}, recite: data.recite || {},
          ui: {
            chapter: iu.chapter || 'ch01', pracChapter: iu.pracChapter || 'all', pracType: iu.pracType || 'single',
            reciteType: iu.reciteType || 'all', reciteChapter: iu.reciteChapter || 'all', reciteStatus: iu.reciteStatus || 'all',
            sprintBankType: iu.sprintBankType || 'all', sprintBankChapter: iu.sprintBankChapter || 'all',
            sprintChoiceType: iu.sprintChoiceType || 'all', sprintChoiceChapter: iu.sprintChoiceChapter || 'all'
          },
          exams: Array.isArray(data.exams) ? data.exams : [],
          lastResult: data.lastResult || null, exam: null
        };
        state.reciteOpen = {};
        state.reciteAllOpen = false;
        persist();
        alert('已导入学习记录。');
        render(true);
      } catch (e) {
        alert('导入失败：' + (e && e.message ? e.message : e));
      }
    };
    reader.readAsText(file);
  }

  APP.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act],[data-to]') : null;
    if (!el) return;
    var to = el.getAttribute('data-to');
    if (to) { e.preventDefault(); navigate(to); return; }
    var act = el.getAttribute('data-act');
    var qid = el.getAttribute('data-qid');

    if (act === 'mpick') {
      handleMultiPick(qid, el.getAttribute('data-opt'));
    } else if (act === 'msubmit') {
      handleMultiSubmit(qid);
    } else if (act === 'pick') {
      handlePick(qid, el.getAttribute('data-opt'));
    } else if (act === 'reveal') {
      saved.revealed[qid] = Date.now();
      persist();
      render(true);
    } else if (act === 'fav') {
      if (saved.fav[qid]) delete saved.fav[qid];
      else saved.fav[qid] = Date.now();
      persist();
      render(true);
    } else if (act === 'redo') {
      if (saved.attempts[qid]) delete saved.attempts[qid];
      delete state.multiPick[qid];
      persist();
      render(true);
    } else if (act === 'wrongdel') {
      if (saved.wrong[qid]) delete saved.wrong[qid];
      persist();
      render(true);
    } else if (act === 'wrongadd') {
      saved.wrong[qid] = { t: Date.now(), manual: true };
      persist();
      render(true);
    } else if (act === 'go-chapter') {
      var ch = el.getAttribute('data-ch');
      saved.ui.chapter = ch;
      persist();
      navigate('#/chapters/' + ch);
    } else if (act === 'markread') {
      var cid = el.getAttribute('data-ch');
      if (saved.read[cid]) delete saved.read[cid];
      else saved.read[cid] = Date.now();
      persist();
      render(true);
    } else if (act === 'practice-chapter') {
      saved.ui.pracChapter = el.getAttribute('data-ch');
      saved.ui.pracType = 'all';
      persist();
      navigate('#/practice');
    } else if (act === 'prac-type') {
      saved.ui.pracType = el.getAttribute('data-type');
      persist();
      render(true);
    } else if (act === 'prac-chapter') {
      saved.ui.pracChapter = el.getAttribute('data-ch');
      persist();
      render(true);
    } else if (act === 'toggle-reveal-all') {
      state.revealAll = !state.revealAll;
      render(true);
    } else if (act === 'recite-toggle') {
      var rid = el.getAttribute('data-id');
      if (state.reciteAllOpen) {
        state.reciteAllOpen = false;
        reciteFiltered().forEach(function (c) { state.reciteOpen[c.id] = true; });
      }
      state.reciteOpen[rid] = !state.reciteOpen[rid];
      render(true);
    } else if (act === 'recite-rate') {
      var rid2 = el.getAttribute('data-id');
      var rate = el.getAttribute('data-rate');
      if (saved.recite[rid2] === rate) delete saved.recite[rid2];
      else saved.recite[rid2] = rate;
      persist();
      render(true);
    } else if (act === 'recite-type') {
      saved.ui.reciteType = el.getAttribute('data-type') || 'all';
      state.reciteOpen = {};
      state.reciteAllOpen = false;
      persist();
      render(true);
    } else if (act === 'recite-chapter') {
      saved.ui.reciteChapter = el.getAttribute('data-ch') || 'all';
      state.reciteOpen = {};
      state.reciteAllOpen = false;
      persist();
      render(true);
    } else if (act === 'recite-status') {
      saved.ui.reciteStatus = el.getAttribute('data-status') || 'all';
      state.reciteOpen = {};
      state.reciteAllOpen = false;
      persist();
      render(true);
    } else if (act === 'recite-toggle-all') {
      state.reciteAllOpen = !state.reciteAllOpen;
      state.reciteOpen = {};
      render(true);
    } else if (act === 'recite-random') {
      var rlist = reciteFiltered();
      if (rlist.length) {
        var pick = rlist[Math.floor(Math.random() * rlist.length)];
        state.reciteAllOpen = false;
        state.reciteOpen = {};
        state.reciteOpen[pick.id] = true;
        render(true);
        var cardEl = document.getElementById('rc-' + pick.id);
        if (cardEl && cardEl.scrollIntoView) cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } else if (act === 'sprint-toggle') {
      var sid = el.getAttribute('data-id');
      if (state.sprintAllOpen) {
        state.sprintAllOpen = false;
        (SPRINT.recite || []).forEach(function (it) { state.sprintOpen[it.id] = true; });
      }
      state.sprintOpen[sid] = !state.sprintOpen[sid];
      render(true);
    } else if (act === 'sprint-rate') {
      var sid2 = el.getAttribute('data-id');
      var srate = el.getAttribute('data-rate');
      if (saved.recite[sid2] === srate) delete saved.recite[sid2];
      else saved.recite[sid2] = srate;
      persist();
      render(true);
    } else if (act === 'sprint-toggle-all') {
      state.sprintAllOpen = !state.sprintAllOpen;
      state.sprintOpen = {};
      render(true);
    } else if (act === 'sprint-random') {
      var slist = SPRINT.recite || [];
      if (slist.length) {
        var spick = slist[Math.floor(Math.random() * slist.length)];
        state.sprintAllOpen = false;
        state.sprintOpen = {};
        state.sprintOpen[spick.id] = true;
        render(true);
        var scard = document.getElementById('spc-' + spick.id);
        if (scard && scard.scrollIntoView) scard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } else if (act === 'sprint-bank-type') {
      saved.ui.sprintBankType = el.getAttribute('data-type') || 'all';
      persist();
      render(true);
    } else if (act === 'sprint-bank-chapter') {
      saved.ui.sprintBankChapter = el.getAttribute('data-ch') || 'all';
      persist();
      render(true);
    } else if (act === 'sprint-choice-type') {
      saved.ui.sprintChoiceType = el.getAttribute('data-type') || 'all';
      persist();
      render(true);
    } else if (act === 'sprint-choice-chapter') {
      saved.ui.sprintChoiceChapter = el.getAttribute('data-ch') || 'all';
      persist();
      render(true);
    } else if (act === 'export') {
      exportBackup();
    } else if (act === 'import') {
      var fi = document.getElementById('import-file');
      if (fi) fi.click();
    } else if (act === 'clearmistakes') {
      if (confirm('确定清空错题本吗？收藏和已做题目记录不受影响。')) {
        saved.wrong = {};
        persist();
        render(true);
      }
    } else if (act === 'exam-start') {
      startExam();
    } else if (act === 'exam-pick') {
      if (!saved.exam) return;
      var n = el.getAttribute('data-n');
      var opt = el.getAttribute('data-opt');
      if (saved.exam.answers[n] === opt) delete saved.exam.answers[n];
      else saved.exam.answers[n] = opt;
      persist();
      render(true);
    } else if (act === 'exam-goto') {
      var idx = el.getAttribute('data-n');
      var target = document.getElementById('exam-q-' + idx);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (act === 'exam-submit') {
      if (!saved.exam) return;
      var left = saved.exam.ids.length - Object.keys(saved.exam.answers).length;
      var msg = left > 0 ? '还有 ' + left + ' 题未作答，确定交卷吗？' : '确定交卷吗？';
      if (confirm(msg)) {
        submitExam();
        render(true);
      }
    } else if (act === 'exam-quit') {
      if (confirm('确定放弃本次考试吗？本次作答不会计分。')) {
        stopTimer();
        delete saved.exam;
        persist();
        render(true);
      }
    }
  });

  if (TABS_EL) {
    TABS_EL.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-to]') : null;
      if (!el) return;
      var to = el.getAttribute('data-to');
      if (to) { e.preventDefault(); navigate(to); }
    });
  }

  APP.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'import-file') {
      importBackup(e.target.files && e.target.files[0]);
      e.target.value = '';
    }
  });

  window.addEventListener('hashchange', function () { render(false); });

  // 阅读偏好按设备保存，调整时不重新渲染题目或改动学习记录。
  var reading = document.getElementById('reading');
  if (reading) {
    var readingKey = 'sk14070.reading';
    var preferences = {};
    try { preferences = JSON.parse(localStorage.getItem(readingKey)) || {}; } catch (e) { /* 使用默认值 */ }
    var options = reading.querySelectorAll('input[type="radio"]');
    options.forEach(function (option) {
      if (preferences[option.name] === option.value) option.checked = true;
    });
    function applyReading() {
      var settings = {};
      options.forEach(function (option) {
        if (option.checked) settings[option.name] = option.value;
      });
      document.documentElement.dataset.readSize = settings.size;
      document.documentElement.dataset.leading = settings.leading;
      return settings;
    }
    applyReading();
    reading.addEventListener('change', function () {
      var settings = applyReading();
      try { localStorage.setItem(readingKey, JSON.stringify(settings)); } catch (e) { /* 仅本页生效 */ }
    });
    document.addEventListener('click', function (event) {
      if (reading.open && !reading.contains(event.target)) reading.open = false;
    });
    reading.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && reading.open) {
        reading.open = false;
        reading.querySelector('summary').focus();
      }
    });
  }

  var themeBtn = document.getElementById('theme');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      if (window.ToolSiteTheme && typeof window.ToolSiteTheme.toggle === 'function') {
        window.ToolSiteTheme.toggle();
      }
    });
  }

  render(false);
})();
