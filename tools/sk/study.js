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
const store='sk:progress:v1', cache='sk:course:v1';
let data,secret,state,raw,timer,tab='今日',list=[],at=0,choice,exam,review,busy=false,expired=false;
const tabs=['今日','知识点','练习','模拟','错题','收藏','补充','资料'];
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
const courseVersion='68b00727d57086dc5be54cc7b0200c34665a3beccbee1158dbffa82a52054d73';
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
 return {course,proof,reader:await keyFor('reader:'+k),progress:await keyFor('progress:'+k),pack,notice};
}
$('gate').onsubmit=async e=>{
 e.preventDefault();
 $('unlock').disabled=true;$('msg').textContent='正在校验…';
 try{
  const password=$('secret').value.trim();$('secret').value='';
  if(!password)throw Error('请输入学习密码。');
  let {course,proof,reader,progress,pack,notice}=await openStudy(password,$('offline').files[0]);
  data=course;secret=progress;readerKey=reader;
  try{raw=localStorage.getItem(store)}catch{raw=null;localOK=false}
  state=raw?await decrypt(secret,bytes(raw)):empty();
  state=mergeLogs(state,state);
  proofForSync=proof;
  if(!raw)await persist();
  try{localStorage.setItem(cache,b64(pack))}catch{notice='未能缓存资料，请检查浏览器空间并及时导出进度。'}
  $('gate').hidden=true;$('space').hidden=false;$('lock').hidden=false;$('notice').textContent=notice;
  document.title='企业运营管理 · 个人自习室';render();
  scheduleSync();
  readPart('book').catch(()=>{});
  setInterval(()=>{if(!document.hidden)scheduleSync()},30000);
 }catch(err){$('msg').textContent=err.name==='Error'?err.message:'资料文件不匹配，或浏览器禁止存储。未覆盖原记录。'}
 finally{$('unlock').disabled=false}
};
function mistakes(){
 const wrong=new Set();
 for(const a of state.attempts)if(qBy(a.id)){if(a.ok)wrong.delete(a.id);else wrong.add(a.id)}
 return [...wrong].map(qBy);
}
function due(){
 return data.topics.filter(t=>{const d=state.done[t.id];return !t.extra&&d&&[1,3,7].some(n=>day(d.first)+n<=day(now())&&day(d.last)<day(d.first)+n)});
}
const countDone=()=>data.topics.filter(t=>!t.extra&&state.done[t.id]).length;
function note(t){
 return '<article><div class="kicker">'+t.group+'　/　'+String(t.id).padStart(2,'0')+'</div><h2>'+t.name+'</h2><p>'+t.body+'</p><p class="warning">'+t.tip+'</p><p class="dim">依据 '+t.ref+'　'+readingLinks(t)+'</p>'+btn(state.done[t.id]?'已学 · 再复习一次':'标记已学','read:'+t.id)+btn('做随堂题','topic:'+t.id,'primary')+'</article>';
}
function topicList(items){
 return items.map(t=>'<details><summary><span class="pill">'+(state.done[t.id]?'已学':'未学')+'</span>'+t.id+'　'+t.name+'</summary>'+note(t)+'</details>').join('');
}
function home(){
 const n=countDone(), wrong=mistakes(),rev=due();
 const d=Math.max(1,Math.min(14,day(now())-day(state.started)+1));
 const idx=Array.from({length:d},(_,i)=>i+1).find(i=>!state.days[i])||d;
 const tasks=idx<=10?[topic(idx*2-1),topic(idx*2)]:[];
 const summary='<div class="hero"><div><small>14070　/　273 次省考备考</small><h1>企业运营管理</h1><p>第 '+idx+' 天　'+data.plan[idx-1]+'</p>'+btn(idx<=10?'开始今日练习':idx===11||idx===13?'进入模拟':'回看练习',idx<=10?'daily':idx===11||idx===13?'go:模拟':'go:错题')+'</div><div class="ring"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" fill="none" stroke="#42695e" stroke-width="9"/><circle cx="60" cy="60" r="52" fill="none" stroke="#f5ce85" stroke-width="9" pathLength="100" stroke-dasharray="'+n*5+' 100"/></svg><strong>'+n+' / 20<small>主线已学</small></strong></div></div>';
 const actions='<div class="grid"><article><h3>先复习</h3><p>待巩固 '+wrong.length+' 题　到期 '+rev.length+' 项</p>'+(wrong.length?btn('重练错题','wrong'):'')+(rev.length?btn('间隔复习','due'):'')+(!wrong.length&&!rev.length?'<small>完成学习后，第 1、3、7 天安排回顾。</small>':'')+topicList(rev)+'</article><article><h3>今天的安排</h3><p>'+data.plan[idx-1]+'</p>'+btn(state.days[idx]?'今日已打卡':'完成后打卡','day:'+idx)+'</article></div>';
 return summary+actions+'<p class="warning">未查到成都文理学院本次专属题库。主线按概念依赖与可核对程度安排，学校重点待确认。'+btn('查看依据','go:资料')+'</p>'+tasks.map(note).join('')+'<article><h2>14 天计划</h2><p>从首次解锁起算，漏学优先补。按实际进度打卡，无固定考试日期。</p>'+data.plan.map((v,i)=>'<div class="row item"><span>'+(state.days[i+1]?'✓ ':'')+'第 '+(i+1)+' 天　'+v+'</span>'+btn(i<10?'查看':'进入',i<10?'lesson:'+(i+1):'go:'+([10,12].includes(i)?'模拟':'错题'))+'</div>').join('')+'</article>';
}
function practice(){
 return '<article><h2>随堂练习</h2><p>主线 20 题。模拟卷使用另外 40 题，补充题单独练习。</p>'+btn('随机练习 10 题','random','primary')+btn('全部主线题','all')+'</article><section class="grid">'+[...new Set(data.topics.slice(0,20).map(t=>t.group))].map((g,i)=>'<article><h3>'+g+'</h3>'+btn('按主题练习','group:'+i)+'</article>').join('')+'</section>';
}
function collection(kind){
 const wrong=kind==='错题',qs=wrong?mistakes():data.questions.filter(q=>state.stars[q.id]?.value);
 const history=state.attempts.filter(a=>!a.ok&&qBy(a.id)).slice().reverse();
 return '<article><h2>'+kind+' · '+qs.length+'</h2><p>'+(wrong?'答对后移出待练列表，历史错误仍然保留。':'点击题目旁的收藏按钮，可在这里集中重练。')+'</p>'+(qs.length?btn('全部重练',wrong?'wrong':'stars','primary'):btn('去练习','go:练习'))+qs.map(q=>'<div class="row item"><span>'+q.stem+'</span>'+btn('重练','one:'+q.id)+'</div>').join('')+'</article>'+(wrong?'<article><details><summary>错误历史 · '+history.length+'</summary>'+history.map(a=>'<p>'+fmt(a.time)+'　'+qBy(a.id).stem+'<br>当时选择　'+(qBy(a.id).opts[a.pick]||'未答')+'</p>').join('')+'</details></article>':'');
}
function tests(){
 return '<p class="warning">自主训练设置，每套 20 道单选，共 100 分，限时 30 分钟。题型、题量及分值均未获校方确认。</p><section class="grid">'+['A','B'].map(k=>'<article><div class="kicker">独立题组　/　'+k+'</div><h2>模拟训练卷 '+k+'</h2><p>每个主线知识点 1 题，交卷后查看解析。</p>'+btn('开始计时','exam:'+k,'primary')+'</article>').join('')+'</section><article><h2>历史成绩</h2>'+(state.exams.length?state.exams.slice().reverse().map((r,i)=>'<div class="row item"><span>'+fmt(r.time)+'　'+r.form+' 卷　<strong>'+r.score+' 分</strong></span>'+btn('逐题复盘','review:'+(state.exams.length-1-i))+'</div>').join(''):'还没有交卷记录。')+'</article>';
}

