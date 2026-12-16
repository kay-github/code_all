'use strict';
const $=id=>document.getElementById(id), enc=new TextEncoder(), dec=new TextDecoder();
const str=s=>enc.encode(s), hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
const hash=s=>crypto.subtle.digest('SHA-256',typeof s==='string'?str(s):s);
const keyFor=async s=>crypto.subtle.importKey('raw',await hash(s),'AES-GCM',false,['decrypt','encrypt']);
const decrypt=async (key,bytes)=>JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12))));
const b64=b=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.slice(i,i+8192));return btoa(s)};
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const now=()=>Date.now(), day=t=>Math.floor((t+28800000)/86400000), fmt=t=>new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const store='sk:progress:v1', cache='sk:course:scope4';
let data,secret,state,raw,timer,tab='今日',list=[],at=0,choice,exam,review,busy=false,expired=false;
const tabs=['今日','核验依据','历史记录'];
const btn=(text,action,cls='')=>'<button class="'+cls+'" data-act="'+action+'">'+text+'</button>';
const qBy=id=>data.questions.find(q=>q.id===id), topic=n=>data.topics[n-1];
const link=k=>'<a target="_blank" rel="noopener noreferrer" href="'+data.sources[k][1]+'">'+esc(data.sources[k][0])+'</a>';
function empty(){return {version:1,started:now(),done:{},stars:{},attempts:[],exams:[],days:{}}}
let proofForSync,revision=-1,baseline='',pending=false,running,localOK=true;
function mergeLogs(a,b){
 // Stable order prevents different devices from re-uploading equivalent records.
 const out=empty();
 out.started=Math.min(a.started,b.started);
 for(const x of [a,b]){
  if(x.version!==1||!Number.isSafeInteger(x.started)||!Array.isArray(x.attempts)||!Array.isArray(x.exams)||
     ![x.stars,x.days,x.done].every(v=>v&&typeof v==='object'&&!Array.isArray(v)))throw Error('备份版本不兼容');
 }
 for(const key of ['attempts','exams']){
  const unique=new Map();
  for(const item of [...a[key],...b[key]]){
   if(!item.uid||!Number.isSafeInteger(item.time))throw Error('记录不完整');
   const prior=unique.get(item.uid);
   if(prior&&JSON.stringify(prior)!==JSON.stringify(item))throw Error('记录编号冲突');
   unique.set(item.uid,item);
  }
  out[key]=[...unique.values()].sort((u,v)=>u.time-v.time||(u.uid<v.uid?-1:1));
 }
 for(const key of ['done','stars','days']){
  for(const id of [...new Set([...Object.keys(a[key]),...Object.keys(b[key])])].sort()){
   const x=a[key][id],y=b[key][id];
   if(!x||!y)out[key][id]=x||y;
   else if(key==='done')out.done[id]={first:Math.min(x.first,y.first),last:Math.max(x.last,y.last)};
   else if(key==='days')out.days[id]=Math.max(x,y);
   else out.stars[id]=x.time===y.time?(x.value?y:x):x.time>y.time?x:y;
  }
 }
 return out;
}
async function sealLog(text){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const box=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},secret,str(text)));
 return b64(iv)+b64(box);
}
function refreshLog(){
 if(exam||busy||review||$('search')?.value||$('lessonView'))return;
 const scroll=window.scrollY,opened=[...document.querySelectorAll('#view details')].map(x=>x.open);
 render();
 document.querySelectorAll('#view details').forEach((x,i)=>x.open=!!opened[i]);
 window.scrollTo(0,scroll);
}
let localQueue=Promise.resolve();
function persist(){
 async function write(){
  const disk=localStorage.getItem(store);
  if(disk&&disk!==raw){
   const other=await decrypt(secret,bytes(disk));
   state=mergeLogs(state,other);
   refreshLog();
  }
  const next=await sealLog(JSON.stringify(state));
  localStorage.setItem(store,next);
  raw=next;
 }
 localQueue=localQueue.then(()=>navigator.locks?navigator.locks.request(store,write):write())
  .then(()=>{localOK=true},()=>{localOK=false});
 return localQueue;
}
async function save(){
 $('syncStatus').textContent='正在保存…';
 await persist();
 scheduleSync();
}
async function exchange(rev,value){
 const body=JSON.stringify({rev,value});
 if(value?.length>3000000||body.length>3000100)throw Error('limit');
 const res=await fetch('/api/site/config?study=1&sync=1',{
  method:'POST',credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000),
  headers:{'X-Study-Proof':proofForSync,'Content-Type':'application/json'},
  body,keepalive:body.length<60000
 });
 if(res.status===409&&value)return null;
 if(res.status===413)throw Error('limit');
 if(!res.ok)throw Error('server');
 const result=await res.json();
 if(!Number.isSafeInteger(result.rev)||result.rev<0)throw Error('invalid');
 return result;
}
async function reconcile(){
 for(let i=0;i<6;i++){
  // A clean tab polls by revision. A dirty tab can try a conditional write immediately.
  if(revision<0||JSON.stringify(state)===baseline){
   const remote=await exchange(revision);
   if(remote.rev!==revision){
    let next='';
    if(remote.rev){
     if(!remote.value)throw Error('invalid');
     const decoded=await decrypt(secret,bytes(remote.value));
     next=JSON.stringify(mergeLogs(decoded,decoded));
     const merged=mergeLogs(state,decoded);
     if(JSON.stringify(merged)!==JSON.stringify(state)){
      state=merged;
      refreshLog();
      await persist();
     }
    }
    revision=remote.rev;baseline=next;
   }
  }
  const text=JSON.stringify(state);
  if(text===baseline){if(!localOK)await persist();return}
  const result=await exchange(revision,await sealLog(text));
  if(!result){revision=-1;continue}
  if(result.rev!==revision+1)throw Error('invalid');
  revision=result.rev;baseline=text;
  if(JSON.stringify(state)===baseline)return;
 }
 throw Error('conflict');
}
function scheduleSync(){
 if(!proofForSync)return;
 pending=true;
 if(running)return running;
 const status=$('syncStatus');
 running=(async()=>{
  while(pending){
   pending=false;
   status.textContent='正在同步…';
   try{
    await reconcile();
    status.textContent='已同步至个人服务器 · '+new Date().toLocaleTimeString('zh-CN',{hour12:false})+
     (localOK?'':' · 本机缓存失败，请保持联网');
   }catch(err){
    status.textContent=(localOK?'已保存在本机，':'仅保留在当前页面，请导出备份。')+
     (err.message==='limit'?'记录超过同步容量，请导出备份。':'未同步，将自动重试。');
   }
  }
 })().finally(()=>{running=null;if(pending)scheduleSync()});
 return running;
}
$('syncNow').onclick=scheduleSync;
window.addEventListener('online',scheduleSync);
window.addEventListener('storage',async e=>{
 if(e.key!==store||!proofForSync||!e.newValue)return;
 try{
  const other=await decrypt(secret,bytes(e.newValue));
  const merged=mergeLogs(state,other);
  if(JSON.stringify(merged)!==JSON.stringify(state)){state=merged;refreshLog();scheduleSync()}
 }catch{$('notice').textContent='未能读取另一个标签页的进度，请检查备份。'}
});
window.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleSync()});
function download(name,contents){
 const href=URL.createObjectURL(new Blob([contents],{type:'application/octet-stream'}));
 const a=document.createElement('a');a.href=href;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(href),30000);
}
$('theme').onclick=()=>window.ToolSiteTheme.toggle();
$('lock').onclick=()=>location.reload();
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
// The envelope unwraps the original key so existing v1 records and exports
// remain readable without a migration or re-encrypting the course.
const courseVersion='b87088a3e1b532fee3262b6cd36e3dfde1850c88c6648d6fc75611586bdfb853';
async function openStudy(password,file){
 const material=await crypto.subtle.importKey('raw',str(password),'PBKDF2',false,['deriveBits']);
 const bits=new Uint8Array(await crypto.subtle.deriveBits({
  name:'PBKDF2',hash:'SHA-256',salt:str('sk-login-v1:1.688680.xyz'),iterations:600000
 },material,256));
 const proof=hex(await hash(new Uint8Array([...str('access:'),...bits])));
 const wrap=await crypto.subtle.importKey('raw',bits,'AES-GCM',false,['decrypt']);
 const envelopeKey='sk:password:v1';
 let response,pack,notice='';
 if(!file)try{
  const saved=localStorage.getItem(cache);
  if(saved){
   const buf=bytes(saved);
   if(hex(await hash(buf))===courseVersion)pack=buf;
  }
 }catch{}
 try{
  response=await fetch('/api/site/config?study=1'+(file||pack?'&local=1':''),{
   method:'POST',credentials:'omit',headers:{'X-Study-Proof':proof},
   cache:'no-store',signal:AbortSignal.timeout(30000)
  });
  if(response.ok&&!file&&!pack)pack=new Uint8Array(await response.arrayBuffer());
 }catch{ /* A verified device can open its encrypted backup offline. */ }
 if(response?.status===401)throw Error('学习密码不正确，请重新输入。');
 const envelope=response?.headers.get('X-Study-Envelope')||localStorage.getItem(envelopeKey);
 if(!envelope)throw Error('首次使用密码需联网验证，请检查网络后重试。');
 let k;
 try{
  const wrapped=bytes(envelope);
  k=dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:wrapped.slice(0,12)},wrap,wrapped.slice(12)));
 }catch{throw Error('无法验证学习密码，请检查密码和网络后重试。')}
 if(file)pack=new Uint8Array(await file.arrayBuffer());
 if(!pack){
  const saved=localStorage.getItem(cache);
  if(!saved)throw Error('暂时无法下载资料，请稍后重试或选择本地资料包。');
  pack=bytes(saved);
  notice='当前使用本机上次验证的资料。';
 }
 const course=await decrypt(await keyFor('course:'+k),pack);
 try{localStorage.setItem(envelopeKey,envelope)}catch{notice='未能保存离线登录信息，请检查浏览器空间。'}
 return {course,proof,progress:await keyFor('progress:'+k),pack,notice};
}
$('gate').onsubmit=async e=>{
 e.preventDefault();
 $('unlock').disabled=true;$('msg').textContent='正在校验…';
 try{
  const password=$('secret').value.trim();$('secret').value='';
  if(!password)throw Error('请输入学习密码。');
  let {course,proof,progress,pack,notice}=await openStudy(password,$('offline').files[0]);
  if(course.version!=='W530601-14070-273-review'||hex(await hash(pack))!==courseVersion)throw Error('资料已停用，请联网刷新。');
  data=course;secret=progress;
  try{raw=localStorage.getItem(store)}catch{raw=null;localOK=false}
  state=raw?await decrypt(secret,bytes(raw)):empty();
  state=mergeLogs(state,state);
  proofForSync=proof;
  if(!raw)await persist();
  try{localStorage.setItem(cache,b64(pack))}catch{notice='未能缓存资料，请检查浏览器空间并及时导出进度。'}
  $('gate').hidden=true;$('space').hidden=false;$('lock').hidden=false;$('notice').textContent=notice;
  document.title='企业运营管理 · 个人自习室';render();
  scheduleSync();
  if(window.caches)window.caches.delete('sk-reader-v1').catch(()=>{});
  setInterval(()=>{if(!document.hidden)scheduleSync()},30000);
 }catch(err){$('msg').textContent=err.name==='Error'?err.message:'资料文件不匹配，或浏览器禁止存储。未覆盖原记录。'}
 finally{$('unlock').disabled=false}
};
function mistakes(){
 const wrong=new Set();
 for(const a of state.attempts)if(qBy(a.id)){if(a.ok)wrong.delete(a.id);else wrong.add(a.id)}
 return [...wrong].map(qBy);
}
function scopePage(){
 return '<div class="hero"><div><small>成都文理学院 · 273 次省考核验</small><h1>14070 企业运营管理</h1><p>W530601　工商企业管理（专科） · 2 学分</p></div></div>'+
 '<article><h2>课程已核对，本次复习范围待确认</h2><p>省考试院专业计划第 15 项列有本课。尚未取得能确认本次省考范围的教材通知、考试大纲或学校复习资料。</p><p class="warning">已暂停旧版每日任务、答题与模拟考试。请勿把之前下载的讲义和试卷当作本次考试依据。</p>'+btn('查看核验依据','go:核验依据','primary')+btn('查看原记录','go:历史记录')+'</article>'+
 '<article><h2>向学校核对</h2><p>老师您好，我报考的是工商企业管理专科 W530601。请问 273 次省考 14070《企业运营管理》使用哪一版教材？能否提供教材封面、版权页或 ISBN，以及本次考试范围、复习提纲和题型说明？</p><p>学院官网自考咨询电话 <a href="tel:02861565068">028-61565068</a>　'+link('A')+'</p></article>';
}
function evidence(){
 return '<article><h2>本次核验 · 2026 年 12 月 16 日</h2><h3>已确认课程归属</h3><p>'+link('W')+'。工商企业管理专科课程表和 W530601 衔接表均有 14070。计划表未列本次考试范围。</p><h3>往届书目，暂不采用</h3><p>'+link('T')+' 列王磊等《企业运营管理》，清华大学出版社，2019 年版。该表对应 2026 年 10 月，不能确认 273 次省考用书。</p><h3>核对本次通知</h3><p>'+link('S')+'　'+link('A')+'　'+link('Z')+'</p><p>公开下载页暂无信息。未核实登录后的课程文件和教学点内部通知。</p></article>'+
 '<article><h2>本轮调整</h2><p>撤下境外教材和通用资料，暂停 24 个知识点、24 道练习、两套共 40 道模拟题、14 天计划及旧 PDF。另有旧题索引 179 条继续封存。</p><p>这些内容缺少适用于本次省考的证明。原得分仅反映当时的判分，不能据此预测本次考试成绩。</p></article>';
}
function historyPage(){
 const name=id=>esc(data.topics.find(t=>t.id===id)?.name||id);
 const label=id=>esc(id)+'　'+name(qBy(id)?.topic||'');
 const rows=xs=>xs.length?xs.map(x=>'<p class="item">'+x+'</p>').join(''):'暂无记录';
 const group=(title,xs)=>'<details><summary>'+title+' · '+xs.length+'</summary>'+rows(xs)+'</details>';
 return '<article><h2>历史记录</h2><p>以下为旧版记录，仅供查阅。已保留原始数据和同步，不计入本次复习。</p>'+
 group('已学',Object.entries(state.done).map(([k,v])=>name(Number(k))+'　'+fmt(v.last)))+
 group('打卡',Object.entries(state.days).map(([k,v])=>'第 '+esc(k)+' 天　'+fmt(v)))+
 group('历史错题',state.attempts.filter(x=>!x.ok).reverse().map(x=>label(x.id)+'　'+fmt(x.time)))+
 group('收藏',Object.keys(state.stars).filter(k=>state.stars[k].value).map(label))+
 group('模拟成绩',state.exams.slice().reverse().map(x=>esc(x.form)+' 卷　'+esc(x.score)+' 分　'+fmt(x.time)))+'</article>'+
 '<article><h2>进度备份</h2>'+btn('导出加密备份','export')+'<label>合并备份 <input id="import" type="file" accept=".sklog"></label></article>';
}
function render(){
 $('nav').innerHTML=tabs.map(t=>btn(t,'go:'+t,t===tab?'active':'')).join('');
 $('view').innerHTML=tab==='历史记录'?historyPage():tab==='核验依据'?evidence():scopePage();
 if($('import'))$('import').onchange=importLog;
}
$('space').onclick=async e=>{
 const cmd=e.target.closest('button[data-act]')?.dataset.act;
 if(!cmd||busy)return;
 if(cmd==='export')download('study-'+now()+'.sklog',await sealLog(JSON.stringify(state)));
 if(cmd.startsWith('go:')&&tabs.includes(cmd.slice(3))){tab=cmd.slice(3);render();window.scrollTo(0,0)}
};
async function importLog(e){
 if(busy||!e.target.files.length)return;
 busy=true;
 try{
  const other=await decrypt(secret,bytes((await e.target.files[0].text()).trim()));
  state=mergeLogs(state,other);
  await save();$('notice').textContent='备份已合并。重复记录只保留一份。';
 }catch{$('notice').textContent='合并失败，请核对备份文件、密码及存储空间。原记录已保留。'}
 finally{busy=false;window.scrollTo(0,0)}
}
$('nav').onkeydown=e=>{
 const buttons=[...$('nav').querySelectorAll('button')],i=buttons.indexOf(e.target);
 const to={ArrowLeft:(i+buttons.length-1)%buttons.length,ArrowRight:(i+1)%buttons.length,Home:0,End:buttons.length-1}[e.key];
 if(to!==undefined){e.preventDefault();buttons[to].focus()}
};
