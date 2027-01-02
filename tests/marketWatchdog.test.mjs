import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  closures, JOBS, dispatchHold, etfModel, etfStageDate, etfGapNote, verifiedEtfDate, beijing, classify, completedThrough, intradayWindow, jobTiming, marketExpected, previousWorkday, shiftDay,
} from '../scripts/market-watchdog.mjs';

test('重复补跑只对近期失败退避，强制补跑可越过冷却，运行中不重复触发', () => {
  const last = { status: 'completed', conclusion: 'failure', updated_at: '2026-12-25T08:00:00Z' };
  const now = Date.parse('2026-12-25T09:00:00Z');
  assert.equal(dispatchHold(last, now), 'recent-failure');
  assert.equal(dispatchHold(last, now, true), null);
  assert.equal(dispatchHold(last, now + 3600000), null);
  assert.equal(dispatchHold({...last, status: 'in_progress'}, now, true), 'already-running');
  assert.equal(dispatchHold({...last, conclusion: 'success'}, now), null);
  assert.equal(dispatchHold(null, now), null);
});

// 所有时间点都写 UTC，注释标出对应北京时间，避免测试跟着机器时区漂移。

test('收盘完成线 15:15：之前算上一交易日，之后算当天', () => {
  // 北京 2026-12-03 14:00
  assert.equal(completedThrough(new Date('2026-12-03T06:00:00Z')), '2026-12-02');
  // 北京 2026-12-03 15:20
  assert.equal(completedThrough(new Date('2026-12-03T07:20:00Z')), '2026-12-03');
  // 北京 2026-12-03 23:59
  assert.equal(completedThrough(new Date('2026-12-03T15:59:00Z')), '2026-12-03');
});

test('收盘完成线跨周末：周六也算周五已完成', () => {
  // 北京 2026-12-05 10:00（周六）
  assert.equal(completedThrough(new Date('2026-12-05T02:00:00Z')), '2026-12-04');
});

test('previousWorkday 跳过周末但保留工作日', () => {
  assert.equal(previousWorkday('2026-12-03'), '2026-12-03');
  assert.equal(previousWorkday('2026-12-06'), '2026-12-04'); // 周日 → 周五
  assert.equal(previousWorkday('2026-12-07'), '2026-12-07'); // 周一
});

test('周一盘前应更新日是上周五', () => {
  // 北京 2026-12-07 08:05（周一）
  assert.equal(marketExpected(new Date('2026-12-07T00:05:00Z')), '2026-12-04');
});

test('classify：已是最新优先于时间窗', () => {
  const now = new Date('2026-12-03T10:00:00Z'); // 北京 18:00
  assert.equal(classify({ expected: '2026-12-03', asOf: '2026-12-03', ready: '21:00', now }), 'current');
});

test('classify：落后但没到可期待时间 → pending_source', () => {
  const now = new Date('2026-12-03T10:00:00Z'); // 北京 18:00
  assert.equal(classify({ expected: '2026-12-03', asOf: '2026-12-02', ready: '22:30', now }), 'pending_source');
});

test('classify：落后且已过可期待时间 → stale', () => {
  const now = new Date('2026-12-03T14:40:00Z'); // 北京 22:40
  assert.equal(classify({ expected: '2026-12-03', asOf: '2026-12-02', ready: '22:30', now }), 'stale');
});

test('classify：次日早间仍能捕获昨天没更新的任务', () => {
  // 北京 2026-12-04 08:05，expected 落到 12-03，ready 15:45 早已过期
  const now = new Date('2026-12-04T00:05:00Z');
  const expected = marketExpected(now);
  assert.equal(expected, '2026-12-03');
  assert.equal(classify({ expected, asOf: '2026-12-02', ready: '15:45', now }), 'stale');
});

test('classify：缺数据日 → missing，不误判成落后', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  assert.equal(classify({ expected: '2026-12-03', asOf: null, ready: '15:45', now }), 'missing');
});

test('classify：force 可越过时间窗，用于手动补跑', () => {
  const now = new Date('2026-12-03T02:00:00Z'); // 北京 10:00
  assert.equal(classify({ expected: '2026-12-03', asOf: '2026-12-02', ready: '22:30', now, force: true }), 'stale');
});

test('beijing 与 shiftDay 的日期算术', () => {
  assert.equal(shiftDay('2026-12-03', -1), '2026-12-02');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  // 北京 2026-12-03 19:17
  const { day, time, hour } = beijing(new Date('2026-12-03T11:17:00Z'));
  assert.equal(day, '2026-12-03');
  assert.equal(time, '19:17');
  assert.equal(hour, 19);
});

