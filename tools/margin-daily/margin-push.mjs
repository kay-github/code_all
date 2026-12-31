#!/usr/bin/env node
/**
 * 两融余额每日推送（云端版，GitHub Actions → PushPlus）
 *
 * 与本机版 D:\code_myapp\scripts\margin-report-push.mjs 同源，差异只在 IO 层：
 *   1. 发送优先走 Vercel notify 端点（MONITOR_SECRET），PushPlus token 只留在 Vercel；
 *      没有 MONITOR_SECRET 时回退 PUSHPLUS_TOKEN 直连（本机调试用）。
 *   2. 去重状态写仓库内 data/push_state.json，由 workflow 提交，跨 runner 持久化。
 *   3. 每次把最新结果与近端序列写 data/latest.json，供线上页面/核查使用。
 *
 * 用法：
 *   node tools/margin-daily/margin-push.mjs --latest --if-new   # 云端：只有新数据日才推
 *   node tools/margin-daily/margin-push.mjs --latest            # 取最新已发布交易日
 *   node tools/margin-daily/margin-push.mjs --test              # 测试推送（不受去重限制）
 *   node tools/margin-daily/margin-push.mjs --date=20261203 --dry-run
 *
 * 数据源：东财 RPTA_RZRQ_LSDB（主）→ 上交所 RZRQ_HZ_INFO + 深交所 1837_xxpl（回退）
 * 说明：不含北交所；占比口径按用户给的 2.578%（两融余额/流通市值）反推。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns';
import { fileURLToPath } from 'node:url';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(TOOL_DIR, 'data');
const STATE_FILE = path.join(DATA_DIR, 'push_state.json');
const LATEST_FILE = path.join(DATA_DIR, 'latest.json');
const NOTIFY_URL = process.env.MARGIN_NOTIFY_URL
  || 'https://1.688680.xyz/api/top-radar?action=notify';

// 深交所站点在 IPv6 上会拒绝连接，强制走 IPv4
dns.setDefaultResultOrder('ipv4first');

const SSE_URL = 'http://query.sse.com.cn/commonSoaQuery.do';
const SZSE_URL = 'https://www.szse.cn/api/report/ShowReport/data';
const PUSHPLUS_URL = 'https://www.pushplus.plus/send';

// 用户给定的占比基准：2026-11-24 收盘口径 2.578%
const BASE_RATIO_PCT = 2.578;
const SUPPORTS = [
  { pct: 2.5, label: '2025-04 贸易战低点' },
  { pct: 2.3, label: '2024-09-24 行情起点' },
];

const TONES = {
  blue: { bg: '#155eef', fg: '#ffffff', border: '#2563eb', softBg: '#eef6ff' },
  green: { bg: '#059669', fg: '#ffffff', border: '#10b981', softBg: '#ecfdf5' },
  red: { bg: '#dc2626', fg: '#ffffff', border: '#ef4444', softBg: '#fef2f2' },
  amber: { bg: '#d97706', fg: '#ffffff', border: '#f59e0b', softBg: '#fffbeb' },
  slate: { bg: '#334155', fg: '#ffffff', border: '#64748b', softBg: '#f8fafc' },
};

function parseArgs(argv) {
  const args = { wait: false, deadline: null, dryRun: false, dataOnly: false, test: false, latest: false, ifNew: false, date: null };
  for (const raw of argv.slice(2)) {
    if (raw === '--wait') args.wait = true;
    else if (raw === '--if-new') args.ifNew = true;
    else if (raw === '--data-only') args.dataOnly = true;
    else if (raw === '--dry-run') args.dryRun = true;
    else if (raw === '--test') args.test = true;
    else if (raw === '--latest') args.latest = true;
    else if (raw.startsWith('--date=')) args.date = raw.slice(7).trim();
    else if (raw.startsWith('--deadline=')) args.deadline = raw.slice(11).trim();
  }
  return args;
}

function num(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/,/g, '').trim();
  if (!s) return null; // 空串不能落成 0：深市未发布时 S_* 为空，当 0 会把沪市当全市场
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmt(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtSigned(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return sign + fmt(value, digits);
}

function ymdToIso(ymd) {
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
}

function shiftYmd(ymd, days) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

async function fetchJson(url, headers = {}, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) margin-report-push', ...headers },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.json();
    } catch (error) {
      lastError = error;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
    }
  }
  throw lastError;
}

/** 上交所融资融券交易汇总，返回按日期升序的序列（单位：亿元） */
async function fetchSseSeries(endYmd, days = 90) {
  const begin = shiftYmd(endYmd, -days);
  const params = new URLSearchParams({
    isPagination: 'true',
    'pageHelp.pageSize': '300',
    'pageHelp.pageNo': '1',
    'pageHelp.beginPage': '1',
    'pageHelp.cacheSize': '1',
    'pageHelp.endPage': '1',
    stockCode: '',
    beginDate: begin,
    endDate: endYmd,
    sqlId: 'RZRQ_HZ_INFO',
  });
  const data = await fetchJson(`${SSE_URL}?${params.toString()}`, { Referer: 'http://www.sse.com.cn/' });
  const rows = data?.pageHelp?.data || [];
  return rows.map((row) => ({
    date: String(row.opDate),
    sseRz: num(row.rzye) / 1e8,
    sseRq: num(row.rqylje) / 1e8,
    sseTotal: num(row.rzrqjyzl) / 1e8,
    sseBuy: num(row.rzmre) / 1e8,
    sseRepay: num(row.rzche) / 1e8,
  })).sort((a, b) => a.date.localeCompare(b.date));
}

