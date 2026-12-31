#!/usr/bin/env node
/**
 * 行情数据时效巡检与定点补跑。
 *
 * 设计边界（对应 docs/data-pipeline.md）：
 *   - 只判断“已发布的数据是否落后于应更新交易日”，不重算行情。
 *   - 落后就通过 workflow_dispatch 叫醒对应任务，幂等由各任务自己的 expected 闸门保证。
 *   - 不向仓库提交任何文件，避免日常巡检触发整站部署；报告只上传为 Actions 产物。
 *   - 23 点、次日 8 点两个检查点推送 Pushplus；其余时段只在日志里记录。
 *
 * 用法：
 *   node scripts/market-watchdog.mjs            # 巡检，必要时补跑
 *   node scripts/market-watchdog.mjs --dry-run  # 只巡检，不补跑、不推送
 *   node scripts/market-watchdog.mjs --force    # 忽略时间窗，立即巡检并推送
 */

import { appendFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const BASE = (process.env.MARKET_BASE || 'https://1.688680.xyz').replace(/\/$/, '');
const REPO = process.env.GITHUB_REPOSITORY || 'kay-github/code_all';
const TOKEN = process.env.GITHUB_TOKEN || '';
const PUSHPLUS = process.env.PUSHPLUS_TOKEN || '';
const REPORT = 'market-watchdog-report.json';

const argv = new Set(process.argv.slice(2));
const DRY_RUN = argv.has('--dry-run') || process.env.DRY_RUN === 'true' || !TOKEN;
// FORCE 只负责“越过补跑时间窗”，NOTIFY 只负责“这一轮一定要推送”，两者互不代偿。
const FORCE = argv.has('--force') || process.env.FORCE === 'true';
const NOTIFY = argv.has('--notify') || process.env.NOTIFY === 'true';

const DAY = 86_400_000;
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
});

function beijing(now = new Date()) {
  const [day, time] = clock.format(now).split(' ');
  return { day, time, hour: Number(time.slice(0, 2)), minutes: Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) };
}

const shiftDay = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);

function isWorkday(date) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return day !== 0 && day !== 6;
}

function previousWorkday(from) {
  let date = from;
  while (!isWorkday(date)) date = shiftDay(date, -1);
  return date;
}

// 与 lib/sectorRotation.js 保持同一口径：15:15 之后才算当天收盘完成。
function completedThrough(now = new Date()) {
  const { day, minutes } = beijing(now);
  return minutes >= 15 * 60 + 15 ? day : shiftDay(day, -1);
}

const marketExpected = (now = new Date()) => previousWorkday(completedThrough(now));

function intradayWindow(now) {
  const { day, minutes } = beijing(now);
  return isWorkday(day) && minutes >= 14 * 60 + 15 && minutes <= 14 * 60 + 45;
}

function jobTiming(job, now) {
  const { day } = beijing(now);
  const expected = job.daily ? day : job.previousSession ? previousWorkday(shiftDay(day, -1)) :
    job.intraday ? day : marketExpected(now);
  let readyOn = job.previousSession || job.nextMorning ? shiftDay(expected, 1) : expected;
  if (job.nextWeekday) {
    while (!isWorkday(readyOn)) readyOn = shiftDay(readyOn, 1);
  }
  return { expected, readyOn };
}

// 逃命顶还覆盖主雷达未启用的板块。服务器只下载这一个脚本，不能依赖本地配置。
function topRadarDate(data, shadow = false) {
  const refs = shadow ? data?.references : data?.escape_references;
  const sectors = data?.sectors;
  if (!Array.isArray(refs) || !Array.isArray(sectors)) return null;
  if (!['399006', '000688'].every(id => refs.some(r => r?.id === id))) return null;
  if (!['optical', 'semi_equip', 'litho_cn', 'storage', 'ai_edge', 'food_beverage', 'robotics', 'cybersecurity'].every(id => sectors.some(s => s?.id === id))) return null;
  if (refs.some(r => !r?.state) ||
      sectors.some(s => shadow ? !s?.state : s?.status !== 'ok' || !s.escape_state || !Number.isInteger(s.tier))) return null;
  const dates = [...refs, ...sectors].map(row => row.as_of);
  return dates.every(day => /^\d{4}-\d{2}-\d{2}$/.test(day)) ? dates.sort()[0] : null;
}

