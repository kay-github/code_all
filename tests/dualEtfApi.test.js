const test = require('node:test');
const assert = require('node:assert/strict');
const { scryptSync }=require('node:crypto');
const password='Dual-ETF-local-only-test';
const salt='00112233445566778899aabbccddeeff';
process.env.SITE_SESSION_SECRET='dual-etf-test-only-session-key-long-enough';
process.env.SITE_ADMIN_PASSWORD_HASH='scrypt:32768:'+salt+':'+scryptSync(password,salt,32,{N:32768,maxmem:64*1024*1024}).toString('hex');
process.env.MONITOR_SECRET='local-test-monitor';
const db=new Map();
let serial=0;
const blob=require.resolve('../lib/gridStore');
require(blob);
require.cache[blob].exports={
  read:async k=>db.has(k)?structuredClone(db.get(k)):null,
  write:async(k,v,e)=>{if((db.get(k)?.etag??null)!==e)throw Object.assign(Error('conflict'),{code:'conflict'});db.set(k,{value:structuredClone(v),etag:String(++serial)});},
  isConflict:e=>e.code==='conflict',
};
const sent=[];
const push=require('../lib/pushplus');
push.sendPushplus=async message=>{sent.push(message); return {ok:true,serial:'only-test'};};
const api=require('../lib/dualEtfApi');
const login=require('../api/site/auth');
function req(query,method='GET',body,headers={},handler=api) {
  return new Promise(resolve=>{
    const r={headers:{host:'localhost:8080',origin:'http://localhost:8080','content-type':'application/json',...headers},method,query,body};
    const res={headers:{},setHeader(k,v){this.headers[k]=v;},end(payload){resolve({status:this.statusCode,headers:this.headers,body:payload?JSON.parse(payload):null});}};
    void handler(r,res);
  });
}
test('real admin authorization, settings version, paper order receipt, private access and reminder de-duplication',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-09T10:00:00Z')});
  assert.equal((await req({op:'admin'})).status,401);
  const session=await req({},'POST',{password},{},login);
  assert.equal(session.status,200);
  const headers={cookie:session.headers['Set-Cookie'].split(';')[0],'x-csrf-token':session.body.csrf};
  const authenticated=await req({op:'admin'},'GET',null,headers);
  assert.equal(authenticated.status,200);
  const current=authenticated.body;
  assert.equal(current.config.mainNotify,true);
  assert.equal(current.config.shadowNotify,false);
  assert.deepEqual(current.config.holdings,{});
  assert.equal((await req({op:'save'},'POST',{revision:0,config:current.config},{cookie:headers.cookie})).status,403);
  assert.equal((await req({op:'save'},'POST',{revision:0,config:{...current.config,target:'anchor'}},headers)).status,409);
  const saved=await req({op:'save'},'POST',{revision:0,config:{...current.config,target:'anchor',holdings:{159915:100},shadowNotify:true},reset:true},headers);
  assert.equal(saved.status,200);
  assert.equal(saved.body.portfolioVersion,2);
  assert.equal(saved.body.revision,1);
  assert.equal(saved.body.config.holdings["159915"],100);
  assert.equal(saved.body.config.shadowNotify,false);
  const day=saved.body.config.started;
  const tomorrow=new Date(Date.parse(day)+86400000).toISOString().slice(0,10);
  const d={release:'dual-etf-v1', dataDate:day, hash:'1'.repeat(64), portfolioVersion:2,openingDate:'',
    public:{dataDate:day,state:'current',computed:new Date().toISOString()},
    sessions:[day],actual:{portfolioVersion:2,positions:{"159915":100},cash:1000000,recordIds:[]},
    events:[{date:day,due:tomorrow,branch:'main',title:'主策略 · 清仓',reason:'fixture',orders:[{code:'159915',qty:100,name:'创业板ETF',action:'清仓'}]}]};
  process.env.MONITOR_SECRET='local-test-monitor';
  const h={authorization:'Bearer local-test-monitor'};
  // A synthetic past report permits deterministic after-close publication in any timezone.
  const last=new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
  d.dataDate=last; d.events[0].date=last;
  // The production event guard skips events prior to the actual portfolio activation day.
  const cold=await req({op:'job'},'POST',{revision:1,report:d,market:{}},h);
  assert.equal(cold.status,200);
  assert.equal(sent.length,0);
  const r=await req({op:'record'},'POST',{revision:1,id:'dual-record-1',record:{date:day,side:'sell',code:'159915',qty:100,price:2,fee:5}},headers);
  assert.equal(r.status,200);
  assert.equal(r.body.records.length,1);
  assert.deepEqual(r.body.ledger,{cash:1000195,positions:{}});
  const repeated=await req({op:'record'},'POST',{revision:1,id:'dual-record-1',record:{}},headers);
  assert.equal(repeated.body.records.length,1);
  assert.equal((await req({op:'status'})).body.records,undefined);
  const test1=await req({op:'test'},'POST',{id:'dual-notify-test'},headers);
  const test2=await req({op:'test'},'POST',{id:'dual-notify-test'},headers);
  assert.equal(test1.body.result,'accepted');
  assert.equal(test2.body.result,'duplicate');
  assert.equal(sent.length,1);
  assert.match(sent[0].title,/演练/);
});
