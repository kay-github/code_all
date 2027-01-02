const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');
const html = read('index.html');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);

test('首页不依赖外部资源，脚本和样式与生产安全策略匹配', () => {
  const {html:expected, config} = require('../scripts/build-home.cjs')();
  assert.ok(html === expected && config === read('vercel.json'), '请运行 npm run build:home');
  assert.doesNotMatch(html, /<script src=|<link rel="stylesheet"/);
  const {routes} = JSON.parse(config);
  const headers = url => routes.find(r => r.continue && new RegExp(r.src).test(url)).headers;
  assert.equal(headers('/admin')['Cache-Control'], 'no-store');
  assert.equal(headers('/')['Cache-Control'], 'public, max-age=300');
  const csp = headers('/')['Content-Security-Policy'];
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.equal(scripts.length, 2);
  for (const text of [...scripts, html.match(/<style>([\s\S]*?)<\/style>/)[1]]) {
    assert.ok(csp.includes(createHash('sha256').update(text).digest('base64')));
  }
});

test('云端失败时立即展示默认入口，短期内不重复请求，仍能搜索和换主题', async () => {
  const storage = new Map();
  let requests = 0;
  for (let i=0; i<2; i++) {
    const elements = {};
    function element() {
      return {dataset:{}, value:'', events:{}, children:[], setAttribute(){},
        append(...args){ this.children.push(...args); },
        replaceChildren(...args){ this.children=args; },
        addEventListener(key, cb){this.events[key]=cb;}};
    }
    const node = id => elements[id] ??= element();
    const document = {...element(), documentElement:element(), createElement:element, dispatchEvent(){},
      querySelector:node, getElementById:node};
    const sessionStorage={getItem:k=>storage.get(k), setItem:(k,v)=>storage.set(k,v)};
    const context = vm.createContext({document, location:new URL('https://1.688680.xyz/'),
      URL, URLSearchParams, AbortSignal, Event, sessionStorage, matchMedia:element,
      fetch:async()=>{requests++; return {ok:false,status:503};},addEventListener(){}});
    context.window=context;
    for(const src of scripts) await vm.runInContext(src,context);
    assert.equal(node('tool-count').textContent, '14 个');
    assert.ok(node('tools').children.length > 0);
    node('tool-search').value='国家队';
    node('tool-search').events.input();
    assert.equal(node('tool-count').textContent,'1 个匹配');
    node('theme-toggle').events.click();
    assert.equal(document.documentElement.dataset.siteTheme,'dark');
  }
  assert.equal(requests,1);
});