/**
 * 每个任务一条：
 *   pick   —— 从已发布 JSON 里取数据日（返回 YYYY-MM-DD 或 null）
 *   ready  —— 该数据日的可期待时刻（北京时间），早于它不判落后
 *   previousSession —— 取报告日期前的最近交易日，按下一自然日到期
 *   daily  —— 每日任务（含周末），期望当天已有当日快照
 *   soft   —— 延迟仅供观察，不进入推送告警
 */
// The server probe downloads this file alone. CI checks these expectations against position.json.
const etfModel = { version: '1.3', multiple: 1.8, comparisons: [1.5, 2.0] };
function etfGapNote(data) {
  const gaps = data.pulse5_gaps;
  const dates = Array.isArray(gaps) && gaps.length ? gaps.join('、') : '日期待核实';
  return '五分钟分时缺档（' + dates + '），等待补采';
}
function verifiedEtfDate(data) {
  return data?.business_date && data.position_date === data.business_date &&
    data.response_version === '1.0' && data.response_date === data.business_date &&
    data.pulse5_date === data.business_date && data.position_version === etfModel.version ? data.business_date : null;
}
function etfStageDate(data, intraday = false) {
  const day = data?.business_date;
  if (!day) return null;
  if (!intraday && data.superseded_by && !data.pending_review) return day;
  const p = intraday ? data.position_signal : data.position;
  if (!p?.pulse5?.complete || p.pulse5.date !== day) return null;
  const valid = (row, k) => intraday
    ? row?.multiple === k && Array.isArray(row.all_hits)
    : row?.date === day && row.complete && row.version === etfModel.version &&
      row.rule?.multiple === k && Number.isFinite(row.retained_units) && Number.isFinite(row.augmented_units) && row.groups?.retained?.length;
  if (intraday && (data.freshness !== 'fresh' || data.out_of_session ||
      p?.position_version !== etfModel.version || !p.complete || p.date !== day)) return null;
  if (!intraday && (!data.official?.complete || data.response?.version!=='1.0' || !data.response.complete ||
      data.response.date!==day || data.response.latest?.date!==day ||
      !['1.8','1.5','2.0'].every(k=>data.response.latest.tiers?.[k]))) return null;
  if (!intraday && ![p,p.comparisons?.['1.5'],p.comparisons?.['2.0']].every(row=>{
    const entry = row?.valuation ?? row?.ledger?.at(-1);
    return entry?.date === day && Number.isFinite(entry.daily?.pnl) && Number.isFinite(entry.augmented?.pnl);
  })) return null;
  return valid(p, etfModel.multiple) && etfModel.comparisons.every(k =>
    valid(p.comparisons?.[k.toFixed(1)], k)) ? day : null;
}

// The full intraday record rolls into the public latest.json only at final review.
function intradayPulseDate(data, now = new Date()) {
  const pulse = data?.position_signal?.pulse5 ?? data;
  const target = beijing(now).time >= '14:36' ? '14:35' : '14:15';
  if (!pulse?.complete || pulse.coverage !== 15 || pulse.version !== etfModel.version ||
      !pulse.through || pulse.through < target) return null;
  return data.position_signal ? etfStageDate(data, true) : pulse.date;
}

