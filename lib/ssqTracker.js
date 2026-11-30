const CWL = 'https://www.cwl.gov.cn';
const GUANGXI = 'https://www.gxcaipiao.com.cn';
const REPO = 'gudaoxuri/lottery_history';
const FORECAST_FILE = 'data/predict/ssq.txt';
const DAY = 86_400_000;
const HEADERS = { 'User-Agent': 'code-all-ssq-tracker/1.0' };

function drawTime(date, time) {
  return Date.parse(`${date}T${time}:00+08:00`);
}

function validBalls(red, blue) {
  return Array.isArray(red) && red.length === 6 && new Set(red).size === 6 &&
    red.every(ball => Number.isInteger(ball) && ball >= 1 && ball <= 33) &&
    Number.isInteger(blue) && blue >= 1 && blue <= 16;
}

function makeDraw(issue, date, red, blue, url, fortune = null) {
  if (!/^\d{7}$/.test(issue) || typeof date !== 'string' || issue.slice(0, 4) !== date.slice(0, 4) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(drawTime(date, '21:15')) ||
      !validBalls(red, blue)) return null;
  return { issue, date, red: [...red].sort((a, b) => a - b), blue, url, fortune };
}

function cwlDraws(data) {
  if (data?.state !== 0 || !Array.isArray(data.result)) throw new Error('Invalid CWL draw response');
  return data.result.map(row => {
    const prize = row.prizegrades?.find(item => Number(item.type) === 7);
    const amounts = [row.fyjMoney, row.fyjCount, prize?.typemoney, prize?.typenum];
    const fortune = amounts.some(value => Number(value) > 0) ? true :
      amounts.some(value => value != null) ? false : null;
    const url = /^\/c\/\d{4}\/\d{2}\/\d{2}\/\d+\.shtml$/.test(row.detailsLink || '') ?
      CWL + row.detailsLink : CWL + '/ygkj/wqkjgg/ssq/';
    return makeDraw(String(row.code), String(row.date).slice(0, 10),
      String(row.red).split(',').map(Number), Number(row.blue), url, fortune);
  }).filter(Boolean);
}

