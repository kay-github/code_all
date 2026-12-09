(function(){
"use strict";
const $=id=>document.getElementById(id), api="/api/dual-etf?op=";
const escape=s=>String(s??"").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));
const funds={"159915":"创业板ETF","588000":"科创50ETF","515880":"通信设备ETF","515050":"5G通信ETF","159819":"人工智能ETF","159890":"云计算ETF","159869":"动漫游戏ETF","515030":"新能源汽车ETF","515790":"光伏ETF"};
const basket=["515880","515050","159819","159890","159869","515030","515790"];
let state,csrf="",draft,pendingRecord;
const setting=$("settings").elements, entry=$("record").elements, text=t=>$("admin-status").textContent=t;
async function request(url,method="GET",data){
 const r=await fetch(url,{method,cache:"no-store",headers:data?{"Content-Type":"application/json","x-csrf-token":csrf}:undefined,body:data?JSON.stringify(data):undefined});
 const v=await r.json();if(!r.ok)throw Error(v.error||"操作失败");return v;
}
const codes=()=>setting.target.value==="anchor"?[setting.source.value==="sz399006"?"159915":"588000"]:basket;
const multipliers={cash:1,annualVol:100,maxWeight:100,commission:10000,minCommission:1,slip:10000};
function holdingInputs(){
 $("holdings").innerHTML=codes().map(c=>'<label>'+escape(c+" "+funds[c])+'<input type="number" min="0" step="1" name="h-'+c+'" value="'+(state.config.holdings[c]||0)+'"></label>').join("");
}
function plans(report,refreshing){
 if(!report){$("admin-plans").textContent="等待行情与账本刷新";return;}
 const due=report.public?.next;
 const opened=report.openingDate;
 $("admin-plans").innerHTML=[[report.actual,"主策略实际账本"],[report.main,"主策略模拟"],[report.shadow,"影子策略模拟"]].map(([ledger,label])=>{
  const e=ledger.last;
  const holdings=Object.entries(ledger.positions).map(([c,q])=>c+" "+q+"份").join("、")||"空仓";
  const pending=!refreshing && e?.date===report.dataDate && e.due===due && (!opened || opened<due) && report.public?.state==="current";
  const fills=ledger.log.slice(-7).reverse().map(r=>'<li>'+escape(r.date+" · "+r.code+" "+r.action+" "+r.qty+"份 @ "+r.price+" · "+(r.status||"实际成交"))+'</li>').join("");
  return '<div class="plan-row"><strong>'+escape(label)+'</strong><p class="secondary">'+escape(holdings+" · 破线计数 "+ledger.count)+'</p>'+
    (pending?'<p>'+escape(e.date+" 信号 · "+e.due+" 拟执行 · "+e.reason)+'</p><ul>'+e.orders.map(o=>'<li>'+escape(o.code+" "+o.name+" "+o.action+" "+o.qty+"份")+'</li>').join("")+'</ul>':
    '<p class="secondary">暂无待开盘计划</p>')+(fills?'<ul>'+fills+'</ul>':'')+'</div>';
 }).join("");
}
function show(){
 const c=state.config;
 $("dashboard").hidden=false;$("login").hidden=true;$("logout").hidden=false;$("preview").hidden=true;
 for(const k of ["source","target"])setting[k].value=c[k];
 for(const k of ["enabled","mainNotify"])setting[k].checked=c[k];
 for(const [k,m] of Object.entries(multipliers))setting[k].value=Math.round(c[k]*m*100)/100;
 setting.reset.checked=false;
 holdingInputs();
 entry.code.innerHTML=codes().map(k=>'<option value="'+k+'">'+escape(k+" "+funds[k])+'</option>').join("");
 if(!entry.date.value||entry.date.value<c.started)entry.date.value=[c.started,state.report?.openingDate||"",state.report?.dataDate||""].sort().at(-1);
 plans(state.report,state.requested);
 const a=state.ledger;
 $("cash-label").textContent=a?"账本现金 "+a.cash.toLocaleString("zh-CN",{maximumFractionDigits:2})+" 元 · "+(Object.entries(a.positions).map(([c,q])=>c+" "+q+"份").join("、")||"空仓"):"等待账本快照";
 $("ledger").innerHTML=state.records.slice().reverse().map(r=>'<tr>'+[r.date,r.code,r.side==="buy"?"买入":"卖出",r.price,r.qty,r.fee].map(v=>'<td>'+escape(v)+'</td>').join("")+'</tr>').join("")||'<tr><td colspan="6">尚未录入实际成交</td></tr>';
 $("alerts").innerHTML=state.receipts.map(r=>'<p>'+escape(new Date(r.at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})+" · "+({accepted:"PushPlus 已受理",sending:"提交中",uncertain:"结果待核对"}[r.state]||r.state)+" · "+escape(r.id))+'</p>').join("")||"<p>尚无提醒记录</p>";
 text("账本版本 "+state.portfolioVersion+" · "+c.started+" 启用"+(state.requested?" · 刷新已排队":""));
}
async function load(){state=await request(api+"admin");show();}
async function auth(){
 try{const x=await request("/api/site/auth");if(x.authenticated){csrf=x.csrf;await load();return;}}catch(e){text(e.message);}
 $("login").hidden=false;$("dashboard").hidden=true;$("logout").hidden=true;text("使用主站管理员密码登录");
}
$("login").onsubmit=async e=>{e.preventDefault();try{
 const x=await request("/api/site/auth","POST",{password:$("password").value});csrf=x.csrf;$("password").value="";await load();
}catch(x){text(x.message);}};
$("logout").onclick=async()=>{try{await request("/api/site/auth","DELETE",{});csrf="";await auth();}catch(x){text(x.message);}};
for(const field of ["source","target"])setting[field].onchange=holdingInputs;
$("settings").oninput=()=>{draft=null;$("preview").hidden=true;};
$("settings").onsubmit=e=>{
 e.preventDefault();const c={};
 for(const k of ["source","target"])c[k]=setting[k].value;
 for(const k of ["enabled","mainNotify"])c[k]=setting[k].checked;
 for(const [k,m] of Object.entries(multipliers))c[k]=Number(setting[k].value)/m;
 c.holdings=Object.fromEntries(codes().map(k=>[k,Number(setting.namedItem("h-"+k).value)]).filter(([,n])=>n>0));
 draft={revision:state.revision,config:c,reset:setting.reset.checked};
 $("preview-text").textContent=(draft.reset?"建立新账本 · ":"保存现有账本设置 · ")+(c.source==="sz399006"?"创业板指":"科创50")+" · "+(c.target==="basket"?"7只细分ETF":"同指数ETF")+" · "+(c.enabled?"启用":"暂停")+" · 主策略提醒"+(c.mainNotify?"开启":"关闭");
 $("preview").hidden=false;
};
$("apply").onclick=async()=>{if(!draft)return;try{state=await request(api+"save","POST",draft);show();text("设置已保存 · 刷新已排队");}catch(x){text(x.message);}};
$("cancel").onclick=()=>{draft=null;$("preview").hidden=true;};
$("record").onsubmit=async e=>{
 e.preventDefault();const r={};for(const k of ["date","code","side"])r[k]=entry[k].value;
 for(const k of ["qty","price","fee"])r[k]=Number(entry[k].value);
 const signature=JSON.stringify([state.portfolioVersion,r]);
 if(pendingRecord?.signature!==signature)pendingRecord={signature,id:crypto.randomUUID()};
 try{state=await request(api+"record","POST",{revision:state.revision,id:pendingRecord.id,record:r});pendingRecord=null;entry.qty.value="";entry.price.value="";show();text("已登记成交");}
 catch(x){text(x.message);}
};
$("refresh").onclick=async()=>{try{state=await request(api+"refresh","POST",{});show();text(state.dispatched?"已启动刷新任务":"刷新已排队，定时任务运行后更新");}catch(x){text(x.message);}};
$("test").onclick=async()=>{try{const x=await request(api+"test","POST",{id:crypto.randomUUID()});await load();text(x.result==="accepted"?"PushPlus 已受理演练提醒":"演练提醒状态 "+x.result);}catch(e){text(e.message);}};
auth();
})();
