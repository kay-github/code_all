const crypto = require('node:crypto');
const { SiteError } = require('./siteService');
const http = require('./siteHttp');
const store = require('./gridStore');
const { sendPushplus, escapeHtml } = require('./pushplus');

const KEY = 'strategies/dual-etf/v1/state.json';
const RELEASE = 'dual-etf-v1';
const ETFS = ['159915','588000','515880','515050','159819','159890','159869','515030','515790'];
const BASKET = ETFS.slice(2);
const PORTFOLIOS = {'sz399006':'159915','sh000688':'588000'};
const ACTIONS = ['买入','减仓','清仓'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const money = (x, max = 1e9) => Number.isFinite(x) && x >= 0 && x <= max;
function beijing() {
  const now = new Date(Date.now() + 8 * 3600000).toISOString();
  return { date: now.slice(0,10), time: now.slice(11,16) };
}
function fresh() {
  return {
    revision: 0, portfolioVersion: 1,
    config: {enabled: true, started: beijing().date, source:'sz399006', target:'basket',
      cash: 1000000, holdings: {}, annualVol:.20, maxWeight:1, commission:.0003, pauses:[],
      minCommission:5, slip:.0005, mainNotify:true, shadowNotify:false},
    records:[], archive:[], receipts:{}, report:null, market:{}, requested:null
  };
}
function error(status, code, message) { throw new SiteError(status, code, message); }
function machine(req) {
  const expected = process.env.MONITOR_SECRET || '';
  const supplied = req.headers.authorization || '';
  const a = Buffer.from('Bearer ' + expected);
  const b = Buffer.from(supplied);
  if (!expected || a.length !== b.length || !crypto.timingSafeEqual(a,b)) error(401,'job_auth','任务密钥无效');
}
async function admin(req, write) {
  http.adminHost(req);
  if (write) {
    http.sameOrigin(req);
    if (!req.headers['x-csrf-token']) error(403,'csrf','安全校验缺失');
  }
  await http.service().authenticate(http.token(req), write ? req.headers['x-csrf-token'] : undefined);
}
function enabledCodes(c) { return c.target === 'basket' ? BASKET : [PORTFOLIOS[c.source]]; }
function normalizeConfig(x, current, reset) {
  const c = {};
  for (const k of ['enabled','mainNotify']) {
    if (typeof x[k] !== 'boolean') error(400,'settings','开关参数无效');
    c[k] = x[k];
  }
  if (!Object.hasOwn(PORTFOLIOS,x.source) || !['anchor','basket'].includes(x.target)) error(400,'settings','信号或持仓组合无效');
  c.source = x.source; c.target = x.target; c.shadowNotify = false;
  c.started = reset ? beijing().date : current.started;
  c.pauses = reset ? [] : structuredClone(current.pauses || []);
  if (reset && !c.enabled || !reset && current.enabled && !c.enabled) {
    c.pauses.push({start:beijing().date,end:null});
  } else if (!reset && !current.enabled && c.enabled && c.pauses.length) {
    c.pauses.at(-1).end=beijing().date;
  }
  for (const [k,max] of Object.entries({cash:1e9,annualVol:1,maxWeight:1,commission:.03,minCommission:100,slip:.05})) {
    if (!money(x[k],max) || (['annualVol','maxWeight'].includes(k) && x[k]===0)) error(400,'settings','金额、波动率预算或交易成本无效');
    c[k] = x[k];
  }
  if (!x.holdings || Array.isArray(x.holdings) || typeof x.holdings!=='object') error(400,'settings','初始持仓无效');
  c.holdings = {};
  for (const [k,xq] of Object.entries(x.holdings)) {
    if (!enabledCodes(c).includes(k) || !Number.isSafeInteger(xq) || !money(xq,1e8)) error(400,'settings','证券代码或份额无效');
    if (xq) c.holdings[k]=xq;
  }
  if (!Object.keys(c.holdings).length && !c.cash) error(400,'settings','需填写可用现金或已有份额');
  const structural=['source','target','cash','holdings','annualVol','maxWeight','commission','minCommission','slip'];
  if (!reset && structural.some(k=>JSON.stringify(c[k])!==JSON.stringify(current[k]))) {
    error(409,'new_version','变更持仓组合、初始账本或成交参数需启用新版本');
  }
  return c;
}
function validDate(d) {
  return typeof d==='string' && DATE.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d;
}
function quantities(state) {
  // The worker's split-adjusted daily ledger is canonical. Add only entries
  // not yet represented in that worker revision.
  const freshReport=state.report?.actual?.portfolioVersion===state.portfolioVersion ? state.report.actual : null;
  const q={...(freshReport?.positions || state.config.holdings)};
  const cashBase = freshReport?.cash ?? state.config.cash;
  let cash=cashBase;
  const signed=new Set(freshReport?.recordIds || []);
  for (const r of state.records) if (!signed.has(r.id)) {
    q[r.code]=(q[r.code]||0)+(r.side==='buy'?r.qty:-r.qty);
    cash+=(r.side==='buy'?-1:1)*r.qty*r.price-r.fee;
  }
  return {q,cash};
}
function withinCalendar(s,d) {
  return Array.isArray(s.report?.sessions) && s.report.sessions.some(x=>x===d);
}
function recordOrder(s,x, id) {
  const n=beijing();
  if (!validDate(x.date) || x.date<s.config.started || x.date>n.date ||
      !withinCalendar(s,x.date) ||
      (x.date===n.date && n.time<'09:30') || !enabledCodes(s.config).includes(x.code) || !['buy','sell'].includes(x.side) ||
      !Number.isSafeInteger(x.qty) || x.qty<=0 || x.qty>1e8 || (x.side==='buy' && x.qty%100!==0) ||
      !money(x.price,10000) || x.price<=0 || !money(x.fee,1e6)) error(400,'record','成交日、代码、价格或份额无效');
  if (s.records.at(-1)?.date>x.date) error(409,'record_order','请按时间顺序录入');
  if (s.report?.actual?.asOf && x.date<s.report.actual.asOf) {
    // Replay validates historical entries in full; forbid additions across a
    // subsequent recorded position or a split that has already been applied.
    if (s.report.actual.splitDates?.some(d=>d>x.date)) error(409,'record_split','该日期之后发生过份额拆分，请从正确持仓重新启用执行账本');
  }
  const {q,cash}=quantities(s);
  if (x.side==='sell' && ((q[x.code]||0)<x.qty || ((q[x.code]||0)!==x.qty && x.qty%100!==0)))
    error(400,'record_qty','卖出超过持仓，或零股未一次卖出');
  if (x.side==='buy' && cash+1e-7<x.price*x.qty+x.fee) error(400,'record_cash','现金不足');
  return {id,code:x.code,side:x.side,qty:x.qty,price:x.price,fee:x.fee,date:x.date};
}
async function update(change) {
  for (let i=0;i<4;i++) {
    const r=await store.read(KEY);
    const s=r?.value || fresh();
    const result=change(s);
    if (result===false) return s;
    try { await store.write(KEY,s,r?.etag ?? null); return s; }
    catch(e) { if (!store.isConflict(e)) throw e; }
  }
  error(409,'version','数据正在更新，请刷新后再试');
}
function privateView(s) {
  const {q,cash}=quantities(s);
  const ledger={cash,positions:Object.fromEntries(Object.entries(q).filter(([,qty])=>qty>0))};
  return {release:RELEASE,revision:s.revision,portfolioVersion:s.portfolioVersion, config:s.config,records:s.records,ledger,
    history:s.archive.map(x=>({version:x.version,started:x.config.started,source:x.config.source,target:x.config.target})),
    report:s.report?.portfolioVersion===s.portfolioVersion ? s.report : null,
    requested:s.requested, receipts:Object.values(s.receipts).slice(-20).reverse()};
}
async function dispatchRefresh() {
  const token=process.env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) return false;
  try {
    const r=await fetch('https://api.github.com/repos/kay-github/code_all/actions/workflows/dual-etf.yml/dispatches',{
      method:'POST', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',
        Accept:'application/vnd.github+json','User-Agent':'code-all-dual-etf'},
      body:JSON.stringify({ref:'main'}),signal:AbortSignal.timeout(5000)});
    return r.status===204;
  } catch (_) { return false; }
}
async function notify(id,event) {
  let claim=false;
  await update(s=>{
    claim=false;
    if (s.receipts[id]) return false;
    if (!event.test && (event.version!==s.portfolioVersion || !s.config.enabled ||
        (event.branch!=='main' || !s.config.mainNotify))) return false;
    s.receipts[id]={id,state:'sending',at:new Date().toISOString()};
    claim=true;
  });
  if (!claim) return 'duplicate';
  let state='accepted';
  try {
    const html=event.test ? '<p>演练消息。用于核对双创 ETF 策略的后台、调度和微信推送。</p>'
      : '<p>'+escapeHtml(event.reason)+'</p><p>信号日 '+escapeHtml(event.date)+' · 拟执行 '+escapeHtml(event.due)+'</p><ul>'
        +event.orders.map(o=>'<li>'+escapeHtml(o.code+' '+o.name+' '+o.action+' '+o.qty+' 份')+'</li>').join('')+'</ul>';
    await sendPushplus({title:event.test?'双创ETF · 提醒链路演练':'双创ETF · '+event.title,
      content:html+'<p><a href="https://1.688680.xyz/dual-etf">查看策略台</a></p>', template:'html'});
  } catch(e) { state='uncertain'; }
  await update(s=>{ if (s.receipts[id]) s.receipts[id].state=state; else return false; });
  return state;
}
function payloadOk(body) {
  const p=body.report;
  const n=beijing();
  if (!p || p.release!==RELEASE || !validDate(p.dataDate) || p.dataDate>n.date ||
      (p.dataDate===n.date && n.time<'15:10') || !Number.isInteger(body.revision) ||
      !Number.isInteger(p.portfolioVersion) || !/^[a-f0-9]{64}$/.test(p.hash||'') ||
      !Array.isArray(p.sessions) || !Array.isArray(p.events) || p.events.length>2 ||
      !p.actual || !p.public) error(400,'job_payload','任务快照无效');
}
module.exports=async function dualEtfApi(req,res) {
  try {
    const op=req.query?.op || 'status';
    if (req.method==='GET' && op==='status') {
      const s=(await store.read(KEY))?.value || fresh();
      return http.sendJson(res,200,{release:RELEASE,data:s.report?.public || null,refreshing:Boolean(s.requested),enabled:s.config.enabled});
    }
    if (op==='job') {
      machine(req);
      if (req.method==='GET') {
        const s=(await store.read(KEY))?.value || fresh();
        return http.sendJson(res,200,{release:RELEASE,revision:s.revision,portfolioVersion:s.portfolioVersion,
          config:s.config,records:s.records,market:s.market,previous:s.report?.dataDate || null,requested:s.requested});
      }
      if (req.method==='POST') {
        const body=http.jsonBody(req, 2_000_000);
        if (body.test) {
          if (!/^[A-Za-z0-9_-]{6,80}$/.test(body.test)) error(400,'test','演练编号无效');
          const result=await notify('test-'+body.test,{test:true});
          return http.sendJson(res,result==='uncertain'?502:200,{release:RELEASE,result});
        }
        payloadOk(body);
        const s=await update(current=>{
          if (body.revision!==current.revision || body.report.portfolioVersion!==current.portfolioVersion)
            error(409,'stale_version','设置已变更，请按新设置重新运行');
          if (current.report?.dataDate>body.report.dataDate) error(409,'stale_data','数据已更新');
          if (current.report?.dataDate===body.report.dataDate && (current.report?.openingDate||'')>(body.report.openingDate||''))
            error(409,'stale_open','开盘记录已更新');
          if (current.report?.portfolioVersion===body.report.portfolioVersion &&
              current.report?.dataDate===body.report.dataDate &&
              current.report?.public?.computed>body.report.public.computed)
            error(409,'older_refresh','已有同一交易日的更新结果');
          current.report=body.report;
          current.market=body.market || {};
          current.requested=null;
        });
        const results=[];
        const n=beijing();
        for (const e of body.report.events) {
          const switchOn=e.branch==='main' && s.config.mainNotify;
          if (!s.config.enabled || !switchOn || e.date!==body.report.dataDate || e.date<s.config.started ||
              !validDate(e.due) || e.due<=e.date || n.date>e.due || (n.date===e.due && n.time>='09:30') ||
              !Array.isArray(e.orders) || !e.orders.length || e.orders.length>9 ||
              !e.orders.every(o=>ETFS.includes(o.code)&&ACTIONS.includes(o.action)&&Number.isSafeInteger(o.qty)&&o.qty>0)) continue;
          const id=[s.portfolioVersion,s.config.source,s.config.target,e.branch,e.date,e.title].join('/');
          results.push(await notify(id,{...e,version:s.portfolioVersion}));
        }
        return http.sendJson(res,200,{release:RELEASE,dataDate:body.report.dataDate,hash:body.report.hash,alerts:results});
      }
    }
    if (req.method==='GET' && op==='admin') {
      await admin(req,false);
      return http.sendJson(res,200,privateView((await store.read(KEY))?.value || fresh()));
    }
    if (req.method==='POST' && ['save','record','refresh','test'].includes(op)) {
      await admin(req,true);
      const body=http.jsonBody(req);
      if (op==='test') {
        if (!/^[a-zA-Z0-9_-]{8,80}$/.test(body.id||'')) error(400,'test','演练编号无效');
        const result=await notify('test-'+body.id,{test:true});
        return http.sendJson(res,result==='uncertain'?502:200,{result});
      }
      const s=await update(state=>{
        if (op==='refresh') { state.requested=new Date().toISOString(); return; }
        if (op==='record' && state.records.some(r=>r.id===body.id)) return false;
        if (body.revision!==state.revision) error(409,'version','版本已变化，请刷新后再保存');
        if (op==='save') {
          const reset=body.reset===true;
          const cfg=normalizeConfig(body.config||{},state.config,reset);
          if (reset) {
            state.archive.push({version:state.portfolioVersion,config:state.config,records:state.records});
            state.portfolioVersion++;
            state.records=[];
          }
          state.config=cfg;
        } else {
          if (!/^[A-Za-z0-9_-]{8,80}$/.test(body.id||'')) error(400,'record','成交编号无效');
          state.records.push(recordOrder(state,body.record||{},body.id));
        }
        state.revision++;
        state.requested=new Date().toISOString();
      });
      const dispatched=op==='refresh' ? await dispatchRefresh() : false;
      return http.sendJson(res,200,{...privateView(s),dispatched});
    }
    return http.sendJson(res,404,{error:'请求入口无效'});
  } catch(e) { return http.handleError(res,e); }
};
module.exports.release = RELEASE;