function htmlRows(html) {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(([, row]) =>
    [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(([, cell]) =>
      cell.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ').trim()));
}

function guangxiDraws(html) {
  return htmlRows(html).map(([issue, date, numbers]) => {
    if (!issue || !date || !numbers) return null;
    const balls = numbers.split(' ').map(Number);
    return makeDraw(issue, date.slice(0, 10), balls.slice(0, -1), balls.at(-1),
      `${GUANGXI}/notice/detail/ssq/${issue}.html`);
  }).filter(Boolean);
}

function guangxiFortune(html) {
  const names = new Set(htmlRows(html).map(([label]) => label));
  if (!names.has('一等奖') || !names.has('二等奖') || !names.has('六等奖')) return null;
  return names.has('福运奖');
}

function nextDraw(draw) {
  let time = Date.parse(`${draw.date}T00:00:00Z`);
  do { time += DAY; } while (![0, 2, 4].includes(new Date(time).getUTCDay()));
  const date = new Date(time).toISOString().slice(0, 10);
  const year = date.slice(0, 4);
  const sequence = year === draw.issue.slice(0, 4) ? Number(draw.issue.slice(4)) + 1 : 1;
  return { issue: year + String(sequence).padStart(3, '0'), date };
}

function commitBefore(commits, previous, target, now) {
  const opening = drawTime(previous.date, '21:15');
  const cutoff = drawTime(target.date, '20:00');
  return commits.filter(({ time }) => time > opening && time < cutoff && time <= now)
    .sort((a, b) => b.time - a.time)[0];
}

function parseBatch(text) {
  const last = text.trim().split(/\r?\n\s*\r?\n/).at(-1);
  const [title, ...lines] = last.split(/\r?\n/);
  if (!/^预测时间[：:]/.test(title) || lines.length !== 6) throw new Error('Invalid forecast batch');
  return lines.map((line, i) => {
    const match = line.trim().match(/^第(\d)组[：:]\s*((?:\d{1,2}\s+){5}\d{1,2})\s*\|\s*(\d{1,2})$/);
    if (!match || Number(match[1]) !== i + 1) throw new Error('Invalid forecast line');
    const red = match[2].split(/\s+/).map(Number);
    const blue = Number(match[3]);
    if (!validBalls(red, blue)) throw new Error('Invalid forecast numbers');
    return { red: red.sort((a, b) => a - b), blue };
  });
}

function matchesDraw(a, b) {
  return a.issue === b.issue && a.date === b.date && a.red.join(',') === b.red.join(',') && a.blue === b.blue;
}

function validCommits(commits) {
  const valid = commits.filter(({ sha, time }) => /^[a-f0-9]{40}$/.test(sha) && Number.isFinite(time));
  if (!valid.length) throw new Error('No valid GitHub commits');
  return valid;
}

function trackedDraws(results, now) {
  const feeds = results.filter(result => result.status === 'fulfilled')
    .map(({ value }) => value.filter(item => drawTime(item.date, '21:15') <= now));
  const [primary = [], fallback = []] = feeds;
  const byIssue = new Map();
  for (const draw of [...primary, ...fallback]) {
    const existing = byIssue.get(draw.issue);
    if (existing && !matchesDraw(existing, draw)) throw new Error('Official draw feeds disagree');
    if (!existing) byIssue.set(draw.issue, draw);
  }
  const draws = [...byIssue.values()].sort((a, b) => b.issue.localeCompare(a.issue));
  if (draws.length < 2) throw new Error('Draw history unavailable');
  return draws;
}

function matchTicket(ticket, draw) {
  const hitRed = ticket.red.filter(ball => draw.red.includes(ball)).length;
  const hitBlue = ticket.blue === draw.blue;
  let prize = '未中奖';
  if (hitRed === 6) prize = hitBlue ? '一等奖' : '二等奖';
  else if (hitRed === 5 && hitBlue) prize = '三等奖';
  else if (hitRed === 5 || (hitRed === 4 && hitBlue)) prize = '四等奖';
  else if (hitRed === 4 || (hitRed === 3 && hitBlue)) prize = '五等奖';
  else if (hitBlue) prize = '六等奖';
  else if (hitRed === 3) {
    if (draw.fortune === true) prize = '福运奖';
    if (draw.fortune === null) prize = null;
  }
  return { ...ticket, hitRed, hitBlue, prize };
}

async function loadTracker({ fetcher = fetch, now = Date.now() } = {}) {
  async function read(url, format = 'json', headers = {}) {
    const response = await fetcher(url, { headers: { ...HEADERS, ...headers }, signal: AbortSignal.timeout(3800) });
    if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`);
    return response[format]();
  }

  async function githubCommits() {
    try {
      const rows = await read(`https://api.github.com/repos/${REPO}/commits?path=${FORECAST_FILE}&per_page=30`,
        'json', { Accept: 'application/vnd.github+json' });
      return validCommits(rows.map(row => ({ sha: row.sha, time: Date.parse(row.commit?.committer?.date) })));
    } catch {
      // The public API quota is shared by outbound IP. The file's GitHub web
      // history also publishes commit IDs and committer dates.
      const html = await read(`https://github.com/${REPO}/commits/main/${FORECAST_FILE}`, 'text');
      const embedded = html.matchAll(/<script[^>]*data-target="react-app\.embeddedData"[^>]*>([\s\S]*?)<\/script>/g);
      for (const [, script] of embedded) {
        const data = JSON.parse(script);
        const groups = data.payload?.commitsRefRoute?.commitGroups;
        if (Array.isArray(groups)) {
          return validCommits(groups.flatMap(group => group.commits)
            .map(row => ({ sha: row.oid, time: Date.parse(row.committedDate) })));
        }
      }
      throw new Error('GitHub file history unavailable');
    }
  }

  async function pinned(sha, path, format) {
    try {
      return await read(`https://raw.githubusercontent.com/${REPO}/${sha}/${path}`, format);
    } catch {
      return read(`https://cdn.jsdelivr.net/gh/${REPO}@${sha}/${path}`, format);
    }
  }

  const sources = await Promise.allSettled([
    read(CWL + '/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice?name=ssq&issueCount=5&pageNo=1&pageSize=5&systemType=PC',
      'json', { Referer: CWL + '/ygkj/wqkjgg/ssq/' }).then(cwlDraws),
    read(GUANGXI + '/notice/list/ssq/1.html', 'text').then(guangxiDraws),
    githubCommits(),
  ]);
  const [latest, previous] = trackedDraws(sources.slice(0, 2), now);
  const next = nextDraw(latest);
  const close = drawTime(next.date, '20:00');
  const opening = drawTime(next.date, '21:15');
  const phase = now < close ? 'open' : now < opening ? 'closed' : 'waiting';
  const github = sources[2];
  const commits = github.status === 'fulfilled' ? github.value : null;

  async function batch(target, previousDraw) {
    if (!commits) return { status: 'unavailable' };
    const commit = commitBefore(commits, previousDraw, target, now);
    if (!commit) return { status: 'pending' };
    try {
      const [log, history] = await Promise.all([
        pinned(commit.sha, FORECAST_FILE, 'text'),
        pinned(commit.sha, 'data/ssq.json'),
      ]);
      const sorted = history.map(row => {
        const code = String(row.issueNumber);
        return makeDraw(code.length === 5 ? '20' + code : code, row.drawDate,
          row.redBalls, Number(row.blueBall), '');
      }).filter(Boolean).sort((a, b) => b.issue.localeCompare(a.issue));
      if (!sorted[0] || !matchesDraw(sorted[0], previousDraw)) return { status: 'unverified' };
      return {
        status: 'ready',
        committedAt: new Date(commit.time).toISOString(),
        url: `https://github.com/${REPO}/blob/${commit.sha}/${FORECAST_FILE}`,
        tickets: parseBatch(log),
      };
    } catch {
      return { status: 'unavailable' };
    }
  }

  const [nextBatch, lastBatch] = await Promise.all([batch(next, latest), batch(latest, previous)]);
  if (latest.fortune === null && lastBatch.tickets?.some(ticket => matchTicket(ticket, latest).prize === null)) {
    try {
      latest.fortune = guangxiFortune(await read(`${GUANGXI}/notice/detail/ssq/${latest.issue}.html`, 'text'));
    } catch { /* The match can still be shown with an unconfirmed prize. */ }
  }
  if (lastBatch.tickets) lastBatch.tickets = lastBatch.tickets.map(ticket => matchTicket(ticket, latest));
  return {
    updatedAt: new Date(now).toISOString(),
    next: { ...next, phase, cutoff: new Date(close).toISOString(), batch: nextBatch },
    latest: { ...latest, batch: lastBatch },
  };
}

async function handle(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: '请求方法不受支持' }));
  }
  try {
    const data = await loadTracker();
    const partial = [data.next.batch, data.latest.batch].some(batch => batch.status !== 'ready');
    res.setHeader('Cache-Control', partial ? 'public, max-age=0, s-maxage=45' :
      'public, max-age=0, s-maxage=180, stale-while-revalidate=60');
    res.statusCode = 200;
    return res.end(JSON.stringify(data));
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: '官方开奖数据暂未同步，请稍后刷新' }));
  }
}

module.exports = { loadTracker, handle, nextDraw, commitBefore, parseBatch, matchTicket };
