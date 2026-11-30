const get = id => document.getElementById(id);
const stamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const phaseLabels = {
  open: '待开奖',
  closed: '已停售',
  waiting: '待官方开奖',
};
const pendingLabels = {
  pending: '暂未找到该期的合格参考批次。',
  unavailable: '公开日志暂时无法同步，稍后会自动重试。',
  unverified: '参考批次的开奖底稿尚未与官方上一期对齐。',
};
const refreshButton = get('refresh');
const themeButton = get('ssq-theme');
let loading = false;
let hasData = false;

function time(value) {
  return stamp.format(new Date(value));
}

function balls({ red, blue }, draw) {
  const group = document.createElement('span');
  group.className = 'ball-set';
  for (const [index, ball] of [...red, blue].entries()) {
    const item = document.createElement('span');
    const isBlue = index === 6;
    const hit = draw && (isBlue ? ball === draw.blue : draw.red.includes(ball));
    item.className = ['ball', isBlue && 'blue', draw && (hit ? 'hit' : 'miss')].filter(Boolean).join(' ');
    item.textContent = String(ball).padStart(2, '0');
    item.ariaLabel = (isBlue ? '蓝球 ' : '红球 ') + item.textContent + (draw ? (hit ? '，命中' : '，未命中') : '');
    group.append(item);
  }
  return group;
}

function showTickets(target, tickets = [], draw) {
  target.replaceChildren(...tickets.map((ticket, index) => {
    const row = document.createElement('li');
    const number = document.createElement('span');
    number.className = 'ticket-number';
    number.textContent = index + 1;
    row.append(number, balls(ticket, draw));
    if (draw) {
      const result = document.createElement('span');
      result.className = 'ticket-result';
      if (ticket.prize && ticket.prize !== '未中奖') result.classList.add('win');
      const hits = `中 ${ticket.hitRed} 红${ticket.hitBlue ? ' 1 蓝' : ' 0 蓝'}`;
      result.textContent = hits + ' · ' + (ticket.prize || '奖级待确认');
      row.append(result);
    }
    return row;
  }));
}

function render({ next, latest }) {
  get('draws').hidden = false;
  get('next-issue').textContent = `第 ${next.issue} 期`;
  get('next-phase').textContent = phaseLabels[next.phase];
  get('next-date').textContent = next.phase === 'waiting' ? '尚未同步到官方结果' : `预计 ${time(next.date + 'T21:15:00+08:00')} 开奖`;
  showTickets(get('next-tickets'), next.batch.tickets);
  get('next-message').hidden = next.batch.status === 'ready';
  get('next-message').textContent = pendingLabels[next.batch.status] || '';
  get('next-source').hidden = !next.batch.url;
  if (next.batch.url) get('next-source').href = next.batch.url;
  get('next-updated').textContent = next.batch.committedAt ? `提交于 ${time(next.batch.committedAt)}` : '';

  get('last-issue').textContent = `第 ${latest.issue} 期`;
  get('last-date').textContent = latest.date;
  get('last-source').href = latest.url;
  get('winning-balls').replaceChildren(balls(latest));
  get('ticket-details').hidden = !latest.batch.tickets;
  const result = get('last-result');
  result.classList.remove('win');
  if (latest.batch.tickets) {
    const wins = latest.batch.tickets.filter(ticket => ticket.prize && ticket.prize !== '未中奖').length;
    const unresolved = latest.batch.tickets.filter(ticket => ticket.prize === null).length;
    result.textContent = wins ? `${wins} / ${latest.batch.tickets.length} 注中奖` : '本批参考号码均未中奖';
    if (unresolved) result.textContent = `已确认 ${wins} 注中奖，${unresolved} 注奖级待核实`;
    result.classList.toggle('win', wins > 0);
    get('last-snapshot').href = latest.batch.url;
    showTickets(get('last-tickets'), latest.batch.tickets, latest);
  } else {
    result.textContent = latest.batch.status === 'pending' ?
      '未找到该期停售前的参考批次。' : pendingLabels[latest.batch.status];
  }
}

async function load() {
  if (loading || document.hidden || window.frameElement?.inert) return;
  const status = get('status');
  loading = true;
  refreshButton.disabled = true;
  try {
    const response = await fetch('/api/ssq-tracker', { signal: AbortSignal.timeout(23_000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    render(data);
    hasData = true;
    status.classList.remove('error');
    status.textContent = `同步于北京时间 ${time(data.updatedAt)}`;
  } catch {
    status.classList.add('error');
    status.textContent = hasData ? '暂时无法同步，页面保留上次成功读取的结果。' : '暂时无法同步，请点击刷新数据重试。';
  } finally {
    loading = false;
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener('click', load);
function updateThemeLabel() {
  themeButton.textContent = document.documentElement.dataset.siteTheme === 'dark' ? '浅色外观' : '深色外观';
}
themeButton.addEventListener('click', () => window.ToolSiteTheme.toggle());
document.addEventListener('sitethemechange', updateThemeLabel);
updateThemeLabel();
document.addEventListener('visibilitychange', load);
document.addEventListener('toolvisibilitychange', load);
setInterval(load, 180_000);
load();
