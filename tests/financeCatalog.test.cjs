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
    for (const id of ['industryHeat','aiPullback','indexTurn','custom','trial','cycleMirror','marketOpinions']) assert.ok(!ids.has(id),id);
  }
  assert.ok(views[1].some(x=>x.id==='unrelated'));
});

test('radar loads wide index only when opened and stops polling on close', () => {
  const html = read('apps/top-radar/index.html');
  const script = html.match(/<script>\s*(const wideIndex[\s\S]*?)<\/script>/)[1];
  const frame = {dataset:{src:'/bianpan'},removeAttribute(k){delete this[k];}};
  const details = {querySelector:()=>frame, addEventListener(k,handler){this[k]=handler;}};
  vm.runInNewContext(script,{document:{getElementById:()=>details},location:{hash:''}});
  assert.equal(frame.src,undefined);
  details.open=true;
  details.toggle();
  assert.equal(frame.src,'/bianpan');
  details.open=false;
  details.toggle();
  assert.equal(frame.src,undefined);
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