test('T+1 正式份额按自然日到期，周六早上检查周五份额', () => {
  const before = new Date('2026-12-05T00:35:00Z');
  const after = new Date('2026-12-05T02:42:00Z');
  const timing = jobTiming({ previousSession: true }, before);
  assert.deepEqual(timing, { expected: '2026-12-04', readyOn: '2026-12-05' });
  const row = { ...timing, asOf: '2026-12-03', ready: '10:40' };
  assert.equal(classify({ ...row, now: before }), 'pending_source');
  assert.equal(classify({ ...row, now: after }), 'stale');
});

test('盘中留档只能在交易日下午的补采窗口触发', () => {
  const friday = new Date('2026-12-04T06:20:00Z');
  assert.equal(intradayWindow(friday), true);
  assert.equal(jobTiming({ intraday: true }, friday).expected, '2026-12-04');
  assert.equal(intradayWindow(new Date('2026-12-04T07:01:00Z')), false);
  assert.equal(intradayWindow(new Date('2026-12-05T06:20:00Z')), false);
});

test('估值等待下一自然日发布，仍核对最近一个完整收盘日', () => {
  const now = new Date('2026-12-04T13:00:00Z');
  const timing = jobTiming({ nextMorning: true }, now);
  assert.deepEqual(timing, { expected: '2026-12-04', readyOn: '2026-12-05' });
  assert.equal(classify({ ...timing, asOf: '2026-12-03', ready: '08:20', now }), 'pending_source');
});

test('逃顶和逃命顶分别核对全部指数、板块、信号与日期，共用补跑任务', () => {
  const radar = JOBS.find(j => j.key === 'top-radar');
  const escape = JOBS.find(j => j.key === 'top-radar-escape');
  assert.equal(escape.workflow, radar.workflow);
  for (const job of [radar, escape]) {
    const refKey = job === radar ? 'escape_references' : 'references';
    const row = id => ({id, as_of:'2026-12-04', state:'idle', tier:0, status:'ok', escape_state:'idle'});
    const data = {
      [refKey]: ['399006','000688'].map(row),
      sectors: ['optical','semi_equip','litho_cn','storage','ai_edge','food_beverage','robotics','cybersecurity'].map(row),
    };
    assert.equal(job.pick(data), '2026-12-04');
    data.sectors[0].as_of = '2026-12-03';
    assert.equal(job.pick(data), '2026-12-03');
    assert.equal(job.pick({...data, [refKey]:[row('399006')]}), null);
    for (const {id} of data.sectors) {
      assert.equal(job.pick({...data, sectors:data.sectors.filter(s => s.id !== id)}), null, id);
    }
    data.sectors[0][job === radar ? 'escape_state' : 'state'] = null;
    assert.equal(job.pick(data), null);
  }
});

test('ETF 回执的模型日与份额日必须一致', () => {
  const business_date = '2026-12-11';
  assert.equal(verifiedEtfDate({business_date,response_date:business_date,response_version:'1.0',pulse5_date:business_date,position_date:business_date,position_version:etfModel.version}),business_date);
  assert.equal(verifiedEtfDate({business_date,position_date:business_date}),null);
  assert.equal(verifiedEtfDate({business_date,position_date:business_date,position_version:'1.1'}),null);
  assert.equal(verifiedEtfDate({business_date,position_date:'2026-12-10'}),null);
  assert.equal(verifiedEtfDate({business_date}),null);
  assert.equal(verifiedEtfDate(undefined),null);
});

