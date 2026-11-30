const assert = require('node:assert/strict');
const test = require('node:test');
const { loadTracker, nextDraw, commitBefore, parseBatch, matchTicket } = require('../lib/ssqTracker');

const numbers = [2, 7, 9, 12, 18, 29];
const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40), d = 'd'.repeat(40);
const stamp = local => Date.parse(local + '+08:00');
const current = { issue: '2026137', date: '2026-11-29', red: numbers, blue: 12 };
const previous = { issue: '2026136', date: '2026-11-26', red: [9, 11, 22, 27, 30, 33], blue: 5 };
const next = { issue: '2026138', date: '2026-12-01', red: [2, 3, 8, 12, 28, 30], blue: 4 };
const log = '预测时间：2026/11/29 08:00:00\n' +
  [12, 16, 4, 5, 6, 8].map((blue, index) => `第${index + 1}组：2 7 9 12 18 29 | ${blue}`).join('\n');

function fetcher({ draws = [current, previous], cwl = true, github = true, webHistory = false, raw = true, stale = false } = {}) {
  const toJsonDraw = item => ({
    code: item.issue, date: item.date, red: item.red.join(','), blue: String(item.blue),
    fyjCount: '4', fyjMoney: '5', prizegrades: [{ type: 7, typenum: '', typemoney: '' }],
  });
  const commits = [
    [d, '2026-12-01T20:00:00'],
    [c, '2026-12-01T08:30:00'],
    [b, '2026-11-30T08:00:00'],
    [a, '2026-11-29T08:00:00'],
  ].map(([sha, time]) => ({ sha, commit: { committer: { date: new Date(stamp(time)).toISOString() } } }));
  return async url => {
    if (url.includes('www.cwl.gov.cn')) {
      return cwl ? Response.json({ state: 0, result: draws.map(toJsonDraw) }) : new Response(null, { status: 403 });
    }
    if (url.includes('/notice/list/')) {
      return new Response(draws.map(item =>
        `<tr><td>${item.issue}</td><td>${item.date}</td><td>${[...item.red, item.blue].join(' ')}</td></tr>`).join(''));
    }
    if (url.includes('api.github.com')) return github ? Response.json(commits) : new Response(null, { status: 429 });
    if (url.includes('github.com/')) {
      const data = { payload: { commitsRefRoute: { commitGroups: [{ commits: commits.map(row => ({
        oid: row.sha, committedDate: row.commit.committer.date,
      })) }] } } };
      return webHistory ? new Response(`<script type="application/json" data-target="react-app.embeddedData">${JSON.stringify(data)}</script>`) :
        new Response(null, { status: 503 });
    }
    if (!raw && url.includes('raw.githubusercontent.com')) return new Response(null, { status: 503 });
    const sha = url.match(/[\/@]([abcd]{40})\/data\//)?.[1];
    assert.ok(sha);
    if (url.endsWith('ssq.txt')) return new Response(log);
    const item = sha === a || stale ? previous : current;
    return Response.json([{ issueNumber: item.issue.slice(2), drawDate: item.date, redBalls: item.red, blueBall: item.blue }]);
  };
}

test('selects the last eligible commit without future or post-cutoff data', () => {
  const commits = [
    [a, '2026-11-29T19:30:00'],
    [b, '2026-11-30T08:00:00'],
    [c, '2026-12-01T08:30:00'],
    [d, '2026-12-01T20:00:00'],
  ].map(([sha, time]) => ({ sha, time: stamp(time) }));
  assert.equal(commitBefore(commits, current, next, stamp('2026-11-30T21:00:00')).sha, b);
  assert.equal(commitBefore(commits, current, next, stamp('2026-12-01T21:30:00')).sha, c);
  assert.deepEqual(nextDraw(current), { issue: next.issue, date: next.date });
  assert.deepEqual(nextDraw({ issue: '2026149', date: '2026-12-31' }), { issue: '2027001', date: '2027-01-03' });
});

test('reads the final complete batch and validates the balls', () => {
  assert.deepEqual(parseBatch(log + '\n\n' + log)[0], { red: numbers, blue: 12 });
  assert.throws(() => parseBatch(log.replace('29 | 12', '18 | 12')), /Invalid forecast numbers/);
  assert.throws(() => parseBatch(log.split('\n').slice(0, -1).join('\n')), /Invalid forecast batch/);
});

test('uses actual award conditions and leaves unknown 福运奖 unresolved', () => {
  const ticket = (count, blue) => ({ red: [...numbers.slice(0, count), ...[1, 3, 4, 5, 6, 8].slice(count)], blue });
  const draw = { ...current, fortune: false };
  for (const [count, blue, grade] of [
    [6, 12, '一等奖'], [6, 1, '二等奖'], [5, 12, '三等奖'], [5, 1, '四等奖'],
    [4, 12, '四等奖'], [4, 1, '五等奖'], [3, 12, '五等奖'], [2, 12, '六等奖'], [3, 1, '未中奖'],
  ]) {
    assert.deepEqual(matchTicket(ticket(count, blue), draw), { ...ticket(count, blue), hitRed: count, hitBlue: blue === 12, prize: grade });
  }
  assert.equal(matchTicket(ticket(3, 1), { ...draw, fortune: true }).prize, '福运奖');
  assert.equal(matchTicket(ticket(3, 1), { ...draw, fortune: null }).prize, null);
});

test('settles one draw and keeps the next draw tied to the new official issue', async () => {
  const before = await loadTracker({ fetcher: fetcher(), now: stamp('2026-12-01T20:05:00') });
  assert.equal(before.next.phase, 'closed');
  assert.match(before.next.batch.url, new RegExp(c));
  assert.match(before.latest.batch.url, new RegExp(a));
  assert.equal(before.latest.fortune, true);
  assert.equal(before.latest.batch.tickets[0].prize, '一等奖');

  const after = await loadTracker({ fetcher: fetcher({ draws: [next, current, previous] }), now: stamp('2026-12-01T21:45:00') });
  assert.equal(after.latest.issue, next.issue);
  assert.match(after.latest.batch.url, new RegExp(c));
  assert.equal(after.latest.batch.tickets.length, 6);
  assert.equal(after.next.batch.status, 'pending');
});

test('falls back to Guangxi draws and preserves them when predictions are unavailable', async () => {
  const data = await loadTracker({ fetcher: fetcher({ cwl: false, github: false }), now: stamp('2026-11-30T14:00:00') });
  assert.equal(data.latest.issue, current.issue);
  assert.match(data.latest.url, /gxcaipiao\.com\.cn/);
  assert.equal(data.latest.batch.status, 'unavailable');
  assert.equal(data.next.batch.status, 'unavailable');
});

test('withholds forecast numbers when the pinned history is stale', async () => {
  const data = await loadTracker({ fetcher: fetcher({ stale: true }), now: stamp('2026-11-30T14:00:00') });
  assert.deepEqual(data.next.batch, { status: 'unverified' });
  assert.equal(data.latest.batch.status, 'ready');
});

test('uses GitHub web history and pinned CDN files when the API and raw host are unavailable', async () => {
  const data = await loadTracker({
    fetcher: fetcher({ github: false, webHistory: true, raw: false }),
    now: stamp('2026-11-30T14:00:00'),
  });
  assert.match(data.next.batch.url, new RegExp(b));
  assert.match(data.latest.batch.url, new RegExp(a));
  assert.equal(data.next.batch.tickets.length, 6);
});
