const test=require('node:test');
const assert=require('node:assert/strict');
const handler=require('../api/site/config');
const routes=require('../vercel.json').routes;
const host='1.688680.xyz';
async function send(method,headers={}){
 const response={headers:{},setHeader(k,v){this.headers[k]=v},end(v){this.data=v}};
 await handler({method,query:{study:'1'},headers:{host,origin:'https://'+host,...headers}},response);
 return response;
}
test('private path on main host only, not linked from defaults',()=>{
 const route=routes.find(r=>r.dest==='/tools/sk/index.html');
 assert.equal(route.has[0].value,host);
 assert.ok(new RegExp(route.src).test('/sk'));
 assert.ok(routes.indexOf(route)<routes.findIndex(r=>r.handle==='filesystem'));
 assert.ok(!require('../assets/site-defaults').items.some(i=>i.url.endsWith('/sk')));
});
test('never fetch pack for unsigned, cross-origin or wrong-domain requests',async()=>{
 const orig=global.fetch;let called=0;
 global.fetch=()=>{called++;throw Error('unreachable')};
 try{
 for(const [method,headers,expected] of [['GET',{},405],['POST',{},401],['POST',{'x-study-proof':'0'.repeat(64)},401],['POST',{origin:'https://other.test'},403],['POST',{host:'b.688680.xyz'},403]]){
  const result=await send(method,headers);
  assert.equal(result.statusCode,expected);
  assert.match(result.headers['Cache-Control'],/no-store/);
 }
 assert.equal(called,0);
 }finally{global.fetch=orig}
});