function archive(filter=''){
 return data.archive.filter(a=>[a.group,a.number,a.stem,a.status,a.reason].join(' ').includes(filter)).map(a=>'<div class="item"><small>'+esc(a.group)+' / '+esc(a.number)+'　'+a.status+'</small><br>'+esc(a.stem)+'<br><small>'+esc(a.reason)+'</small></div>').join('');
}
function info(){
 return '<article><div class="kicker">站内阅读 · 英文参考书</div><h2>Fundamentals of Operations Management</h2><p>全书 9 章，86 节。用于核对概念，省考指定教材仍待确认。</p>'+btn('打开教材目录','book:1.0','primary')+btn('关于本书','book:about')+btn('署名与许可','book:credits')+'</article><article><h2>讲义、试卷与审计报告</h2><p>版本 '+data.version+'　·　2026 年 12 月 16 日核查</p>'+Object.keys(data.files).map((name,i)=>btn(name,'file:'+i,i===0?'primary':'')).join('')+'<p class="dim">下载后的文档为明文，请保存在个人设备。</p></article><article><h2>进度备份</h2><p>进度、错题、收藏和交卷成绩加密保存在个人服务器。登录、保存、联网及返回页面时自动同步，前台每 30 秒检查更新。旧设备请各登录一次，待显示已同步后再清除浏览器数据。未交卷的作答仅在当前页面有效。</p>'+btn('导出加密备份','export')+'<label>合并备份 <input id="import" type="file" accept=".sklog"></label></article><article><h2>资料可信度</h2><p>学校自考资料下载页暂无资料，公开公告未找到本次 14070 专属复习文件。未核查网课登录后的非公开内容。</p><p>四川 2025 版专业计划收录本课，2 学分。262 次课程表列王磊等《企业运营管理》清华大学出版社 2019 年版。本次教材与题型仍待确认。旧包采用的江苏大纲配套教材不同。</p><p>往届卷只作题面参考。后列资料核对概念和计算，不用于断言考试范围。</p>'+Object.keys(data.sources).map(k=>'<p><span class="pill">'+k+'</span>'+(k==='O'?btn('开放教材 · 站内阅读','book:1.0')+'　原站 '+link(k):link(k))+'</p>').join('')+'</article>';
}
function render(){
 $('nav').innerHTML=tabs.map(t=>btn(t,'go:'+t,t===tab?'active':'')).join('');
 let content='';
 if(list.length)content=question();
 else if(review)content='<article><h2>'+review.form+' 卷 · '+review.score+' 分</h2>'+btn('返回成绩','go:模拟')+'</article>'+review.results.map(a=>{const q=qBy(a.id);return q?'<article><h3>'+q.stem+'</h3>'+solution(q,a.pick)+'</article>':''}).join('');
 else if(tab==='今日')content=home();
 else if(tab==='知识点')content='<article><h2>主线知识点　'+countDone()+' / 20</h2><progress class="progress" max="20" value="'+countDone()+'"></progress>'+topicList(data.topics.slice(0,20))+'</article>';
 else if(tab==='补充')content='<article><h2>补充学习</h2><p>以下内容不进入模拟卷，保留备查。</p>'+topicList(data.topics.slice(20))+'</article><article><h2>旧包索引 · 179 条</h2><p>按来源编号和题干定位，含外省节选、他校预览与旧模拟题。未认证的答案不进入计分。</p><input type="search" id="search" placeholder="输入题干、来源或状态" aria-label="搜索旧包"><div id="archive">'+archive()+'</div></article>';
 else if(tab==='练习')content=practice();
 else if(tab==='模拟')content=tests();
 else if(tab==='资料')content=info();
 else content=collection(tab);
 $('view').innerHTML=content;
 if($('search'))$('search').oninput=e=>$('archive').innerHTML=archive(e.target.value)||'没找到匹配条目';
 if($('import'))$('import').onchange=importLog;
 if(exam)tick();
}
function solution(q,pick){
 const t=topic(q.topic);
 return '<div class="answer"><b>'+(pick===q.key?'回答正确':'本题未得分')+'</b>　你的选择　'+(q.opts[pick]||'未答')+'<p>正确答案　'+'ABCD'[q.key]+'．'+q.opts[q.key]+'</p>'+q.why+'</div><details><summary>回看知识点 · '+t.name+'</summary><p>'+t.body+'</p><p>'+t.tip+'</p>'+readingLinks(t)+'</details>';
}
function question(){
 const q=list[at],pick=exam?exam.picks[q.id]:choice;
 const done=!exam&&choice!=null;
 const options=q.opts.map((v,i)=>'<button data-act="pick:'+i+'" '+(done?'disabled':'')+' class="'+(done&&q.key===i?'correct':pick===i?done?'wrong':'picked':'')+'"><b>'+'ABCD'[i]+'</b> '+v+'</button>').join('');
 return '<article><div class="row"><div class="kicker">'+(exam?'模拟训练卷 '+exam.form:topic(q.topic).group)+'　/　'+(at+1)+' 题，共 '+list.length+' 题</div>'+(exam?'<strong id="timer"></strong>':btn(state.stars[q.id]?.value?'取消收藏':'收藏','star:'+q.id))+'</div><progress class="progress" max="'+list.length+'" value="'+(at+1)+'"></progress><h2>'+q.stem+'</h2><div class="opts">'+options+'</div>'+(done?solution(q,choice):'')+'<div class="row">'+(exam?btn('交卷','finish'):btn('结束练习','go:'+tab))+(at<list.length-1?btn('下一题','next','primary'):exam?btn('确认交卷','finish','primary'):btn('完成练习','go:'+tab,'primary'))+'</div></article>'+(exam?'<article class="nums"><h3>答题卡 · 已答 '+Object.keys(exam.picks).length+' 题</h3>'+list.map((v,i)=>btn(i+1,'jump:'+i,at===i?'active':v.id in exam.picks?'picked':'')).join('')+'</article>':'');
}
function begin(qs){list=qs;at=0;choice=null;review=null}
function record(q,pick,time){
 const a={uid:crypto.randomUUID(),id:q.id,time,pick,ok:pick===q.key};
 state.attempts.push(a);return a;
}
function tick(){
 if(!exam)return;
 const sec=Math.max(0,Math.ceil((exam.end-now())/1000));
 if($('timer'))$('timer').textContent=String(Math.floor(sec/60)).padStart(2,'0')+' : '+String(sec%60).padStart(2,'0');
 if(!sec&&!busy)act('timeout');
}
function finish(){
 const time=now(),results=list.map(q=>record(q,exam.picks[q.id]??-1,time));
 review={uid:crypto.randomUUID(),time,form:exam.form,results,score:results.filter(a=>a.ok).length*5};
 state.exams.push(review);exam=null;clearInterval(timer);list=[];
}
function go(t){tab=t;begin([]);exam=null;clearInterval(timer)}
function practiceFor(items){return data.questions.filter(q=>q.form==='练'&&items.includes(q.topic))}
function markRead(n){
 const time=now();state.done[n]={first:state.done[n]?.first||time,last:time};
}
function shuffle(xs){
 for(let i=xs.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[xs[j],xs[i]]=[xs[i],xs[j]]}
 return xs;
}
async function act(command){
 if(busy)return;
 busy=true;
 const [op,arg]=command.split(':'),n=Number(arg),q=list[at];
 const scroll=window.scrollY;
 let write=false,keep=false;
 const active=[...document.querySelectorAll('#view details')].map(x=>x.open);
 try{
  if(exam&&exam.end<=now()){finish();write=true}
  else switch(op){
   case 'go':if(exam&&!confirm('退出将放弃本次未交卷的作答。确定退出？'))return;go(arg);break;
   case 'read':markRead(n);write=keep=true;break;
   case 'day':state.days[n]=now();write=true;break;
   case 'lesson':$('view').innerHTML='<span id="lessonView"></span>'+btn('回到今天','go:今日')+[n*2-1,n*2].map(i=>note(topic(i))).join('');window.scrollTo(0,0);return;
   case 'daily':{
    const dayNum=Math.max(1,Math.min(14,day(now())-day(state.started)+1));
    const i=Array.from({length:dayNum},(_,k)=>k+1).find(k=>!state.days[k])||dayNum;
    begin(practiceFor([2*i-1,2*i]));break;
   }
   case 'due':begin(practiceFor(due().map(t=>t.id)));break;
   case 'topic':begin(practiceFor([n]));break;
   case 'group':{
    const name=[...new Set(data.topics.map(t=>t.group))][n];
    begin(practiceFor(data.topics.filter(t=>t.group===name).map(t=>t.id)));break;
   }
   case 'all':case 'random':{
    const qs=practiceFor(data.topics.filter(t=>!t.extra).map(t=>t.id));
    begin(op==='all'?qs:shuffle(qs).slice(0,10));break;
   }
   case 'one':begin([qBy(arg)]);break;
   case 'stars':begin(data.questions.filter(x=>state.stars[x.id]?.value));break;
   case 'wrong':begin(mistakes());break;
   case 'star':state.stars[arg]={time:Math.max(now(),(state.stars[arg]?.time||0)+1),value:!state.stars[arg]?.value};write=keep=true;break;
   case 'pick':
    if(exam)exam.picks[q.id]=n;
    else if(choice==null){choice=n;const a=record(q,n,now());if(a.ok&&state.done[q.topic])markRead(q.topic);write=true}
    keep=true;break;
   case 'next':case 'jump':at=op==='next'?at+1:n;choice=null;break;
   case 'exam':tab='模拟';begin(data.questions.filter(x=>x.form===arg));exam={form:arg,picks:{},end:now()+1800000};timer=setInterval(tick,500);break;
   case 'finish':if(!confirm('已答 '+Object.keys(exam.picks).length+' 题，未答计零分。确认交卷？'))return;finish();write=true;break;
   case 'review':review=state.exams[n];break;
   case 'file':{const name=Object.keys(data.files)[n];download(name,bytes(data.files[name]));return}
   case 'export':download('study-'+now()+'.sklog',await sealLog(JSON.stringify(state)));return;
   default:return;
  }
  if(write)await save();
  render();
  if(keep)document.querySelectorAll('#view details').forEach((x,i)=>x.open=!!active[i]);
  window.scrollTo(0,keep?scroll:0);
 }catch(err){$('notice').textContent='未保存。'+err.message+' 请重新解锁。';window.scrollTo(0,0)}
 finally{busy=false}
}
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
$('space').onclick=e=>{const b=e.target.closest('button[data-act]');if(!b)return;if(b.dataset.act.startsWith('book:')){const [,n,t]=b.dataset.act.split(':');showSection(n,t);return}act(b.dataset.act)};
$('nav').onkeydown=e=>{
 const buttons=[...$('nav').querySelectorAll('button')],i=buttons.indexOf(e.target);
 const to={ArrowLeft:(i+buttons.length-1)%buttons.length,ArrowRight:(i+1)%buttons.length,Home:0,End:buttons.length-1}[e.key];
 if(to!==undefined){e.preventDefault();buttons[to].focus()}
};
window.addEventListener('beforeunload',e=>{if(exam){e.preventDefault();e.returnValue=''}});
// The book is distributed separately so reading never blocks a quiz or a save.
const topicSections={1:['1.2','2.4'],2:['2.3'],5:['4.3','4.9'],6:['4.10'],7:['8.4'],8:['8.5'],9:['8.7'],12:['7.8'],13:['9.4'],14:['9.4'],18:['6.4'],19:['6.5'],20:['6.3'],21:['3.7'],22:['5.3'],23:['6.5']};
const readerVersion='c51ed9af1e5c53f35dee793e';
let readerKey,readingTopic;
const openParts=new Map();
function readingLinks(t){
 const sections=topicSections[t.id]||[];
 const links=t.ref.match(/[A-Z]/g).filter(k=>k!=='O').map(link);
 const buttons=sections.map(n=>btn('站内读 §'+n,'book:'+n+':'+t.id,'readBtn')).join('');
 return buttons+(links.length?' <small>外部来源　'+links.join(' · ')+'</small>':'');
}
async function fetchReading(part){
 const id='/tools/sk/cached/'+readerVersion+'/'+part;
 let disk;
 async function unpack(buf){
  const payload=new Uint8Array(buf);
  const gzip=await crypto.subtle.decrypt({name:'AES-GCM',iv:payload.slice(0,12)},readerKey,payload.slice(12));
  const plain=new Blob([gzip]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(plain).json();
 }
 try{
  disk=await caches.open('sk-reader-v1');
  const cached=await disk.match(id);
  if(cached)return await unpack(await cached.arrayBuffer());
 }catch{ /* Restricted browser storage or a stale entry. */ }
 const r=await fetch('/api/site/config?study=1&read='+encodeURIComponent(part),{
  method:'POST',headers:{'X-Study-Proof':proofForSync},credentials:'omit',redirect:'error',
  cache:'no-store',signal:AbortSignal.timeout(25000)
 });
 if(!r.ok)throw Error('reader');
 const buf=await r.arrayBuffer(),parsed=await unpack(buf);
 if(disk)disk.put(id,new Response(buf)).catch(()=>{});
 return parsed;
}
function readPart(part){
 if(!openParts.has(part))openParts.set(part,fetchReading(part).catch(err=>{openParts.delete(part);throw err}));
 return openParts.get(part);
}
function credit(){
 return '<p class="dim">Fundamentals of Operations Management · © 2024 Azim Abbas &amp; Seyed Goosheh · Fanshawe College<br>依据 <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-NC-SA 4.0</a> 由 EPUB 转排，保留各节单独署名与许可。中文导读由本站编写，供个人复习。'+link('O')+'（外部原站）</p>';
}
let readingSeq=0;
async function showSection(section,topicId,anchor){
 const id=++readingSeq,dialog=$('reader'),pages=$('pages'),select=$('chapters');
 if(!dialog.open){
  readingTopic=topicId?topic(+topicId):null;
  dialog.showModal();
 }
 const summary=readingTopic?'<div class="guide"><small>复习提示 · '+esc(readingTopic.name)+'</small><p>'+esc(readingTopic.body)+'</p>'+
   topicSections[readingTopic.id].map(n=>btn('§'+n,'book:'+n,n===section?'active':'')).join('')+'</div>':'';
 select.disabled=true;
 pages.innerHTML=summary+'<p role="status">正在打开站内教材…</p>';
 dialog.scrollTop=0;
 try{
  const book=await readPart('book');
  if(id!==readingSeq||!dialog.open)return;
  const nums=Object.keys(book);
  if(!book[section])section='1.0';
  const idx=nums.indexOf(section),[title,html,figures]=book[section];
  select.innerHTML=nums.map(n=>'<option value="'+n+'">'+esc(book[n][0])+'</option>').join('');
  select.value=section;select.disabled=false;
  pages.innerHTML=summary+'<div class="original" lang="en">'+html+'</div><div class="row">'+
    (idx?btn('上一节','book:'+nums[idx-1]):'')+(idx<nums.length-1?btn('下一节','book:'+nums[idx+1],'primary'):'')+'</div>'+credit();
  dialog.scrollTop=0;
  if(anchor)[...pages.querySelectorAll('[data-id]')].find(t=>t.dataset.id===anchor)?.scrollIntoView();
  const imgs=pages.querySelectorAll('img[data-figure]');
  if(imgs.length){
   try{
    const parts=await readPart(figures);
    if(id===readingSeq)imgs.forEach(img=>{img.src=parts[img.dataset.figure]});
   }catch{
    if(id===readingSeq)pages.insertAdjacentHTML('afterbegin',btn('插图加载失败，重试','book:'+section));
   }
  }
 }catch{
  if(id===readingSeq)pages.innerHTML=summary+'<p>暂时无法打开站内教材。请检查网络，并使用支持 gzip 解压的新版浏览器。</p>'+btn('重试','book:'+section)+credit();
 }
}
$('reader').onclick=e=>{
 const jump=e.target.closest('[data-section],[data-anchor],[data-act]');
 if(!jump)return;
 e.preventDefault();
 const d=jump.dataset;
 if(d.anchor){[...$('pages').querySelectorAll('[data-id]')].find(t=>t.dataset.id===d.anchor)?.scrollIntoView();return}
 showSection(d.section||d.act.split(':')[1]);
};
$('backToStudy').onclick=()=>$('reader').close();
$('chapters').onchange=e=>showSection(e.target.value);