test('国家队 ETF 巡检与真实模型、回执、三档结构一致', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = async name => JSON.parse(await readFile(new URL('../'+name,import.meta.url),'utf8'));
  const { version, multiple, comparisons } = await read('apps/national-team-etf/config/position.json');
  assert.deepEqual(etfModel,{version,multiple,comparisons});
  const receipt=await read('tools/national-team-etf/data/release.json');
  // The final snapshot names its exchange totals latest. The provisional one uses official.
  const {business_date,position,response,latest:official}=await read('tools/national-team-etf/data/latest.json');
  assert.equal(official.date, business_date);
  assert.equal(official.complete, true);
  assert.deepEqual(receipt.pulse5_gaps, position.pulse5.gaps);
  assert.equal(receipt.business_date, business_date);
  const complete = position.pulse5?.complete && position.pulse5.date === business_date;
  assert.equal(receipt.pulse5_date, complete ? business_date : null);
  assert.equal(verifiedEtfDate(receipt), complete ? business_date : null);
  assert.equal(etfStageDate({business_date,official,position,response}), complete ? business_date : null);

  // An incomplete session has daily P&L but no augmented ledger. Verify the
  // published daily fields separately; exercise full intraday checks on a fixture.
  const dailyRows = [position, ...comparisons.map(k => position.comparisons[k.toFixed(1)])];
  dailyRows.forEach((row, i) => {
    assert.equal(row.rule.multiple, [multiple, ...comparisons][i]);
    assert.equal(row.date, business_date);
    assert.ok(Number.isFinite(row.retained_units));
    assert.ok(row.groups.retained.length);
    assert.ok(Number.isFinite((row.valuation ?? row.ledger.at(-1)).daily.pnl));
  });
  const tier = k => ({
    version, complete:true, date:business_date, rule:{multiple:k},
    retained_units:1, augmented_units:2, groups:{retained:['sample']},
    ledger:[{date:business_date, daily:{pnl:1}, augmented:{pnl:2}}],
  });
  const close = {business_date, official:{complete:true}, response, position:{
    ...tier(multiple), pulse5:{date:business_date,complete:true},
    comparisons:Object.fromEntries(comparisons.map(k => [k.toFixed(1),tier(k)])),
  }};
  const validReceipt = {...receipt, pulse5_date:business_date};
  assert.equal(verifiedEtfDate(validReceipt),business_date);
  assert.equal(verifiedEtfDate({...validReceipt,pulse5_date:null}),null);
  assert.equal(etfStageDate({...close,position:{...close.position,pulse5:null}}),null);
  assert.equal(verifiedEtfDate({...validReceipt,response_date:'2000-01-01'}),null);
  assert.equal(etfStageDate({...close,response:null}),null);
  assert.equal(etfStageDate(close),business_date);
  const noBook=structuredClone(close);
  delete noBook.position.comparisons['1.5'].ledger;
  assert.equal(etfStageDate(noBook),null);
  close.position.pulse5.date='2000-01-01';
  assert.equal(etfStageDate(close),null);
  close.position.pulse5.date=business_date;
  close.position.comparisons['2.0'].date='2000-01-01';
  assert.equal(etfStageDate(close),null);
  const live={business_date,freshness:'fresh',position_signal:{position_version:version,date:business_date,pulse5:{date:business_date,complete:true},
    multiple,complete:true,all_hits:[],comparisons:{'1.5':{multiple:1.5,all_hits:[]},'2.0':{multiple:2,all_hits:[]}}}};
  assert.equal(etfStageDate(live,true),business_date);
  delete live.position_signal.comparisons['1.5'];
  assert.equal(etfStageDate(live,true),null);
  assert.equal(etfStageDate({business_date},true),null);
});

test('每日任务（美股QDII额度）按当天到期，10:30 后缺当日快照才算落后', () => {
  // 北京 2026-12-05 08:35（周六）—— 每日任务含周末，期望当天快照
  const morning = new Date('2026-12-05T00:35:00Z');
  const timing = jobTiming({ daily: true }, morning);
  assert.deepEqual(timing, { expected: '2026-12-05', readyOn: '2026-12-05' });
  const row = { ...timing, asOf: '2026-12-04', ready: '10:30' };
  assert.equal(classify({ ...row, now: morning }), 'pending_source');
  // 北京 2026-12-05 10:42 仍缺当天快照 → stale，交给补跑叫醒
  assert.equal(classify({ ...row, now: new Date('2026-12-05T02:42:00Z') }), 'stale');
  // 当天快照已发布 → current
  assert.equal(classify({ ...row, asOf: '2026-12-05', now: morning }), 'current');
});

test('美股QDII额度已纳入看门狗，并识别部分抓取失败', () => {
  const job = JOBS.find(item => item.key === 'qdii-quota');
  assert.ok(job, 'JOBS 缺少 qdii-quota');
  assert.equal(job.label, '美股QDII额度');
  assert.equal(job.daily, true);
  assert.equal(job.workflow, 'qdii-quota-daily.yml');
  assert.equal(job.url, '/tools/qdii-quota/data/latest.json');
  assert.equal(job.pick({ meta: { date: '2026-12-16' } }), '2026-12-16');
  assert.equal(job.failedStatus({ meta: { status: 'ok' } }), null);
  assert.match(job.failedStatus({ meta: { status: 'partial', failed_codes: ['016452'] } }), /016452/);
});

test('ETF 缺档提示列出历史缺日，不能把正式版日期当作缺日', () => {
  const receipt = {business_date:'2026-12-25'};
  assert.doesNotMatch(etfGapNote(receipt), /12-25/);
  assert.match(etfGapNote({...receipt,pulse5_gaps:['2026-12-22','2026-12-24']}), /12-22、2026-12-24/);
});

