const test=require('node:test');
const assert=require('node:assert/strict');
const handler=require('../api/site/config');
const routes=require('../vercel.json').routes;
const host='1.688680.xyz';
async function send(method,headers={},query={}){
 const response={headers:{},setHeader(k,v){this.headers[k]=v},end(v){this.data=v}};
 await handler({method,query:{study:'1',...query},headers:{host,origin:'https://'+host,...headers}},response);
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

test('password unlock preserves the data key, existing progress and offline reading',async t=>{
 const {createHash,createCipheriv,randomBytes,pbkdf2Sync,webcrypto}=require('node:crypto');
 const sha=value=>createHash('sha256').update(value).digest();
 const password=randomBytes(12).toString('hex');
 const original=randomBytes(32).toString('base64url');
 const seal=(key,value)=>{
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  return Buffer.concat([iv,cipher.update(value),cipher.final(),cipher.getAuthTag()]);
 };
 const bits=pbkdf2Sync(password,'sk-login-v1:1.688680.xyz',600000,32,'sha256');
 const proof=sha(Buffer.concat([Buffer.from('access:'),bits])).toString('hex');
 const envelope=seal(bits,original).toString('base64');
 const previous=process.env.STUDY_PASSWORD_V1;
 t.after(()=>{if(previous===undefined)delete process.env.STUDY_PASSWORD_V1;else process.env.STUDY_PASSWORD_V1=previous});
 process.env.STUDY_PASSWORD_V1=sha(proof).toString('hex')+'.'+envelope+'\n';
 const rejected=await send('POST',{'x-study-proof':'0'.repeat(64)},{local:'1'});
 assert.equal(rejected.statusCode,401);
 assert.equal(rejected.headers['X-Study-Envelope'],undefined);
 const pack=seal(sha('course:'+original),JSON.stringify({version:'test'}));
 const record=seal(sha('progress:'+original),JSON.stringify({exams:[85],stars:['P01']}));
 const saved=new Map();
 const env={
  crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,AbortSignal,atob,btoa,
  document:{getElementById:()=>({})},window:{addEventListener:()=>{}},
  localStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)},
  async fetch(url,opts){
   const result=await send('POST',{'x-study-proof':opts.headers['X-Study-Proof']},{local:'1'});
   return {status:result.statusCode,ok:result.statusCode===200,headers:{get:k=>result.headers[k]},arrayBuffer:async()=>pack};
  }
 };
 const run=require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../tools/sk/study.js'),'utf8')+
  '\n(async (pw,r)=>{const result=await openStudy(pw);return [result.course.version,JSON.stringify(await decrypt(result.progress,r))]})',env);
 assert.equal((await run(password,record))[1],'{"exams":[85],"stars":["P01"]}');
 saved.set('sk:course:v1',pack.toString('base64'));
 await assert.rejects(run(password+'!',record),/学习密码不正确/);
 env.fetch=async()=>{throw Error('offline')};
 assert.equal((await run(password,record))[0],'test');
 await assert.rejects(run(password+'!',record),/无法验证/);
});