const JOBS = [
  // 主动暂停（2026-12-18，改为手动更新，页面标记「主动暂停」）：
  //   trend 趋势买卖点、mirror 周期镜像、industry-heat 产业温度计、
  //   fund-dragon 光模块双龙。光通信周期和估值更新已下线。
  // 已从巡检清单移除，避免每小时叫醒已停更的数据。
  {
    key: 'main-wave', label: '主升浪发现器', path: '/wave',
    url: '/tools/trend-signals/data/main-wave-status.json',
    pick: data => data?.asOf, ready: '15:45',
    workflow: 'main-wave-daily.yml',
  },
  {
    key: 'sector-rotation', label: 'A股板块轮动', path: '/tools/sector-rotation/',
    url: '/tools/sector-rotation/snapshot.json',
    pick: data => data?.asOf, ready: '16:50',
    workflow: 'sector-rotation.yml',
  },
  {
    key: 'sector-trial', label: '板块轮动前瞻对照', path: '/tools/sector-rotation/',
    url: '/tools/sector-rotation/trial-state.json',
    pick: data => data?.asOf, ready: '17:15',
    workflow: 'sector-rotation.yml',
  },
  {
    key: 'pulse', label: '资金面（收盘版）', path: '/pulse',
    url: '/tools/market-pulse/data/latest.json',
    pick: data => data?.session?.is_final ? data.date : null, ready: '21:00',
    workflow: 'market-pulse-daily.yml',
  },
  {
    key: 'pulse-lhb', label: '资金面龙虎榜', path: '/pulse',
    url: '/tools/market-pulse/data/latest.json',
    pick: data => data?.lhb?.date, ready: '20:00', eveningOnly: true, soft: true,
    workflow: 'market-pulse-daily.yml',
  },
  {
    key: 'optical-decline', label: '光通信跌幅榜', path: '/txdp',
    url: '/tools/optical-decline-board/' + encodeURIComponent('光通信跌幅榜_数据.json'),
    head: /"data_date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/,
    pick: data => data?.meta?.data_date, ready: '16:10',
    workflow: 'optical-daily.yml',
  },
  {
    key: 'top-radar', label: '逃顶雷达', path: '/taoding',
    url: '/apps/top-radar/data/summary.json',
    pick: topRadarDate, ready: '17:10',
    workflow: 'top-radar-daily.yml',
  },
  {
    key: 'top-radar-escape', label: '逃命顶', path: '/taoding/escape',
    url: '/apps/top-radar/data/escape_shadow.json',
    pick: data => topRadarDate(data, true), ready: '17:10',
    workflow: 'top-radar-daily.yml',
  },
  {
    key: 'national-team', label: '国家队 ETF（正式值）', path: '/gjd',
    url: '/tools/national-team-etf/data/release.json',
    pick: verifiedEtfDate, ready: '10:40', previousSession: true,
    workflow: 'market-trackers.yml', inputs: { task: 'etf-final' },
  },
  {
    key: 'national-team-close', label: '国家队 ETF（盘后初值）', path: '/gjd',
    url: '/tools/national-team-etf/data/postclose/latest.json',
    pick: data => etfStageDate(data), ready: '20:00',
    workflow: 'market-trackers.yml', inputs: { task: 'etf-close' },
  },
  {
    key: 'national-team-intraday', label: '国家队 ETF（盘中留档）', path: '/gjd',
    url: '/tools/national-team-etf/data/intraday/pulse5.json',
    pick: intradayPulseDate,
    archive: '/apps/national-team-etf/cloud-state/intraday-latest.json',
    ready: '14:15', intraday: true,
    workflow: 'market-trackers.yml', inputs: { task: 'etf-intraday' },
  },
  {
    key: 'etf-market-flow', label: '全市场 ETF 份额背景', path: '/gjd',
    url: '/tools/national-team-etf/data/market_flow/latest.json',
    pick: data => data?.status === 'ok' && typeof data.trade_date === 'string' && /^\d{8}$/.test(data.trade_date)
      ? data.trade_date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : null,
    ready: '10:42', retryAt: '11:35', previousSession: true, workflow: 'etf-market-flow.yml',
  },
  {
    key: 'margin-daily', label: '沪深两融余额', path: '/pulse',
    url: '/tools/margin-daily/data/latest.json',
    pick: data => data?.date, ready: '11:20', previousSession: true, nextWeekday: true,
    workflow: 'margin-daily.yml', inputs: { mode: 'normal' },
  },
  {
    key: 'qdii-quota', label: '美股QDII额度', path: '/qdii',
    url: '/tools/qdii-quota/data/latest.json',
    pick: data => data?.meta?.date, ready: '10:30', daily: true,
    workflow: 'qdii-quota-daily.yml',
    failedStatus: data => data?.meta?.status === 'partial'
      ? `部分份额抓取失败 ${(data?.meta?.failed_codes || []).join('、') || '未知'}` : null,
  },
];

async function readJson(url, attempts = 3) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(BASE + url, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(35_000),
      });
      if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
      return await response.json();
    } catch (error) {
      last = error;
      // 大快照首次读取偶尔要十几秒，失败重试一次再判不可用
      if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, 2_000));
    }
  }
  throw last;
}

