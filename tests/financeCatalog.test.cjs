const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const defaults = require('../assets/site-defaults.js');
const read = file => readFileSync(resolve(__dirname, '..', file), 'utf8');

test('archived and combined cards stay hidden with stale custom entries', async () => {
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, { value:'', dataset:{}, addEventListener(){}, setAttribute(){} });
    return nodes.get(id);
  }
  const views = [];
  const document = {documentElement:node('root'), addEventListener(){}, getElementById:node, querySelector:node};
  const window = {ToolSiteDefaults:defaults, ToolSiteCards:{render(_, cards){views.push(cards);}}, addEventListener(){}};
  const items = [
    ...defaults.items.filter(x => x.id !== 'marketPulseHistory').map(x => ({...x, visible:true})),
    {id:'indexTurn', url:'/bianpan'},
    {id:'oldAlert', url:'/tools/index-turn/alert.html'},
    {id:'custom',url:'https://1.688680.xyz/dual-etf/'},
    {id:'unrelated',url:'/other-tool/'},
    {id:'trial',url:'/tools/sector-rotation/#forward-trial'},
  ];
  const fetch = async () => ({ok:true, json:async () => ({items})});
  await vm.runInNewContext(read('assets/site-home.js'), {document,window,URL,URLSearchParams,
    fetch, AbortSignal,location:new URL('https://1.688680.xyz/')});
  assert.equal(views.length,2);
  for (const cards of views) {
    const ids = new Set(cards.map(x => x.id));
    for (const id of ['gjd','marketPulse','notes','grid','investment','opticalCycle','sectorRotation','taoding']) assert.ok(ids.has(id),id);
    for (const id of ['industryHeat','aiPullback','indexTurn','oldAlert','custom','trial','cycleMirror','marketOpinions']) assert.ok(!ids.has(id),id);
  }
  assert.ok(views[1].some(x=>x.id==='unrelated'));
});

test('retired index turn cannot refresh or send, while escape stays linked', async () => {
  const html = read('apps/top-radar/index.html');
  assert.doesNotMatch(html,/wide-index|bianpan|宽基变盘/);
  assert.ok(html.includes('href="/taoding/escape"'));
  assert.ok(!defaults.items.some(x => x.id === 'indexTurn'));
  const {routes, crons} = JSON.parse(read('vercel.json'));
  assert.ok(!crons.some(c => c.path.includes('index-turn')));
  for (const path of ['/bianpan','/bianpan/alert','/tools/index-turn/index.html','/api/index-turn','/api/index-turn/cron','/api/index-turn/receipt']) {
    assert.equal(routes.find(r => r.src && new RegExp(r.src).test(path))?.status,410,path);
  }
  const handler = require('../api/investment-market.js');
  for (const method of ['GET','POST']) {
    const res = {setHeader(){},end(){}};
    await handler({method,query:{view:'index-turn',scheduled:'1'}}, res);
    assert.equal(res.statusCode,410);
  }
});

test('333 defaults to the chart and keeps the ETF panel without loading retired sections', () => {
  const html = read('tools/investment-theory/index.html');
  assert.match(html,/id="tab-technical-crowding" hidden/);
  assert.match(html,/id="tab-technical-chart"[^>]+aria-selected="true"/);
  assert.match(html,/id="technical-flow"/);
  const js = read('tools/investment-theory/app.mjs');
  assert.doesNotMatch(js,/void refresh(?:Crowding|Valuations)\(/);
  assert.match(js,/panel === 'technical-flow'\) void refreshEtfFlow/);
});
