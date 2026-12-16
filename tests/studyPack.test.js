const test=require('node:test');
const assert=require('node:assert/strict');
const handler=require('../api/site/config');
const routes=require('../vercel.json').routes;
const host='1.688680.xyz';
async function send(method,headers={},query={},body){
 const response={headers:{},setHeader(k,v){this.headers[k]=v},end(v){this.data=v}};
 await handler({method,body,query:{study:'1',...query},headers:{host,origin:'https://'+host,...headers}},response);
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

test('private relay requires login, validates snapshots and isolates upstream credentials',async t=>{
 const crypto=require('node:crypto');
 const proof=crypto.randomBytes(32).toString('hex');
 const token=crypto.randomBytes(32).toString('hex');
 const orig=global.fetch,prev={...process.env};
 t.after(()=>{global.fetch=orig;for(const k of ['STUDY_PASSWORD_V1','STUDY_SYNC_SERVICE']){
  if(prev[k]===undefined)delete process.env[k];else process.env[k]=prev[k];
 }});
 process.env.STUDY_PASSWORD_V1=crypto.createHash('sha256').update(proof).digest('hex')+'.'+'a'.repeat(95)+'=';
 process.env.STUDY_SYNC_SERVICE=token+'\n';
 const headers={'content-type':'application/json','x-study-proof':proof,'x-study-test':'1'};
 const call=(body,h=headers)=>send('POST',h,{sync:'1'},body);
 let seen;
 global.fetch=async(url,opts)=>{seen={url,opts};return {status:409,json:async()=>({rev:4})}};
 assert.equal((await call({rev:-1},{})).statusCode,401);
 assert.equal((await call({rev:-1},{...headers,origin:'https://bad.test'})).statusCode,403);
 assert.equal((await call({rev:2,value:'short'})).statusCode,400);
 assert.equal((await call({rev:2,probe:true})).statusCode,400);
 assert.equal(seen,undefined);
 const r=await call({rev:2,value:'a'.repeat(40)});
 assert.equal(r.statusCode,409);
 assert.equal(seen.opts.headers['X-Study-Service'],token);
 assert.equal(seen.opts.headers['x-study-test'],undefined);
 assert.ok(!JSON.stringify(seen).includes(proof));
 assert.ok(!JSON.stringify(r).includes(token));
 assert.match(r.headers['Cache-Control'],/no-store/);
});

test('two encrypted clients merge old logs, concurrent edits, offline retries and exam history',async()=>{
 const vm=require('node:vm'),crypto=require('node:crypto').webcrypto;
 const script=require('node:fs').readFileSync(require.resolve('../tools/sk/study.js'),'utf8');
 let remote={rev:0},conflicts=0;
 async function device(){
  const saved=new Map(),status={};
  const env={crypto,TextEncoder,TextDecoder,Uint8Array,AbortSignal,atob,btoa,navigator:{},
   localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)},
   window:{addEventListener(){}},document:{getElementById:k=>k==='syncStatus'?status:{}},
   async fetch(url,opts){
    if(env.offline)throw Error();
    if(env.onRequest)env.onRequest();
    const {rev,value}=JSON.parse(opts.body);
    if(value&&rev!==remote.rev){conflicts++;return {status:409}}
    if(value)remote={rev:rev+1,value};
    const result=value||rev===remote.rev?{rev:remote.rev}:{...remote};
    return {ok:true,status:200,json:async()=>result};
   }
  };
  const run=vm.createContext(env);
  await vm.runInContext(script+`
   ;(async()=>{secret=await keyFor('progress:test-secret');state=empty();proofForSync='test';data={questions:[{id:'X'}]}})()`,run);
  return {env,status,saved,run:src=>vm.runInContext(src,run)};
 }
 const pc=await device(),phone=await device();
 await pc.run("state.started=100;state.done[1]={first:101,last:102};state.stars.X={time:110,value:true};record({id:'X',key:2},1,115);persist()");
 await pc.run('scheduleSync()');
 assert.ok(!remote.value.includes('started'));
 await phone.run('scheduleSync()');
 assert.equal(phone.run('mistakes().length'),1);
 assert.equal(phone.run('state.stars.X.value'),true);
 phone.env.offline=true;
 await phone.run("state.days[2]=202;state.stars.X={time:200,value:false};record({id:'X',key:2},2,205);save().then(()=>running)");
 assert.match(phone.status.textContent,/未同步/);
 assert.ok(phone.saved.get('sk:progress:v1'));
 await pc.run("state.exams.push({uid:'abc',form:'A',time:169,score:85,results:[state.attempts[0]]});state.done[1].last=160;save().then(()=>running)");
 phone.env.offline=false;
 await phone.run('scheduleSync()');
 await pc.run('scheduleSync()');
 assert.ok(conflicts>0);
 const rev=remote.rev;
 for(const d of [phone,pc,await device()]){
  await d.run('scheduleSync()');
  assert.equal(d.run('state.exams[0].score'),85);
  assert.equal(d.run('state.attempts.length'),2);
  assert.equal(d.run('mistakes().length'),0);
  assert.equal(d.run('state.stars.X.value'),false);
  assert.equal(d.run('state.done[1].last'),160);
  assert.equal(d.run('state.days[2]'),202);
  assert.equal(d.run('state.started'),100);
 }
 assert.equal(remote.rev,rev);
 // A save made while another upload is in flight must also reach the server.
 pc.env.onRequest=()=>{
  pc.env.onRequest=null;
  pc.run("state.stars.X={time:400,value:true}");
 };
 await pc.run("state.days[3]=303;save().then(()=>running)");
 await phone.run('scheduleSync()');
 assert.equal(phone.run('state.stars.X.value'),true);
 assert.equal(phone.run('state.days[3]'),303);
 const original=remote.value;
 remote={rev:rev+1,value:'broken'};
 await phone.run('scheduleSync()');
 assert.match(phone.status.textContent,/未同步/);
 assert.equal(remote.value,'broken');
 assert.ok(original);
});