test('ETF 盘中按两个窗口检查公开脉冲和仓库留档', () => {
  const job = JOBS.find(x => x.key === 'national-team-intraday');
  assert.match(job.url, /pulse5.json$/);
  const first = new Date('2026-12-28T06:20:00Z');
  const second = new Date('2026-12-28T06:37:00Z');
  const pulse = {date:'2026-12-28',through:'14:15',coverage:15,complete:true,version:etfModel.version};
  assert.equal(job.pick(pulse,first),pulse.date);
  assert.equal(job.pick(pulse,second),null);
  assert.equal(job.pick({...pulse,coverage:14},first),null);
  assert.equal(job.pick({...pulse,through:'14:35'},second),pulse.date);
  assert.equal(job.pick({position_signal:{pulse5:pulse}},first),null);
});

test('停用项不补跑，板块对照复用轮动调度，国家队四项保留', () => {
  const jobs = new Map(JOBS.map(j => [j.key, j]));
  for (const key of ['dual-etf', 'valuation-333', 'optical-cycle', 'industry-heat', 'mirror']) assert.ok(!jobs.has(key));
  for (const key of ['national-team', 'national-team-close', 'national-team-intraday', 'etf-market-flow']) {
    assert.ok(jobs.has(key));
  }
  assert.equal(jobs.get('sector-trial').workflow, jobs.get('sector-rotation').workflow);
});

test('全市场 ETF 10:42 才补缺，10:10 主任务完成后两轮均跳过', () => {
  const job = JOBS.find(j => j.key === 'etf-market-flow');
  const now = new Date('2026-12-31T10:42:00+08:00');
  const row = {...jobTiming(job, now), ready: job.ready, asOf: '2026-12-29'};
  assert.equal(row.expected, '2026-12-30');
  assert.equal(classify({...row,now:new Date(+now-1)}), 'pending_source');
  assert.equal(classify({...row,now}), 'stale');
  assert.equal(job.pick({status:'failed',trade_date:'20261230'}), null);
  const asOf = job.pick({status:'ok',trade_date:'20261230'});
  for (const time of [now, new Date('2026-12-31T11:35:00+08:00')]) {
    assert.equal(classify({...row,now:time,asOf}), 'current');
  }
});

test('全市场 ETF 两次巡检可重试上一轮失败，同一轮失败和在途任务仍防重', () => {
  const job = JOBS.find(j => j.key === 'etf-market-flow');
  const at = time => Date.parse('2026-12-31T'+time+':00+08:00');
  const failure = time => ({status:'completed',conclusion:'failure',
    created_at:new Date(at(time)).toISOString(),updated_at:new Date(at(time)+60000).toISOString()});
  const hold = (last, time) => dispatchHold(last,at(time),false,job);
  assert.equal(hold(failure('10:11'),'10:42'), null);
  assert.equal(hold(failure('10:43'),'11:34'), 'recent-failure');
  assert.equal(hold(failure('10:43'),'11:35'), null);
  assert.equal(hold(failure('11:36'),'11:41'), 'recent-failure');
  assert.equal(hold({status:'in_progress'},'11:35'), 'already-running');
  assert.equal(hold({status:'queued'},'10:42'), 'already-running');
  assert.equal(dispatchHold(failure('10:43'),at('11:35')), 'recent-failure');
});

test('巡检保留补跑，不再调用推送接口', () => {
  const script = readFileSync(new URL('../scripts/market-watchdog.mjs', import.meta.url),'utf8');
  assert.doesNotMatch(script, /pushplus|shouldNotify/i);
  assert.match(script,/workflow_dispatch/);
});

test('周五两融到周一午前再催，国家队正式份额仍按周六检查', () => {
  const weekend = new Date('2026-12-27T04:00:00Z');
  const monday = new Date('2026-12-28T03:30:00Z');
  const margin = JOBS.find(j => j.key === 'margin-daily');
  const meta = jobTiming(margin, weekend);
  assert.deepEqual(meta, {expected:'2026-12-25',readyOn:'2026-12-28'});
  const row = {...meta,asOf:'2026-12-24',ready:margin.ready};
  assert.equal(classify({...row,now:weekend}), 'pending_source');
  assert.equal(classify({...row,now:monday}), 'stale');
  assert.equal(jobTiming(JOBS.find(j => j.key === 'national-team'),weekend).readyOn,'2026-12-26');
});

test('2027 年交易所休市期间沿用最近收盘日', () => {
  assert.deepEqual([...closures], JSON.parse(readFileSync(new URL('../tools/trend-signals/data/exchange-closures.json', import.meta.url), 'utf8')));
  assert.equal(previousWorkday('2027-01-01'), '2026-12-31');
  assert.equal(previousWorkday('2027-02-14'), '2027-02-04');
  assert.equal(previousWorkday('2027-02-15'), '2027-02-15');
});