/** 深交所融资融券交易总量，单位：亿元 */
async function fetchSzse(date) {
  const url = `${SZSE_URL}?SHOWTYPE=JSON&CATALOGID=1837_xxpl&txtDate=${ymdToIso(date)}&tab1PAGENO=1&random=${Math.random()}`;
  const data = await fetchJson(url, { Referer: 'http://www.szse.cn/' });
  const first = Array.isArray(data) ? data[0] : null;
  let row = first?.data;
  if (Array.isArray(row)) row = row[0];
  if (!row || !row.jrrzye) return null;
  return {
    szRz: num(row.jrrzye),
    szRq: num(row.jrrjye),
    szTotal: num(row.jrrzrjye),
  };
}

/** 腾讯指数快照（收盘后取到的就是当日收盘） */
async function fetchIndexSnapshot() {
  try {
    const res = await fetch('https://qt.gtimg.cn/q=sh000001,sz399001', {
      headers: { Referer: 'https://gu.qq.com/' },
      signal: AbortSignal.timeout(15000),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = new TextDecoder('gb18030').decode(buf);
    const out = {};
    for (const line of text.split('\n')) {
      const m = line.match(/v_(\w+)="([^"]*)"/);
      if (!m) continue;
      const f = m[2].split('~');
      if (f.length < 40) continue;
      out[m[1]] = {
        name: f[1],
        last: num(f[3]),
        changePct: num(f[32]),
        amountYi: num((f[35] || '').split('/')[2]) ? num((f[35] || '').split('/')[2]) / 1e8 : null,
        time: f[30],
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** 东方财富两融历史（沪/深分列，含北交所），单位亿元；深交所站点不可用时作为主源 */
async function fetchEastmoneySeries(endYmd, days = 90) {
  const begin = shiftYmd(endYmd, -days);
  const toIso = (v) => `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  const filter = `(DIM_DATE<='${toIso(endYmd)}')`;
  const params = new URLSearchParams({
    reportName: 'RPTA_RZRQ_LSDB',
    columns: 'ALL',
    filter,
    pageSize: '300',
    pageNumber: '1',
    sortColumns: 'DIM_DATE',
    sortTypes: '-1',
    source: 'WEB',
    client: 'WEB',
  });
  const data = await fetchJson(`https://datacenter-web.eastmoney.com/api/data/v1/get?${params.toString()}`, {
    Referer: 'https://data.eastmoney.com/',
  });
  const rows = data?.result?.data;
  if (!Array.isArray(rows) || !rows.length) throw new Error(`东财两融接口无数据（${begin}-${endYmd}）`);

  return rows
    .map((row) => {
      const date = String(row.DIM_DATE || '').slice(0, 10).replace(/-/g, '');
      const hRz = num(row.H_RZYE);
      const sRz = num(row.S_RZYE);
      const hTotal = num(row.H_RZRQYE);
      const sTotal = num(row.S_RZRQYE);
      if (!date) return null;
      // 四个分量必须都为正数：深市未发布时 S_* 为空，缺一条腿就不能算全市场
      if (!(hRz > 0) || !(sRz > 0) || !(hTotal > 0) || !(sTotal > 0)) return null;
      return {
        date,
        sseRz: hRz / 1e8,
        sseRq: num(row.H_RQYE) / 1e8,
        sseTotal: hTotal / 1e8,
        szRz: sRz / 1e8,
        szTotal: sTotal / 1e8,
      };
    })
    .filter(Boolean)
    .map((row) => ({ ...row, rz: row.sseRz + row.szRz, total: row.sseTotal + row.szTotal }))
    .filter((row) => row.date <= endYmd)
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function buildSeries(endYmd) {
  try {
    const eastmoney = await fetchEastmoneySeries(endYmd, 90);
    if (eastmoney.length) return eastmoney;
  } catch (error) {
    process.stderr.write(`[${nowStamp()}] 东财源失败：${error.message}，回退交易所源\n`);
  }

  const sse = await fetchSseSeries(endYmd, 90);
  if (!sse.length) throw new Error('上交所接口未返回数据');
  const series = [];
  for (const row of sse) {
    const szse = await fetchSzse(row.date);
    if (!szse) continue;
    series.push({
      date: row.date,
      rz: row.sseRz + szse.szRz,
      total: row.sseTotal + szse.szTotal,
      sseRz: row.sseRz,
      sseTotal: row.sseTotal,
      szRz: szse.szRz,
      szTotal: szse.szTotal,
    });
    await new Promise((r) => setTimeout(r, 150));
  }
  return series;
}

function renderShell({ eyebrow, title, subtitle, children }) {
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Arial,sans-serif;color:#111827;background:#f6f8fb;padding:14px 0;">
  <div style="max-width:680px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;">
    <header style="padding:20px 18px 18px;background:linear-gradient(180deg,#ffffff 0%,#f8fafc 100%);">
      <div style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:.08em;">${esc(eyebrow)}</div>
      <div style="margin-top:6px;color:#0f172a;font-size:22px;line-height:1.35;font-weight:800;">${esc(title)}</div>
      ${subtitle ? `<div style="margin-top:8px;color:#64748b;font-size:13px;line-height:1.7;">${esc(subtitle)}</div>` : ''}
    </header>
    ${children}
  </div>
</div>`;
}

function renderBadge(label, tone = 'blue') {
  const s = TONES[tone] || TONES.blue;
  return `<span style="display:inline-block;padding:5px 10px;border-radius:999px;background:${s.softBg};color:${s.border};font-size:13px;font-weight:700;line-height:1.2;">${esc(label)}</span>`;
}

function renderRows(rows) {
  const items = rows
    .filter((row) => row.value !== undefined && row.value !== null && row.value !== '')
    .map((row) => `<div style="display:flex;justify-content:space-between;gap:16px;padding:9px 0;border-top:1px solid #eef2f7;">
      <span style="color:#64748b;font-size:13px;">${esc(row.label)}</span>
      <span style="color:${row.color || '#0f172a'};font-size:13px;font-weight:700;text-align:right;">${esc(row.value)}</span>
    </div>`)
    .join('');
  return `<div style="margin-top:12px;">${items}</div>`;
}

function renderSection({ label, title, body, tone = 'blue', rows, note, action }) {
  const s = TONES[tone] || TONES.blue;
  return `<section style="padding:18px;border-top:1px solid #eef2f7;">
    ${label ? `<div style="margin-bottom:10px;">${renderBadge(label, tone)}</div>` : ''}
    ${title ? `<div style="color:#111827;font-size:16px;line-height:1.6;font-weight:750;">${esc(title)}</div>` : ''}
    ${body ? `<div style="margin-top:10px;padding:13px 14px;border-left:3px solid ${s.border};border-radius:12px;background:#f8fafc;color:#1f2937;font-size:15px;line-height:1.8;">${body}</div>` : ''}
    ${rows ? renderRows(rows) : ''}
    ${note ? `<div style="margin-top:10px;color:#94a3b8;font-size:12px;line-height:1.7;">${note}</div>` : ''}
    ${action ? `<div style="margin-top:14px;"><a href="${esc(action.href)}" style="display:inline-block;padding:7px 12px;border-radius:8px;background:${s.bg};color:${s.fg};text-decoration:none;font-size:13px;font-weight:700;">${esc(action.label)}</a></div>` : ''}
  </section>`;
}

function readPushPlusToken() {
  if (process.env.PUSHPLUS_TOKEN) return process.env.PUSHPLUS_TOKEN.trim();
  try {
    const file = path.join(process.cwd(), 'app', 'lib', 'notification.ts');
    const text = fs.readFileSync(file, 'utf8');
    const m = text.match(/PUSHPLUS_TOKEN\s*=\s*['"]([^'"]+)['"]/);
    if (m) return m[1];
  } catch {
    // ignore
  }
  throw new Error('未找到 PUSHPLUS_TOKEN（可设置同名环境变量）');
}

/** 云端通道：Vercel notify 端点，PushPlus token 留在 Vercel，仓库只持 MONITOR_SECRET */
async function sendViaNotify(title, html) {
  const secret = process.env.MONITOR_SECRET;
  const res = await fetch(NOTIFY_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify({ title, content: html }),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* 非 JSON 响应按失败处理 */ }
  if (!res.ok || !parsed?.ok) {
    throw new Error(`notify ${res.status}: ${text.slice(0, 160)}`);
  }
  return { code: 200, msg: 'Success', via: 'notify', serial: parsed.serial || '' };
}

async function sendPushPlus(token, title, html) {
  const payload = JSON.stringify({ token, title, content: html, template: 'html' })
    .replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const res = await fetch(PUSHPLUS_URL, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
    body: payload,
    signal: AbortSignal.timeout(20000),
  });
  const result = await res.json();
  if (result.code !== 200) throw new Error(`PushPlus 返回 ${result.code}: ${result.msg || '未知错误'}`);
  return { ...result, via: 'pushplus' };
}

/** 优先云端 notify，缺 MONITOR_SECRET 时回退本机 token 直连 */
async function deliver(title, html) {
  if (process.env.MONITOR_SECRET) {
    try {
      return await sendViaNotify(title, html);
    } catch (error) {
      if (/PUSHPLUS_SEND_FAILED:900\b|用户账号使用受限/.test(error.message)) throw error;
      process.stderr.write(`[${nowStamp()}] notify 通道失败：${error.message}，尝试直连\n`);
      if (!process.env.PUSHPLUS_TOKEN) throw error;
    }
  }
  return sendPushPlus(readPushPlusToken(), title, html);
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { pushed: {} };
  }
}

function writeState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

/** 最新结果 + 近端序列落盘，供线上页面与人工核查 */
function writeLatest(analysis, series, meta) {
  const { today, prev, dTotal, dRz, d5, d20, avgAbs, ratio, pctChange, curRatio, perPpYi } = analysis;
  const tail = series.slice(-60).map((row) => ({
    date: ymdToIso(row.date),
    total: +row.total.toFixed(2),
    rz: +row.rz.toFixed(2),
  }));
  const payload = {
    date: ymdToIso(today.date),
    prev_date: ymdToIso(prev.date),
    total: +today.total.toFixed(2),
    prev_total: +prev.total.toFixed(2),
    change: +dTotal.toFixed(2),
    change_pct: pctChange === null ? null : +pctChange.toFixed(2),
    rz: +today.rz.toFixed(2),
    rz_change: +dRz.toFixed(2),
    change_5d: d5 === null ? null : +d5.toFixed(2),
    change_20d: d20 === null ? null : +d20.toFixed(2),
    avg_abs_change: avgAbs === null ? null : +avgAbs.toFixed(2),
    vs_avg: ratio === null ? null : +ratio.toFixed(2),
    ratio_pct: +curRatio.toFixed(3),
    per_pp_yi: +perPpYi.toFixed(0),
    supports: SUPPORTS.map((s) => ({
      pct: s.pct,
      label: s.label,
      gap_pp: +(curRatio - s.pct).toFixed(3),
      gap_yi: +((curRatio - s.pct) * perPpYi).toFixed(0),
    })),
    scope: '沪深两市，不含北交所',
    ratio_base_pct: BASE_RATIO_PCT,
    source: meta.source || 'eastmoney',
    fetched_at: meta.fetchedAt,
    series: tail,
  };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LATEST_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return payload;
}

function analyze(series, targetDate, testMode) {
  const idx = series.findIndex((row) => row.date === targetDate);
  if (idx < 1) throw new Error(`数据不足：${targetDate}`);

  const today = series[idx];
  const prev = series[idx - 1];
  const weekAgo = series[idx - 5] || null;
  const monthAgo = series[idx - 20] || null;

  const dTotal = today.total - prev.total;
  const dRz = today.rz - prev.rz;
  const d5 = weekAgo ? today.total - weekAgo.total : null;
  const d20 = monthAgo ? today.total - monthAgo.total : null;

  const dailyChanges = [];
  for (let i = Math.max(1, idx - 20); i <= idx - 1; i += 1) {
    dailyChanges.push(Math.abs(series[i].total - series[i - 1].total));
  }
  const avgAbs = dailyChanges.length
    ? dailyChanges.reduce((a, b) => a + b, 0) / dailyChanges.length
    : null;

  const ratio = avgAbs ? Math.abs(dTotal) / avgAbs : null;
  const pctChange = prev.total ? (dTotal / prev.total) * 100 : null;
  // 只客观陈述增减，不做"判断成立/不成立"的结论（2026-12-01 用户要求）
  const verdict = { key: 'plain', tone: 'slate' };

  const base = testMode ? today : prev;
  const floatCapYi = base.total / (BASE_RATIO_PCT / 100);
  const curRatio = today.total / floatCapYi * 100;
  const perPpYi = floatCapYi / 100;

  return {
    today, prev, dTotal, dRz, d5, d20, avgAbs, ratio, pctChange, verdict,
    base, floatCapYi, curRatio, perPpYi,
  };
}

function renderGauge(analysis) {
  const { curRatio, perPpYi } = analysis;
  const min = 2.2;
  const max = 2.7;
  const pos = (v) => Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
  const marks = [
    { v: 2.3, label: '2.3%', sub: '924 起点', color: '#64748b' },
    { v: 2.5, label: '2.5%', sub: '贸易战', color: '#d97706' },
    { v: curRatio, label: `${fmt(curRatio, 3)}%`, sub: '当前', color: '#155eef' },
  ];
  const lines = SUPPORTS.map((s) => {
    const gap = curRatio - s.pct;
    return gap > 0
      ? `距 ${fmt(s.pct, 1)}% 还有 ${fmt(gap, 3)} pp ≈ ${fmt(gap * perPpYi, 0)} 亿`
      : `已跌破 ${fmt(s.pct, 1)}%`;
  });

  return `<section style="padding:2px 16px 10px;">
    <div style="display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:4px;">
      <div style="color:#0f172a;font-size:15px;font-weight:700;">占流通市值 ${fmt(curRatio, 3)}%</div>
      <div style="color:#94a3b8;font-size:11px;">每 1pp ≈ ${fmt(perPpYi, 0)} 亿</div>
    </div>
    <div style="position:relative;height:66px;margin:2px 14px 0;">
      <div style="position:absolute;left:0;right:0;top:18px;height:8px;border-radius:999px;background:#e2e8f0;"></div>
      ${marks.map((m) => {
        const p = pos(m.v);
        return `<div style="position:absolute;left:${p}%;top:12px;width:2px;height:20px;background:${m.color};transform:translateX(-1px);"></div>
        <div style="position:absolute;left:${p}%;top:36px;transform:translateX(-50%);font-size:11px;font-weight:700;color:${m.color};white-space:nowrap;">${m.label}</div>
        <div style="position:absolute;left:${p}%;top:50px;transform:translateX(-50%);font-size:10px;color:#94a3b8;white-space:nowrap;">${m.sub}</div>`;
      }).join('')}
    </div>
    <div style="margin-top:4px;color:#475569;font-size:11px;line-height:1.9;text-align:center;word-break:break-word;">${lines.map(esc).join('<br>')}</div>
  </section>`;
}

function fmtRatio(ratio) {
  if (ratio === null || !Number.isFinite(ratio)) return '—';
  if (ratio < 0.1) return '<0.1';
  return fmt(ratio, 1);
}

function renderCompare(analysis) {
  const { dTotal, avgAbs, ratio } = analysis;
  const scale = Math.max(Math.abs(dTotal), avgAbs || 1, 1);
  const todayWidth = Math.max(2, (Math.abs(dTotal) / scale) * 100);
  const avgWidth = Math.max(2, ((avgAbs || 0) / scale) * 100);
  const color = dTotal >= 0 ? '#dc2626' : '#059669';
  const barRow = (label, width, value, bg) => `<tr>
      <td style="width:34px;padding:5px 0;color:#64748b;font-size:12px;white-space:nowrap;">${label}</td>
      <td style="padding:5px 8px;">
        <div style="height:14px;border-radius:7px;background:#f1f5f9;overflow:hidden;">
          <div style="width:${width}%;height:14px;border-radius:7px;background:${bg};"></div>
        </div>
      </td>
      <td style="width:72px;padding:5px 0;text-align:right;color:#0f172a;font-size:13px;font-weight:700;white-space:nowrap;">${value}</td>
    </tr>`;

  return `<section style="padding:0 16px 10px;">
    <div style="display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:4px;">
      <div style="color:#0f172a;font-size:15px;font-weight:700;">今日变动 vs 日均</div>
      <div style="color:${color};font-size:13px;font-weight:700;white-space:nowrap;">${fmtRatio(ratio)} 倍</div>
    </div>
    <table style="width:100%;border-collapse:collapse;margin-top:2px;">
      ${barRow('今日', todayWidth, `${fmtSigned(dTotal, 0)} 亿`, color)}
      ${barRow('日均', avgWidth, `±${fmt(avgAbs, 0)} 亿`, '#cbd5e1')}
    </table>
  </section>`;
}

function renderChips(analysis) {
  const chip = (label, value, color = '#0f172a') => `<td style="width:33.33%;padding:10px 2px;background:#f8fafc;border-radius:10px;text-align:center;">
      <div style="color:#94a3b8;font-size:11px;">${label}</div>
      <div style="margin-top:3px;color:${color};font-size:14px;font-weight:700;white-space:nowrap;">${value}</div>
    </td>`;
  return `<section style="padding:2px 16px 10px;">
    <table style="width:100%;border-collapse:separate;border-spacing:6px 0;table-layout:fixed;">
      <tr>
        ${chip('融资余额', `${fmt(analysis.today.rz, 0)} 亿`)}
        ${chip('5 日', `${fmtSigned(analysis.d5, 0)} 亿`, analysis.d5 >= 0 ? '#dc2626' : '#059669')}
        ${chip('20 日', `${fmtSigned(analysis.d20, 0)} 亿`, analysis.d20 >= 0 ? '#dc2626' : '#059669')}
      </tr>
    </table>
  </section>`;
}

function renderCard({ eyebrow, big, delta, baseline, tone, deltaTone, children, footnote }) {
  const s = TONES[tone] || TONES.blue;
  const d = TONES[deltaTone] || TONES.green;
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Arial,sans-serif;color:#111827;background:#f6f8fb;padding:10px 8px;box-sizing:border-box;">
  <div style="max-width:680px;width:100%;box-sizing:border-box;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
    <header style="padding:18px 16px 8px;background:linear-gradient(180deg,#ffffff 0%,#f8fafc 100%);">
      <div style="color:#64748b;font-size:11px;font-weight:700;letter-spacing:.06em;">${esc(eyebrow)}</div>
      <div style="margin-top:6px;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
        <span style="color:#0f172a;font-size:28px;font-weight:800;line-height:1.15;">${esc(big)}</span>
        <span style="display:inline-block;padding:3px 8px;border-radius:999px;background:${d.softBg};color:${d.border};font-size:12px;font-weight:700;">${esc(delta)}</span>
      </div>
      <div style="margin-top:6px;color:#64748b;font-size:13px;line-height:1.6;">${esc(baseline)}</div>
    </header>
    ${children}
    <footer style="padding:8px 16px 12px;border-top:1px solid #eef2f7;color:#94a3b8;font-size:11px;line-height:1.8;word-break:break-word;">${esc(footnote)}</footer>
  </div>
</div>`;
}

function buildReport(analysis, meta) {
  const { today, prev, dTotal, pctChange } = analysis;
  const isTest = meta.test;

  const big = `${fmt(today.total, 0)} 亿`;
  const delta = `${fmtSigned(dTotal, 0)} 亿`;
  const tone = 'slate';
  const deltaTone = dTotal >= 0 ? 'red' : 'green';
  const baseline = `前一交易日 ${ymdToIso(prev.date).slice(5)}：${fmt(prev.total)} 亿 ｜ 环比 ${fmtSigned(pctChange)}%`;

  const children = [
    renderChips(analysis),
    renderGauge(analysis),
    renderCompare(analysis),
  ].join('');

  const title = `${isTest ? '【两融·测试】' : '【两融】'}${ymdToIso(today.date).slice(5)} 两融余额${dTotal < 0 ? '降' : '增'} ${fmt(Math.abs(dTotal), 0)} 亿`;

  return {
    title,
    html: renderCard({
      eyebrow: `两融余额 · ${ymdToIso(today.date)}${isTest ? ' · 测试' : ''}`,
      big,
      delta,
      baseline,
      tone,
      deltaTone,
      children,
      footnote: `不含北交所｜占比按 ${fmt(BASE_RATIO_PCT, 3)}% 口径反推｜取数 ${meta.fetchedAt.slice(-8, -3)}`,
    }),
  };
}

function nowStamp() {
  return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

function minutesOf(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function previousWeekdayYmd(ymd) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  do {
    d.setUTCDate(d.getUTCDate() - 1);
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

async function main() {
  const args = parseArgs(process.argv);
  const todayYmd = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(/-/g, '');
  const target = args.date || todayYmd;

  if (args.date) {
    let series = await buildSeries(target);
    if (!series.some((row) => row.date === target)) {
      if (!args.wait) {
        throw new Error(`${ymdToIso(target)} 数据尚未发布（上交所/深交所任一未更新）`);
      }
      const deadlineMin = args.deadline ? minutesOf(args.deadline) : 11 * 60;
      process.stdout.write(`[${nowStamp()}] ${ymdToIso(target)} 数据未发布，等待中…\n`);
      for (;;) {
        await new Promise((r) => setTimeout(r, 120000));
        const now = new Date();
        const bj = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
        if (bj.getHours() * 60 + bj.getMinutes() >= deadlineMin) break;
        series = await buildSeries(target);
        if (series.some((row) => row.date === target)) break;
        process.stdout.write(`[${nowStamp()}] 仍未发布，继续等待…\n`);
      }
      if (!series.some((row) => row.date === target)) {
        throw new Error(`${ymdToIso(target)} 到 ${args.deadline || '11:00'} 仍未发布`);
      }
    }
    return send({ args, series, target });
  }

  if (args.latest) {
    let series = await buildSeries(todayYmd);
    const expected = previousWeekdayYmd(todayYmd);
    if (!series.some((row) => row.date === expected) && args.wait) {
      const deadlineMin = args.deadline ? minutesOf(args.deadline) : 10 * 60;
      process.stdout.write(`[${nowStamp()}] 最新只到 ${series[series.length - 1].date}，等 ${ymdToIso(expected)} 发布…\n`);
      for (;;) {
        await new Promise((r) => setTimeout(r, 120000));
        const now = new Date();
        const bj = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
        if (bj.getHours() * 60 + bj.getMinutes() >= deadlineMin) break;
        series = await buildSeries(todayYmd);
        if (series.some((row) => row.date === expected)) break;
        process.stdout.write(`[${nowStamp()}] ${ymdToIso(expected)} 仍未发布，继续等待…\n`);
      }
    }
    return send({ args, series, target: series[series.length - 1].date });
  }

  // 测试模式：用最新一组已发布数据
  const series = await buildSeries(todayYmd);
  const latest = series[series.length - 1];
  await send({ args: { ...args, test: true }, series, target: latest.date });
}

async function send({ args, series, target }) {
  const analysis = analyze(series, target, args.test);

  // 硬闸门：两融余额单日环比极少超过 ±15%，超过一律判为数据残缺（历史事故：深市缺失被当 0）
  if (!args.test && analysis.pctChange !== null && Math.abs(analysis.pctChange) > 15) {
    throw new Error(
      `数据异常拦截：${ymdToIso(analysis.today.date)} 单日环比 ${analysis.pctChange.toFixed(2)}%，超过 ±15% 阈值，拒绝推送`,
    );
  }
  const report = buildReport(analysis, { label: args.test ? '测试推送' : '每日两融', test: args.test, fetchedAt: nowStamp() });

  const htmlFile = path.join(os.tmpdir(), `margin-report-${target}${args.test ? '-test' : ''}.html`);
  fs.writeFileSync(htmlFile, report.html, 'utf8');

  const summary = [
    `标题：${report.title}`,
    `数据日：${ymdToIso(analysis.today.date)}（对比 ${ymdToIso(analysis.prev.date)}）`,
    `融资余额：${fmt(analysis.today.rz)} 亿（${fmtSigned(analysis.dRz)}）`,
    `两融余额：${fmt(analysis.today.total)} 亿（${fmtSigned(analysis.dTotal)}，${fmtSigned(analysis.pctChange)}%）`,
    `前值：${ymdToIso(analysis.prev.date)} ${fmt(analysis.prev.total)} 亿`,
    `占比：${fmt(analysis.curRatio, 3)}%（支撑 2.5% / 2.3%）`,
    `HTML：${htmlFile}`,
  ].join('\n');

  if (args.dryRun) {
    process.stdout.write(`${summary}\n（dry-run，未发送、未落盘）\n`);
    return;
  }

  const state = readState();
  state.pushed = state.pushed || {};

  // 云端 gate：数据日不比上次推送的新就直接退出，不取数落盘也不推送
  if (args.ifNew && !args.test && state.last_pushed_date && target <= state.last_pushed_date) {
    process.stdout.write(`SKIP：最新数据日 ${ymdToIso(target)} 不新于已推送的 ${state.last_pushed_date}，本轮无需更新。\n`);
    return;
  }

  // 数据归档：即使当天已推过，也刷新 latest.json，保证线上数据是最新的。
  // 测试模式的占比基准是当日（预览用），不能写进线上数据，否则口径失真。
  const latest = args.test ? null : writeLatest(analysis, series, { fetchedAt: nowStamp() });

  if (args.dataOnly) {
    process.stdout.write(`${summary}\n（data-only，只落盘未推送）\n数据：${LATEST_FILE}（${latest.date}）\n`);
    return;
  }

  if (!args.test && state.pushed[target]) {
    process.stdout.write(`${summary}\n已推送过 ${ymdToIso(target)}，跳过重复推送（数据已刷新）。\n`);
    return;
  }

  const result = await deliver(report.title, report.html);

  if (!args.test) {
    state.pushed[target] = { title: report.title, sentAt: nowStamp(), via: result.via };
    state.last_pushed_date = target;
    // 只留最近 40 条，避免状态文件无限增长
    const keys = Object.keys(state.pushed).sort();
    while (keys.length > 40) delete state.pushed[keys.shift()];
    writeState(state);
  }

  const tail = latest ? `\n数据：${LATEST_FILE}（${latest.date}）` : '';
  process.stdout.write(`${summary}\n推送：code=${result.code} via=${result.via} msg=${result.msg || ''}${tail}\n`);
}

main().catch((err) => {
  const cause = err?.cause ? ` (${err.cause.code || err.cause.message || err.cause})` : '';
  process.stderr.write(`失败：${err.message}${cause}\n`);
  process.exitCode = 1;
});