test('reader opens the mapped section, reuses ciphertext and fetches only its chapter figures',async()=>{
 const vm=require('node:vm'),crypto=require('node:crypto').webcrypto;
 const script=require('node:fs').readFileSync(require.resolve('../tools/sk/study.js'),'utf8');
 const requests=[],cache=new Map();
 const nodes=new Map();
 const img={dataset:{figure:'0'}};
 const get=id=>{
  if(!nodes.has(id))nodes.set(id,{showModal(){this.open=true},close(){this.open=false},
   querySelectorAll(){return [img]}});
  return nodes.get(id);
 };
 const env={crypto,TextEncoder,TextDecoder,Uint8Array,AbortSignal,atob,btoa,Blob,Response,DecompressionStream,
  window:{addEventListener(){}},document:{getElementById:get},
  caches:{open:async()=>({match:key=>cache.get(key)?.clone(),put:async(key,r)=>cache.set(key,r)})},
  async fetch(url,opts){
   const part=new URL(url,'https://example.org').searchParams.get('read');
   requests.push(part);
   assert.equal(opts.headers['X-Study-Proof'],'verified');
   const data=part==='book'?{'8.5':['Example','<h1>Example</h1>','8']}:{0:'data:image/png;base64,abcd'};
   const iv=crypto.getRandomValues(new Uint8Array(12));
   const body=require('node:zlib').gzipSync(JSON.stringify(data));
   const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv},env.key,body);
   return new Response(Buffer.concat([iv,Buffer.from(bytes)]));
  }};
 const run=vm.createContext(env);
 vm.runInContext(script,run);
 env.key=await vm.runInContext("keyFor('reader:demo')",run);
 vm.runInContext("readerKey=key;proofForSync='verified';data={topics:[],sources:{O:['book','https://example.org']}}",run);
 const button=vm.runInContext("readingLinks({id:8,ref:'O8.5'})",run);
 assert.match(button,/book:8.5:8/);assert.doesNotMatch(button,/href=/);
 await vm.runInContext("showSection('8.5')",run);
 assert.match(get('pages').innerHTML,/<h1>Example/);
 assert.equal(img.src,'data:image/png;base64,abcd');
 vm.runInContext('openParts.clear()',run);
 await vm.runInContext("showSection('8.5')",run);
 assert.deepEqual(requests,['book','8']);
 get('backToStudy').onclick();
 assert.equal(get('reader').open,false);
});