/**
 * 大快照（跌幅榜约 3.5MB）只读文件头就能拿到数据日，避免整份下载拖慢巡检。
 * Range 不被支持或匹配失败时返回 null，由调用方回退全量读取。
 */
async function readHeadDate(url, pattern) {
  try {
    const response = await fetch(BASE + url, {
      headers: { Range: 'bytes=0-8191', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok && response.status !== 206) return null;
    return (await response.text()).match(pattern)?.[1] ?? null;
  } catch {
    return null;
  }
}

// Only throttle extra watchdog dispatches for single-purpose jobs. The ETF
// workflow has several independent tasks and its own recovery windows.
function dispatchHold(latest, now = Date.now(), force = false, job = {}) {
  if (!latest) return null;
  if (latest.status !== 'completed') return 'already-running';
  if (!force && latest.conclusion === 'failure' && now - Date.parse(latest.updated_at) < 2 * 60 * 60_000) {
    // Each morning checkpoint may retry a failure from a previous window once.
    if (job.retryAt) {
      const { day, time } = beijing(new Date(now));
      const checkpoint = time >= job.retryAt ? job.retryAt : job.ready;
      const since = Date.parse(`${day}T${checkpoint}:00+08:00`);
      if (now >= since && Date.parse(latest.created_at) < since) return null;
    }
    return 'recent-failure';
  }
  return null;
}

async function dispatch(job) {
  const body = { ref: 'main', inputs: job.inputs || {} };
  const url = `https://api.github.com/repos/${REPO}/actions/workflows/${job.workflow}`;
  const headers = {
    Authorization: 'Bearer ' + TOKEN,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'market-watchdog',
  };
  if (!job.inputs) {
    // The ETF flow primary run has a tag ref. Include it in the busy check.
    const query = job.key === 'etf-market-flow' ? 'per_page=1' : 'branch=main&per_page=1';
    const runs = await fetch(url + '/runs?' + query, {
      headers, signal: AbortSignal.timeout(12_000),
    });
    if (runs.ok) {
      const latest = (await runs.json()).workflow_runs?.[0];
      const hold = dispatchHold(latest, Date.now(), FORCE, job);
      if (hold) return hold;
    }
  }
  const response = await fetch(url + '/dispatches', {
    method: 'POST', headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error('dispatch HTTP ' + response.status + ' ' + (await response.text()).slice(0, 200));
  }
  return 'dispatched';
}

async function awaitingDeployment(job, expected) {
  // API jobs refresh directly in Vercel. Static jobs may have published to main
  // while Vercel is still serving the previous deployment.
  if (!/^\/(?:apps|tools)\//.test(job.url)) return false;
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/contents${job.archive || job.url}?ref=main`, {
      headers: { Authorization: 'Bearer ' + TOKEN, Accept: 'application/vnd.github.raw+json' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return false;
    const data = await response.json();
    return !job.failedStatus?.(data) && job.pick(data) >= expected;
  } catch {
    return false;
  }
}

function inRecoveryWindow(minutes) {
  // 收盘组 15:45–23:45，次日组 07:50–11:45。
  return (minutes >= 15 * 60 + 45 && minutes <= 23 * 60 + 45) || (minutes >= 7 * 60 + 50 && minutes <= 11 * 60 + 45);
}

/**
 * 判定单个任务的数据时效。纯函数，便于测试。
 * 返回 current / pending_source / stale / missing。
 */
function classify({ expected, asOf, ready, readyOn = expected, now, force = false }) {
  const readyAt = Date.parse(`${readyOn}T${ready}:00+08:00`);
  const due = force || now.getTime() >= readyAt;
  if (!asOf) return 'missing';
  if (asOf >= expected) return 'current';
  return due ? 'stale' : 'pending_source';
}

function shouldNotify(problems, checkpoint, dryRun) {
  return checkpoint && !dryRun && problems.length > 0;
}

async function main() {
  const now = new Date();
  const { day, time, minutes } = beijing(now);
  const expected = marketExpected(now);
  // Use the actual scheduled event. A delayed hourly run must not send a second digest.
  const checkpoint = NOTIFY;
  const rows = [];
  const dispatched = new Set();
  const errors = [];
  const json = new Map();
  const snapshot = url => {
    if (!json.has(url)) json.set(url, readJson(url));
    return json.get(url);
  };

  // Rotation and its trial share a single file publication and refill.
  const activeJobs = JOBS.filter(job =>
    (job.workflow !== 'sector-rotation.yml' || checkpoint || FORCE || inRecoveryWindow(minutes)) &&
    (!job.intraday || intradayWindow(now)) &&
    (!job.eveningOnly || (isWorkday(day) && minutes >= 20 * 60)));
  const observations = await Promise.all(activeJobs.map(async job => {
    const row = {
      key: job.key, label: job.label, path: job.path, workflow: job.workflow,
      ...jobTiming(job, now),
      asOf: null, state: 'unknown', action: null, note: null, soft: Boolean(job.soft),
    };
    try {
      let data = null;
      if (job.head) {
        row.asOf = await readHeadDate(job.url, job.head);
        if (!row.asOf) data = await snapshot(job.url); // 头部读取失败再回退全量
      } else {
        data = await snapshot(job.url);
      }
      if (data) row.asOf = job.intraday ? job.pick(data, now) : job.pick(data);

      const failure = job.failedStatus?.(data);
      if (failure) {
        row.state = 'failed';
        row.note = String(failure).slice(0, 160);
        errors.push(row);
      }
      if (row.state !== 'failed') {
        const state = classify({ ...row, ready: job.ready, now, force: FORCE });
        row.state = state;
        if (state === 'missing') {
          row.note = job.key === 'national-team' && data?.business_date && !data.pulse5_date
            ? etfGapNote(data) : job.intraday ? '本轮 ETF 盘中留档未齐' : '数据日字段缺失';
        }
        if (state === 'pending_source') row.note = `落后但未到可期待时间 ${job.ready}`;
        if (state === 'stale') row.note = `落后 ${row.expected}`;
      }

    } catch (error) {
      // 丢失的静态快照可以重建，网络故障不应重复触发计算。
      row.state = job.workflow === 'top-radar-daily.yml' && (error.status === 404 || error instanceof SyntaxError)
        ? 'missing' : 'unavailable';
      row.note = error.message;
      errors.push(row);
    }
    return { job, row };
  }));

  for (const { job, row } of observations) {
    const due = FORCE || now.getTime() >= Date.parse(`${row.readyOn}T${job.ready}:00+08:00`);
    if (due && ['stale', 'missing', 'failed'].includes(row.state)) {
      // 同一 workflow + 入参只叫醒一次。
      const key = job.workflow + JSON.stringify(job.inputs || {});
      const canRecover = job.inputs?.task === 'etf-close'
        ? minutes >= 20 * 60 && inRecoveryWindow(minutes)
        : job.intraday ? intradayWindow(now) : inRecoveryWindow(minutes);
      if (job.reportOnly) {
        row.action = 'report-only';
      } else if (!canRecover && (!FORCE || job.intraday || job.inputs?.task === 'etf-close')) {
        row.action = 'deferred';
        row.note += '（不在补跑窗口）';
      } else if (DRY_RUN) {
        row.action = 'would-dispatch';
      } else if (dispatched.has(key)) {
        row.action = 'merged';
        row.note += '（同轮已叫醒）';
      } else if (await awaitingDeployment(job, row.expected)) {
        row.action = 'awaiting-deployment';
        row.note += '（main 已有新快照，等待生产部署）';
      } else {
        try {
          row.action = await dispatch(job);
          dispatched.add(key);
          if (row.action === 'recent-failure') row.note += '（两小时内已有失败记录，暂缓重复补跑）';
        } catch (error) {
          row.action = 'dispatch-failed';
          row.note += ' · ' + error.message;
          errors.push(row);
        }
      }
    }
    rows.push(row);
  }

  // 龙虎榜披露节奏只观察，不单独告警。
  // 但抓取失败仍会写进报告和运行页汇总。
  const problems = rows.filter(row =>
    ['stale', 'failed', 'missing', 'unavailable'].includes(row.state) && !row.soft);
  const report = {
    scanned_at: `${day} ${time}`,
    expected,
    dry_run: DRY_RUN,
    checkpoint,
    total: rows.length,
    current: rows.filter(row => row.state === 'current').length,
    problems: problems.length,
    dispatched: rows.filter(row => row.action === 'dispatched').length,
    rows,
  };
  await writeFile(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`巡检 ${report.scanned_at} · 应更新 ${expected} · current ${report.current}/${report.total}` +
    ` · 问题 ${report.problems} · 叫醒 ${report.dispatched}${DRY_RUN ? ' · 演练模式' : ''}`);
  for (const row of rows) {
    const flag = row.state === 'current' ? 'OK  ' : row.state === 'pending_source' ? 'WAIT' : 'WARN';
    console.log(`${flag} ${row.label.padEnd(14, ' ')} asOf=${row.asOf || '-'} expected=${row.expected}` +
      `${row.action ? ' · ' + row.action : ''}${row.note ? ' · ' + row.note : ''}`);
    // 在 Actions 运行页把这些行标成注解，不必翻日志就能看到落后项
    if (['stale', 'failed', 'missing'].includes(row.state) && !row.soft) {
      console.log(`::warning title=${row.label}::${row.asOf || '缺失'}，应为 ${row.expected}${row.note ? ' · ' + row.note : ''}`);
    }
  }

  // 运行页汇总：巡检结论一眼可见，不依赖日志或产物下载
  if (process.env.GITHUB_STEP_SUMMARY) {
    const table = [
      `## 行情数据巡检 ${report.scanned_at}`,
      '',
      `应更新交易日 **${expected}**，最新 **${report.current}/${report.total}**，问题 **${report.problems}**，本轮叫醒 **${report.dispatched}**${DRY_RUN ? '（演练模式，未实际补跑）' : ''}。`,
      '',
      '| 任务 | 数据日 | 应更新 | 判定 | 动作 |',
      '| --- | --- | --- | --- | --- |',
      ...rows.map(row => `| ${row.label} | ${row.asOf || '-'} | ${row.expected} | ${row.state}${row.soft ? '（软）' : ''} | ${row.action || '-'} |`),
    ].join('\n');
    try {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, table + '\n', 'utf8');
    } catch (error) {
      console.error('写运行页汇总失败：' + error.message);
    }
  }

  if (shouldNotify(problems, checkpoint, DRY_RUN)) {
    if (!PUSHPLUS) {
      // 缺 token 时不能静默：至少让运行页和日志都能看到
      console.log('::warning::PUSHPLUS_TOKEN 未配置，本次检查点未能推送');
    } else {
      const lines = problems.map(row => `${row.label}：${row.asOf || '缺失'} → 应为 ${row.expected}${row.key === 'national-team' && row.state === 'missing' ? ' · ' + row.note : ''}${row.action === 'dispatched' ? '（已叫醒补跑）' : ''}`);
      const content = [
        `<h3>行情数据检查点 ${day} ${time.slice(0, 5)}</h3>`,
        `<p>应更新交易日 ${expected}，${report.current}/${report.total} 个任务已是最新。</p>`,
        '<ul>' + lines.map(line => `<li>${line}</li>`).join('') + '</ul>',
        '<p>详情见 Actions 产物 market-watchdog-log。</p>',
      ].join('');
      try {
        const response = await fetch('https://www.pushplus.plus/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: PUSHPLUS,
            title: `行情数据 ${problems.length} 项未达标 · ${day}`,
            content,
            template: 'html',
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const result = await response.json();
        if (Number(result.code) !== 200) throw new Error('Pushplus code ' + result.code);
        console.log('Pushplus 已推送');
      } catch (error) {
        console.error('Pushplus 推送失败：' + error.message);
      }
    }
  }

  // 巡检自身失败（站点不可达等）要在 Actions 里变红，不能被当成正常结束。
  if (errors.length && (rows.every(row => row.state === 'unavailable') ||
      rows.some(row => row.action === 'dispatch-failed'))) {
    process.exitCode = 1;
  }
}

const entry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (entry) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

export { JOBS, shouldNotify, dispatchHold, etfModel, etfStageDate, etfGapNote, verifiedEtfDate, beijing, classify, completedThrough, intradayWindow, jobTiming, marketExpected, previousWorkday, shiftDay, topRadarDate };
