(function(){
"use strict";
const $=id=>document.getElementById(id), pct=x=>(x>=0?"+":"")+(x*100).toFixed(2)+"%";
const num=x=>Number(x).toLocaleString("zh-CN",{maximumFractionDigits:4});
const esc=s=>String(s??"").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]));
const read=async u=>{const r=await fetch(u,{cache:"no-store"});if(!r.ok)throw Error(r.status);return r.json();};
const refs={sz399006:["创业板指","159915"],sh000688:["科创50","588000"]}, names={entry:"买入",reduce:"减仓",line_exit:"清仓"};
let replay,report,privateData,count=16;
const charts={};
function tile(l,x,h=""){return '<div class="tile"><span>'+esc(l)+'</span><strong>'+esc(x)+'</strong><small>'+esc(h)+'</small></div>';}
function today(){
 const d=report?.data;
 $("session").textContent=d?"行情 "+d.dataDate+" · "+({current:"已核验",source_pending:"待行情核验",failed:"刷新异常"}[d.state]||d.state):"历史复核 "+replay.meta.end+" · 在线快照待更新";
 $("session").dataset.bad=d?.state==="current"?"no":"yes";
 $("next-session").textContent=d?.next?"下一交易日 "+d.next:"";
 $("signals").innerHTML=d?tile("市场状态",d.regime,d.bothUnder?"两只指数双破":d.bothAbove?"两只均守住20日线":"单边破线观察")
   +Object.entries(refs).map(([k,[name]])=>tile(name,num(d.entry[k].amountRatio)+"×","日涨幅 "+pct(d.entry[k].return)+" · 门槛 "+d.entry[k].floor+"× / +2%")).join("")
   +tile("开盘点位复核",d.openingDate||"等待开盘","模拟成交以次日核验的开盘报价为准"):tile("市场状态","等待在线计算","已验收的历史回测可查看");
 const p=privateData?.report;
 if(!p){$("plans").innerHTML='<p class="secondary">登录控制台查看执行计划和个人持仓。</p>';return;}
 $("plans").innerHTML=[[p.actual,"主策略实际账本"],[p.main,"主策略模拟"],[p.shadow,"影子模拟"]].map(([a,label])=>{
   const e=a.last;const list=Object.entries(a.positions).map(([k,v])=>k+" "+num(v)+"份").join("、")||"空仓";
   const status=e?(a.log.some(i=>i.signal===e.date&&i.status==="开盘模拟成交")?"已模拟成交":"信号 "+e.action):"等候信号";
   return '<div class="plan-row"><strong>'+esc(label+" · "+status)+'</strong><p class="secondary">'+esc(list+(e?" · "+e.date+" 信号 / "+e.due+" 计划开盘":" · 破线计数 "+a.count))+'</p>'+
     (e?'<div class="items">'+e.orders.map(q=>'<span>'+esc(q.code+" "+q.action+" "+num(q.qty)+"份")+'</span>').join("")+'</div>':'')+'</div>';
 }).join("");
}
function select(){
 const c=$("signal-select").value,a=$("arm-select").value,f=$("fund-select").value;
 return {c,a,f,rows:replay.orders.filter(x=>x[1]===refs[c][0]&&x[2]===a&&x[3]===f)};
}
function chart(id,dates,series,extra={}){
 const e=$(id);
 if(!window.echarts){e.textContent="图表库加载失败，可查看成交列表。";return;}
 if(!charts[id]){e.textContent="";charts[id]=echarts.init(e);}
 charts[id].setOption({animation:false,legend:{top:3,textStyle:{color:"#818f85"}},
  tooltip:{trigger:"axis",confine:true},grid:{left:55,right:25,top:40,bottom:38},
  xAxis:{type:"category",boundaryGap:false,data:dates,axisLabel:{color:"#73857c"}},
  yAxis:{scale:true,axisLabel:{color:"#73857c"},splitLine:{lineStyle:{color:"rgba(122,151,137,.25)"}}},
  series,...extra},true);
}
function prices(){
 const {c,a,f,rows}=select(), base=replay.charts[f]||[], tail=report?.data?.quoteTail?.[f]||[];
 const mp=new Map(base.map(q=>[q[0],q]));
 if(tail.length){
   const x=mp.get(tail[0][0]);
   if(x)for(const q of base)if(q[0]<x[0])mp.set(q[0],[q[0],q[1]*tail[0][1]/x[1],q[2]]);
   for(const q of tail)mp.set(q[0],q);
 }
 const out=[...mp.values()].sort((a,b)=>a[0].localeCompare(b[0]));
 const points={entry:[],reduce:[],line_exit:[],signal:[]};
 const adjustedOpen=(date,price)=>{const [,adjusted,close]=mp.get(date);return +(price*adjusted/close).toFixed(4);};
 for(const x of rows){
   if(mp.has(x[4])) points[x[6]].push([x[4],adjustedOpen(x[4],x[8]),x[8]]);
   if(mp.has(x[5])) points.signal.push([x[5],mp.get(x[5])[1]]);
 }
 const liveLog=privateData?.config.source===c?privateData.report?.[a==="主策略"?"main":"shadow"]?.log:[];
 for(const x of liveLog||[]){
   if(x.code!==f||x.qty<1||!mp.has(x.date))continue;
   const k={买入:"entry",减仓:"reduce",清仓:"line_exit"}[x.action];
   if(k){
     points[k].push([x.date,adjustedOpen(x.date,x.price),x.price]);
     if(mp.has(x.signal))points.signal.push([x.signal,mp.get(x.signal)[1]]);
   }
 }
 const marker=(k,name,color,symbol)=>({name,type:"scatter",symbol,symbolSize:9,data:points[k],itemStyle:{color}});
 chart("prices",out.map(x=>x[0]),[{name:"拆分调整收盘价",type:"line",showSymbol:false,data:out.map(x=>x[1]),lineStyle:{color:"#248271"}},
  marker("signal","信号日","#979385","emptyCircle"),marker("entry","买入","#b64234","triangle"),
  marker("reduce","减仓","#b07b26","diamond"),marker("line_exit","清仓","#457d92","rect")],
  {dataZoom:[{type:"inside"},{type:"slider",height:14,bottom:3,start:46}]});
 $("chart-note").textContent=refs[c][0]+" · "+a+" · "+replay.funds[f][0]+"。图中圆点标记信号日，成交标记使用复权开盘价，表中使用实际开盘价。";
}
function marketLines(){
 const m=new Map(replay.references.map(x=>[x[0],x]));
 for(const x of report?.data?.referenceTail||[])m.set(x[0],x);
 const q=[...m.values()].sort((a,b)=>a[0].localeCompare(b[0]));
 for(const [id,j,label] of [["star-plot",1,"科创50"],["chip-plot",2,"国证芯片"]]){
   chart(id,q.map(r=>r[0]),[{name:label,type:"line",data:q.map(r=>r[j]),showSymbol:false,lineStyle:{color:"#23796b"}},
    {name:"MA20",type:"line",data:q.map(r=>r[j+2]),showSymbol:false,lineStyle:{color:"#ac8641",type:"dashed"}}]);
 }
}
function compare(){
 const {c,a}=select(), ticker=refs[c][1];
 const chosen=replay.metrics.filter(m=>m[1]===refs[c][0]&&m[2]===a&&[ticker,"BASKET7"].includes(m[3]));
 $("summary").innerHTML=chosen.map(x=>tile(x[0]+" · "+(x[3]==="BASKET7"?"7 ETF 组合":"宽基 ETF"),pct(x[4]),"回撤 "+pct(x[5])+" · 夏普 "+x[6].toFixed(3))).join("");
 const basket=replay.curves[c+"/"+a+"/BASKET7"],base=replay.curves[c+"/"+a+"/"+ticker];
 if(!basket||!base)return;
 let peak=1;
 const dd=basket.map(x=>{peak=Math.max(peak,x[1]);return (x[1]/peak-1)*100;});
 chart("returns",basket.map(x=>x[0]),[{name:"7 ETF 组合",type:"line",data:basket.map(x=>x[1]),showSymbol:false},
   {name:"宽基 ETF",type:"line",data:base.map(x=>x[1]),showSymbol:false},
   {name:"组合回撤",type:"line",data:dd,showSymbol:false,yAxisIndex:1,areaStyle:{opacity:.09}}],
   {yAxis:[{name:"净值",scale:true},{name:"回撤",axisLabel:{formatter:"{value}%"}}]});
}
function orders(){
 const {rows}=select(), ls=rows.slice().reverse();
 $("orders").innerHTML=ls.slice(0,count).map(x=>'<tr>'+[x[5],x[4],names[x[6]],num(x[7]),x[8].toFixed(3),num(x[10]),num(x[11])].map(s=>'<td>'+esc(s)+'</td>').join("")+'</tr>').join("")||
   '<tr><td colspan="7">此组合暂无成交</td></tr>';
 $("more").hidden=ls.length<=count;
}
function init(){
 $("fund-select").innerHTML=Object.entries(replay.funds).map(([id,[name]])=>'<option value="'+id+'">'+esc(name+" "+id)+'</option>').join("");
 $("fund-select").value="515880";
 $("replay-stamp").textContent="已核验 "+replay.meta.scenarios+" 组 · "+replay.meta.fills+" 笔开盘成交 · 截至 "+replay.meta.end;
 $("footer").textContent="构建 "+replay.release+" · 回测截至 "+replay.meta.end+" · 行情以收盘确认，ETF 按开盘报价模拟成交";
 const update=()=>{count=16;prices();compare();orders();};
 ["signal-select","arm-select","fund-select"].forEach(id=>$(id).addEventListener("change",update));
 $("more").onclick=()=>{count+=30;orders();};
 $("refs").addEventListener("toggle",()=>{if($("refs").open)marketLines();});
 $("export").onclick=e=>{
  e.preventDefault();const {f,rows}=select();
  const url=URL.createObjectURL(new Blob(["\ufeff","区间,信号,策略,ETF,成交日,信号日,动作,份额,模拟开盘价,金额,费用,滑点,目标仓位\n",rows.map(r=>r.join(",")).join("\n")],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="dual-etf-"+f+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),500);
 };
 addEventListener("resize",()=>Object.values(charts).forEach(c=>c.resize()));
 today();update();
}
Promise.all([read("/dual-etf/assets/replay.json"),read("/api/dual-etf?op=status").catch(()=>null),read("/api/dual-etf?op=admin").catch(()=>null)])
 .then(([a,b,c])=>{replay=a;report=b;privateData=c;init();})
 .catch(()=>{$("session").textContent="回测数据载入失败，请刷新重试";});
})();
