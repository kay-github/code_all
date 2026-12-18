"""Reports are views of a single verified build, never handwritten market conclusions."""
from __future__ import annotations
import html
import json
import copy
import json as _json
from pathlib import Path
from v2_common import INDEX as _INDEX

def render(a,folder):
    folder=Path(folder)
    data={k:v for k,v in a.items() if k not in ('pools','families','raw_manifest')}
    data['pools']={k:{**v,'series':v['series'][-100:]} for k,v in a['pools'].items()}
    data['families']={k:{z:y for z,y in v.items() if z!='series'} for k,v in a['families'].items()}
    data['exchange']=copy.deepcopy(a['exchange'])
    for item in data['exchange']['instruments'].values():
        item['series']=item['series'][-100:]
        item.get('tracking',{}).pop('series',None)
    for item in data['exchange'].get('families',{}).values():item.pop('series',None)
    data['exchange'].get('tracking',{}).pop('series',None)
    data['exchange']['series']=data['exchange']['series'][-100:]
    payload=json.dumps(data,ensure_ascii=False,allow_nan=False).replace('</','<\\/')
    page=(TEMPLATE.replace('__DATA__',payload).replace('__FOCUS_BLOCK__',FOCUS_BLOCK).replace('__END__',html.escape(a['end']))
          .replace('__BUILD__',html.escape(a['build_id']))
          .replace('__INDEX__',_json.dumps(_INDEX,ensure_ascii=False).replace('</','<\\/')))
    (folder/'report.html').write_text(page,encoding='utf-8')
    phases=''.join('<tr>'+''.join(f'<td>{html.escape(str(p[x]))}</td>' for x in ['label','start','end'])+
                   f'<td>{p["flow"]:+,.1f} 亿</td><td>{p["valid_observations"]}/{p["expected_observations"]}</td></tr>' for p in a['history_phases'])
    ev=a['pools']['core15']['evaluation']
    cycle=page.split('<main>')[0]+f'''<main>
    <div class="eyebrow">历史复盘 · 与当日追踪共用构建 {html.escape(a['build_id'])}</div>
    <h1>ETF 通道变化的历史底稿</h1><p class="lead">截至 {html.escape(a['end'])}，当前核心15只回溯；区间名称仅供展示，不作为状态引擎的先验。</p>
    <div class="notice">旧版“国家队成本、浮亏、实现收益”已撤回。份额净变化无法还原同一账户的库存与成交批次，也看不到全部二级市场换手。</div>
    <section><h2>统一口径后的区间估算</h2><div class="scroll"><table><thead><tr><th>区间</th><th>起点</th><th>终点</th><th>有效观测净申赎估算</th><th>有效/预期基金日</th></tr></thead><tbody>{phases}</tbody></table></div>
    <p class="note">金额单位：亿元。份额使用原生交易单位，不复权价格；510310 在 2024-09-23 按官方 0.49977589 合并比例转换前日份额。缺失不算0，未登记的疑似份额行动隔离。当前核心池回溯存在样本选择偏差。</p></section>
    <section><h2>历史回放检验的边界</h2><p>核心池形成 {ev['n']} 个可观察后续10日的持续流出事件。后续资金持续性代理命中 {ev['proxy_hits']} 次。它不是国家队身份识别准确率，也不是交易胜率。</p>
    <p>规则仅使用当天及此前数据；当前回放使用事后修订日线，并未伪称保留了历史每一天的原始发布版本。新版本起保存原始快照及每次修订，之后才能检验真实发布时点的效果。</p></section>
    <section><h2>不再作为判据的旧推论</h2><ul><li>成本线以下不会卖。</li><li>上涨才派发、下跌赎回不是派发。</li><li>只盯一只ETF没有死角。</li><li>根据复权均价比推算一个系数，单边缩放历史份额。</li><li>规模变化或份额下降能够直接确认买卖主体。</li></ul></section>
    <a href="/gjd/">返回当日追踪</a></main></body></html>'''
    (folder/'cycle.html').write_text(cycle.replace('href="#','href="/gjd/#').replace('<title>国家队 ETF 追踪 · ','<title>ETF通道历史复盘 ').replace('<button id="themeToggle"','<button onclick="window.ToolSiteTheme?.toggle()"'),encoding='utf-8')
    segmeta=json.dumps(dict(build_id=a['build_id'],end=a['end'],
        members=[dict(code=c,name=a['instruments'][c]['name'],family=a['instruments'][c]['family'])
                 for c in a['pools']['core15']['members']]),
        ensure_ascii=False,separators=(',',':')).replace('</','<\\/')
    head=(page.split('<main>')[0]
          .replace('<title>国家队 ETF 追踪 · ','<title>分段活跃度 · ETF通道追踪 ')
          .replace('href="#','href="/gjd/#')
          .replace('<button id="themeToggle"','<button onclick="window.ToolSiteTheme?.toggle()"')
          .replace('</style></head>',SEGMENTS_CSS+'</style></head>'))
    segments=(head+'<main>'+SEGMENTS_BODY.replace('__BUILD__',html.escape(a['build_id']))
              .replace('__END__',html.escape(a['end']))+'</main>'
              +'<script type="application/json" id="segmeta">'+segmeta+'</script>'
              +'<script>'+SEGMENTS_JS+'</script></body></html>')
    (folder/'segments.html').write_text(segments,encoding='utf-8')

FOCUS_BLOCK=r'''<section id="focus" class="focus-hero" aria-labelledby="productTitle">
<div class="dashboard-intro">
<h1 id="productTitle">正式数据 <time class="focus-date mono" datetime="__END__">__END__</time></h1>
<span id="builtTime"></span>
</div>
<div id="pulseLive" class="pos-preview" hidden></div>
<div id="positionPreview" class="pos-preview" hidden></div>
<div class="focus-grid pos-grid" id="positions">
<section class="focus-card" aria-labelledby="posTitle">
<div class="focus-card-head"><h2 id="posTitle">本轮资金与持仓推算</h2><a href="#inventory" class="focus-more" id="posLink">9·24 走势 ↓</a></div>
<div class="pos-tiers" id="posTiers" role="group" aria-label="选择放量留存门槛，切换指数结构" hidden>
<button id="posT18" aria-pressed="true"></button><button id="posT15" aria-pressed="false"></button><button id="posT20" aria-pressed="false"></button></div>
<div class="pos-kpis" id="posKpis" aria-live="polite"></div>
<div id="pulsePanel" aria-live="polite"></div>
<p class="note pos-scope">上轮汇金两家披露持仓折合 10 份。三档均为各类资金留存估算，身份未知。点选上方门槛可切换指数结构。</p>
<div class="pos-tools"><div role="group" aria-label="走势对照方式"><button id="posCompare" aria-pressed="true">三档留存</button><button id="posDetail" aria-pressed="false">所选档明细</button><button id="posAugChart" aria-pressed="false">脉冲对照</button></div><small id="posWindow"></small></div>
<div class="pos-legend" id="posLegend"></div>
<div class="dashboard-chart" id="posChart" role="slider" aria-label="放量留存走势，左右键切换交易日" aria-valuemin="1" tabindex="0"></div>
<div class="trend-reader" id="posReader"><button type="button" id="posPrev" aria-label="前一天持仓估算">‹</button><output id="posDay"></output><button type="button" id="posNext" aria-label="后一天持仓估算">›</button></div>
<p id="posWarning" class="note" role="status"></p>
<details><summary>估算方法、取值范围与逐日数据</summary><div class="pos-method" id="posMethod"></div>
<p class="note"><a href="/tools/national-team-etf/data/position.csv" download>逐日推算 CSV</a>　<a href="/tools/national-team-etf/data/position-reference.json" download>四期基准及报告来源</a></p></details>
</section>
<section class="focus-card" id="posMix" aria-labelledby="posMixTitle">
<div class="focus-card-head"><h2 id="posMixTitle">资金与持仓结构</h2><span class="note" id="posScope">恒价权重 · 指数</span></div>
<div class="pos-switch" role="group" aria-label="指数结构口径">
<button id="posRetained" aria-pressed="true">放量留存</button><button id="posAug" aria-pressed="false">含脉冲</button><button id="posWindowMix" aria-pressed="false">窗口净增</button><button id="posExpanded" aria-pressed="false">同步净增</button>
<button id="posNeutral" aria-pressed="false">原中性</button><button id="posPulse" aria-pressed="false">10只放量</button><button id="posReference" aria-pressed="false">上轮披露</button><button id="posChannel" aria-pressed="false">全部通道</button>
</div>
<div id="posBreakdown" aria-live="polite"></div>
<p class="note" id="posBasis"></p>
<details><summary>所选口径包含哪些 ETF</summary><div class="pos-members" id="posMembers"></div></details>
</section>
</div><section class="focus-card" id="bookCard" aria-labelledby="bookTitle">
<div class="focus-card-head"><h2 id="bookTitle">持仓成本与盈亏</h2><span class="note" id="bookScope"></span></div>
<div class="pos-tools"><div role="group" aria-label="账本范围"><button id="bookDaily">日线留存</button><button id="bookAug">含脉冲试算</button></div><div role="group" aria-label="账本曲线"><button id="bookCost">成本与市值</button><button id="bookPnl">盈亏走势</button></div></div>
<div id="bookKpi" class="pos-kpis"></div>
<div id="bookLegend" class="pos-legend"></div>
<div id="bookChart" class="dashboard-chart" role="slider" aria-label="模拟账本，左右键切换交易日" aria-valuemin="1" tabindex="0"></div>
<div class="trend-reader"><button id="bookPrev" aria-label="前一交易日">‹</button><output id="bookDay"></output><button id="bookNext" aria-label="后一交易日">›</button></div>
<details><summary>模拟账本怎么算</summary><p class="note">从 7 月 15 日收盘起，按所选门槛逐日重算。指数留存增加时按当日入选 ETF 正增量分配，减少时按已有持仓比例减记，使用各自当天成交均价和移动平均成本。收盘市值按收盘价计。浮盈亏是市值减剩余成本，累计盈亏另含已实现损益。未计分红、税费及滑点。早期份额有反推值，含脉冲试算自 11 月 4 日起，之前沿用日线。仅为情景模拟，无法识别账户真实成本。</p></details>
</section>
<section id="responseCard" class="focus-card" aria-labelledby="responseTitle">
<div class="focus-card-head"><h2 id="responseTitle">承接效率与市场接力</h2><span class="note" id="responseScope"></span></div>
<div class="response-grid" id="responseStats"></div>
<p class="note" id="responseNote"></p>
<div class="pos-switch" role="group" aria-label="对照指标"><button id="resBp">每百亿涨跌</button><button id="resRet">五日涨跌</button><button id="resNet">五日申赎</button><button id="resRest">剔除最强日</button></div>
<div class="pos-tools"><div role="group" aria-label="每百亿涨跌的申赎范围"><button id="resWindow">放量窗口</button><button id="resFull">全部通道</button></div><div role="group" aria-label="9·24 对照范围"><button id="resEvent">9·24 前后</button><button id="resSame">建仓同期</button></div></div>
<div class="pos-legend" id="responseLegend"></div>
<div id="responseChart" class="dashboard-chart" role="slider" tabindex="0" aria-valuemin="1" aria-label="承接效率走势对照，左右键逐日查看"></div>
<div class="trend-reader"><button id="resPrev" aria-label="前一交易日">‹</button><output id="resDay"></output><button id="resNext" aria-label="后一交易日">›</button></div>
<div id="resMarkers" class="pos-tools"><small>上轮关键日</small><div><button id="resA">9·24 转强</button><button id="resB">10·22 短期</button><button id="resC">11·11 持续</button></div></div>
<p class="note" id="resInfo"></p>
<details><summary>怎样判断市场自主上涨</summary>
<p class="note">每百亿涨跌 = 沪深 300 五日涨跌幅 ÷ 五日正流入金额（百亿元）。先合计当日入选 ETF 净申赎，再加总正值日。低于 100 亿时断线。交易所份额差乘当日均价，历史 12 只逐步扩充至 15 只，不叠加分时脉冲。门槛跟随上方持仓选择，范围按钮只改变每百亿曲线。</p>
<p class="note">承压指五日放量正流入 ≥ 100 亿且沪深 300 未涨。过去 20 日内承压，当前五日沪深 300 涨 ≥ 2%，沪深 300、创业板、科创 50、中证 500、中证 1000 至少四个上涨时，每百亿涨 ≥ 1% 记为响应转强，全部通道五日净流入 ≤ 0 记为短期接力。</p>
<p class="note">连续三日满足二十日沪深 300 涨 ≥ 3%、至少四个指数上涨、全部通道二十日净流入 ≤ 0，记为持续接力。三项独立判断。剔除最强日取其余四日复合涨幅。上轮关键日按 1.8 倍标注。上轮改用按业务日核对的交易所份额，9 月 24 日每百亿涨幅修正为 1.92%。此处信号不改写上方持仓。信号只描述同期现象，无法确认买方身份或预测收益。</p>
</details>
</section>
<div class="focus-grid overview-grid">
<section id="inventory" class="focus-card" aria-labelledby="inventoryTitle">
<div class="focus-card-head"><h2 id="inventoryTitle">核心 15 只 ETF 存量</h2><span class="note">恒价折算 · 份</span></div>
<div class="inventory-dual" id="inventoryDual" aria-label="标准刻度与正式修正刻度"></div>
<p class="note dashboard-scope">ETF通道估算 · 非国家队实名仓位</p>
<figure aria-labelledby="inventoryTrendTitle">
<figcaption class="inventory-trend-head"><span id="inventoryTrendTitle">份额走势</span>
<span class="inventory-periods" role="group" aria-label="存量走势区间">
<button type="button" id="inventoryHistoryButton" aria-controls="inventoryTrend" aria-pressed="true">9·24 至今</button>
<button type="button" id="inventoryCycleButton" aria-controls="inventoryTrend" aria-pressed="false">仅看本轮</button>
<button type="button" id="inventoryCompareButton" aria-controls="inventoryTrend" aria-pressed="false">同期对比</button>
</span></figcaption>
<div id="inventoryLegend" class="trend-legend inventory-trend-legend"></div>
<div class="dashboard-chart" id="inventoryTrend" role="slider" tabindex="0" aria-label="按交易日查看份额，左右键切换日期" aria-valuemin="1"></div>
<div class="trend-reader" id="trendReader">
<button type="button" id="prevDay" aria-label="上一交易日">‹</button>
<output id="trendValue"></output>
<button type="button" id="nextDay" aria-label="下一交易日">›</button>
</div>
<p class="note inventory-trend-note" id="inventoryTrendNote" aria-live="polite"></p>
</figure>
<div class="inventory-details"><details><summary>起点、净增与计算口径</summary>
<p id="inventorySummary" class="lead"></p>
<div class="inventory-kpis" id="inventoryKpis"></div>
<div id="inventoryGauge" class="inventory-gauge"></div>
<p id="inventoryStage" class="focus-stage"></p>
<p class="note" id="inventoryBasis"></p>
<div id="inventoryMethod"></div>
<p class="note">“份”为归一化刻度。本轮净新增＝当前总存量减起点存量，已计入净减少。</p></details>
<details><summary>最近交易日的存量刻度</summary><div class="scroll"><table><thead><tr><th>业务日</th><th>标准刻度 / 份</th><th>正式修正 / 份</th><th>本轮净新增 / 份</th><th>相对上一轮</th></tr></thead><tbody id="inventoryDays"></tbody></table></div>
<p class="note">标准刻度为换手率反推历史序列；正式修正只在 15 只交易所正式份额齐全的日期显示，不插值、不并入标准序列。</p>
<p class="note"><a href="/tools/national-team-etf/data/inventory.csv" download>下载存量 CSV</a></p></details></div>
</section>
<section class="focus-card flow-overview" id="flowOverview" aria-labelledby="focusHeadline">
<div class="focus-card-head"><h2 id="focusHeadline">当日资金动向</h2><span class="pill" id="focusStage">交易所正式份额</span></div>
<div class="headline-metric"><span id="focusDirection">正式份额加载中</span><strong class="focus-amount" id="focusAmount"></strong></div>
<p class="lead" id="focusSubline"></p>
<div id="shareFacts"></div>
<figure aria-labelledby="flowTrendTitle">
<figcaption id="flowTrendTitle">最近 15 个交易日 <span>估算净申赎 · 亿元</span></figcaption>
<div class="dashboard-chart" id="flowTrend" role="slider" tabindex="0" aria-label="按交易日查看净申赎，左右键切换日期" aria-valuemin="1"></div>
<div class="trend-legend flow-legend"><span><i></i>净申购</span><span><i></i>净赎回</span></div>
<div class="trend-reader" id="flowReader">
<button type="button" id="prevFlow" aria-label="查看前一日净申赎">‹</button>
<output id="flowValue"></output>
<button type="button" id="nextFlow" aria-label="查看后一日净申赎">›</button>
</div>
<p class="note">根据交易所份额变动与当日均价估算，缺失日留空。</p>
</figure>
</section>
</div>
<div class="focus-grid focus-breakdown">
<section id="focusMovers" class="focus-card" aria-labelledby="focusMoversTitle">
<div class="focus-card-head"><h2 id="focusMoversTitle">哪些 ETF 贡献最大</h2><a class="focus-more" href="#official">全部 15 只</a></div>
<p class="note">当日净申购与净赎回各取前三 · 亿元</p>
<div id="focusBars"></div>
<details id="interpretation" class="focus-insight"><summary>指数净申赎明细</summary><ul id="interpretationRows"></ul></details>
<details><summary>前日、近 5 日与份额变化</summary>
<div class="scroll desktop-core"><table><thead><tr><th>ETF / 家族</th><th>当日 / 亿</th><th>前日 / 亿</th><th>5日累计 / 亿</th><th>份额变化%</th><th>连续</th></tr></thead><tbody id="focusRows"></tbody></table></div>
<div id="focusMobile" class="mobile-cards"></div></details>
</section>
<section id="inventoryMixCard" class="focus-card inventory-mix" aria-labelledby="inventoryMixTitle">
<div class="focus-card-head"><h2 id="inventoryMixTitle">核心 ETF 存量构成</h2><span class="note mix-date">标准刻度 · 恒价口径</span></div>
<div id="inventoryMix"></div>
</section>
</div>
</section>'''

TEMPLATE=r'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="gjd-build-id" content="__BUILD__"><title>国家队 ETF 追踪 · __END__</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%230e639c'/%3E%3Cpath d='M6 23l6-7 4 4 9-11' stroke='white' stroke-width='2.5' fill='none'/%3E%3C/svg%3E">
<script src="/assets/site-theme.js"></script><link rel="stylesheet" href="/assets/workspace-theme.css">
<style>
:root{--bg:#f1f5f9;--surface:#fff;--inset:#edf2f7;--line:#dce4ed;--text:#172536;--muted:#64748b;--accent:#2563eb;--group-bg:#e6edf5;--group-text:#334155;--red:#d8404d;--green:#16845d;--amber:#996308}
@media(prefers-color-scheme:dark){:root:not([data-site-theme="light"]){--bg:#0e1520;--surface:#172231;--inset:#111c2b;--line:#2c3d50;--text:#e3ebf4;--muted:#a3b1c3;--accent:#79b2ff;--group-bg:#233247;--group-text:#c8d8ea;--red:#ff7b85;--green:#5ac69c;--amber:#edc170}}
:root[data-site-theme="dark"]{--bg:#0e1520;--surface:#172231;--inset:#111c2b;--line:#2c3d50;--text:#e3ebf4;--muted:#a3b1c3;--accent:#79b2ff;--group-bg:#233247;--group-text:#c8d8ea;--red:#ff7b85;--green:#5ac69c;--amber:#edc170}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif}main,header{max-width:1260px;margin:auto;padding:22px 24px}header{display:flex;justify-content:space-between;gap:12px;align-items:center;border-bottom:1px solid var(--line)}nav{display:flex;flex-wrap:wrap;gap:14px}a{color:var(--accent)}h1{font-size:clamp(25px,4vw,36px);line-height:1.3;margin:8px 0 12px;letter-spacing:-.7px}h2{font-size:20px;margin:0 0 10px}h3{font-size:16px;margin:16px 0 8px}.eyebrow{font-size:12px;letter-spacing:1px;color:var(--muted)}.lead{color:var(--muted);max-width:880px}.notice{padding:14px 16px;border-left:3px solid var(--amber);background:var(--surface);border-radius:8px;color:var(--amber);margin:18px 0}.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:20px 0}.kpi,section{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:18px}.kpi .value{font:700 clamp(23px,3vw,30px)/1.4 ui-monospace,monospace;font-variant-numeric:tabular-nums}.kpi .label,.note{color:var(--muted);font-size:12px}.note{margin-top:10px;overflow-wrap:anywhere}section{margin:16px 0}.up{color:var(--red)}.dn{color:var(--green)}.risk{color:var(--amber)}.mono{font-family:ui-monospace,monospace;font-variant-numeric:tabular-nums}.pill{display:inline-block;background:var(--inset);border:1px solid var(--line);border-radius:5px;padding:2px 7px;font-size:12px;white-space:normal}.tools{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0}input,select,button{font:inherit;color:var(--text);background:var(--surface);border:1px solid var(--line);border-radius:7px;min-height:44px;padding:8px 12px}input{min-width:0;flex:1}button{cursor:pointer}button:hover{border-color:var(--accent)}:focus-visible{outline:3px solid var(--accent);outline-offset:3px}.scroll{overflow:auto;max-width:100%}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:right;padding:10px 8px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}th{font-size:12px;color:var(--muted);background:var(--inset);white-space:nowrap}td:first-child,th:first-child{text-align:left}td{white-space:nowrap}td.name{max-width:220px;white-space:normal;min-width:130px}small{display:block;color:var(--muted);font-size:11px;white-space:normal}details{border-top:1px solid var(--line);margin:10px 0;padding-top:10px}summary{cursor:pointer;min-height:44px;padding:10px 0;font-weight:600}svg{width:100%;height:200px;display:block}.legend{display:flex;gap:15px;color:var(--muted);font-size:12px}.statusline{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.twocol{display:grid;grid-template-columns:1fr 1fr;gap:16px}.empty{padding:20px;color:var(--muted)}footer{font-size:12px;color:var(--muted);padding:20px 0 60px;overflow-wrap:anywhere}.mobile-cards{display:none}.cardrow{padding:12px 0;border-bottom:1px solid var(--line)}.cardmetrics{display:grid;grid-template-columns:1fr 1fr;gap:5px 12px;margin-top:8px}.cardmetrics span{font-size:13px}.cardmetrics small{font-size:11px}
@media(max-width:760px){header,main{padding:16px}header{align-items:flex-start;flex-direction:column}.kpis{grid-template-columns:1fr 1fr}.twocol{grid-template-columns:1fr}.desktop-core{display:none}.mobile-cards{display:block}input,select{font-size:16px}section{padding:14px}h2{font-size:19px}.tools>*{max-width:100%}.tools input{flex-basis:100%}.name{max-width:140px}nav a{min-height:36px}}
.statusline{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}#intradayRows th:first-child,#intradayRows td:first-child,#postcloseBody th:first-child{text-align:left}.intraday-bad{color:var(--amber)}.intraday-ok{color:var(--muted)}
.inventory-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:18px 0}.inventory-kpis .kpi{min-width:0;background:var(--inset)}.inventory-kpis .value{overflow-wrap:anywhere}@media(max-width:760px){.inventory-kpis{grid-template-columns:1fr}.inventory-kpis .kpi{padding:14px}}
/* ==== v2.3 视觉层：统一 token / 三级层级 / 语义状态 / 交互反馈 ====
   覆盖上方基础样式，基础样式保留作 fallback；不改动任何文案、数据与 id。 */
:root{
  --surface-2:#fbfdff;--row-alt:#f7fafd;--faint:#94a3b8;--line-strong:#cbd8e6;
  --accent-soft:#e8f0ff;--accent-line:#b9d0ff;
  --red-soft:#fdecee;--green-soft:#e7f6ef;--amber-soft:#fdf3dd;--info-soft:#eaf1fd;
  --red-line:#f5c2c7;--green-line:#b6e2ce;--amber-line:#efd99a;
  --shadow:0 1px 2px rgba(16,32,56,.04),0 10px 30px rgba(16,32,56,.07);
  --shadow-sm:0 1px 2px rgba(16,32,56,.045);
  --s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:24px;--s6:32px;--s7:48px;
  --r-card:14px;--r-ctl:9px;--r-pill:999px;--header-h:62px;
}
@media(prefers-color-scheme:dark){:root:not([data-site-theme="light"]){
  --surface-2:#172536;--row-alt:#18263a;--faint:#71859d;--line-strong:#354a63;
  --accent-soft:#16283f;--accent-line:#2b4a70;
  --red-soft:#3a1e26;--green-soft:#12312a;--amber-soft:#332913;--info-soft:#15273f;
  --red-line:#6b3038;--green-line:#255545;--amber-line:#5c4a1f;
  --shadow:0 1px 2px rgba(0,0,0,.22),0 10px 30px rgba(0,0,0,.28);
  --shadow-sm:0 1px 2px rgba(0,0,0,.2);
}}
:root[data-site-theme="dark"]{
  --surface-2:#172536;--row-alt:#18263a;--faint:#71859d;--line-strong:#354a63;
  --accent-soft:#16283f;--accent-line:#2b4a70;
  --red-soft:#3a1e26;--green-soft:#12312a;--amber-soft:#332913;--info-soft:#15273f;
  --red-line:#6b3038;--green-line:#255545;--amber-line:#5c4a1f;
  --shadow:0 1px 2px rgba(0,0,0,.22),0 10px 30px rgba(0,0,0,.28);
  --shadow-sm:0 1px 2px rgba(0,0,0,.2);
}
html{scroll-behavior:smooth}
body{font:14px/1.65 system-ui,-apple-system,"Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
::selection{background:var(--accent-soft);color:var(--text)}
main,header{max-width:1240px;padding:0 var(--s5)}
/* 吸顶导航：全宽背景 + 内容对齐 1240 栅格 */
header{position:sticky;top:0;z-index:50;display:flex;align-items:center;justify-content:space-between;
  gap:var(--s4);min-height:var(--header-h);max-width:none;width:100%;margin:0;
  padding-inline:max(var(--s5),calc((100% - 1240px)/2 + var(--s5)));
  background:var(--surface);border-bottom:1px solid var(--line);box-shadow:var(--shadow-sm)}
@supports(backdrop-filter:blur(1px)){
  header{background:color-mix(in srgb,var(--surface) 88%,transparent);backdrop-filter:blur(14px)}}
header>strong{display:inline-flex;align-items:center;gap:var(--s2);font-size:13.5px;letter-spacing:-.2px;white-space:nowrap}
header>strong .pill{font-size:10.5px;font-weight:600;letter-spacing:.3px;background:var(--accent-soft);border-color:var(--accent-line);color:var(--accent)}
nav{display:flex;align-items:center;justify-content:flex-end;gap:2px;flex-wrap:nowrap;min-width:0;flex:1;
  overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain}
nav::-webkit-scrollbar{display:none}
nav a{display:inline-flex;align-items:center;white-space:nowrap;text-decoration:none;color:var(--muted);
  font-size:12.5px;font-weight:500;padding:6px 11px;border:1px solid transparent;border-radius:var(--r-pill);
  transition:color .18s,background .18s,border-color .18s}
nav a:hover{color:var(--accent);background:var(--accent-soft)}
nav a.is-active{color:var(--accent);background:var(--accent-soft);border-color:var(--accent-line);font-weight:650}
#themeToggle{position:sticky;right:0;flex:0 0 auto;margin-left:var(--s2);min-height:32px;padding:5px 12px;
  font-size:11.5px;font-weight:600;color:var(--muted);background:var(--surface);
  border:1px solid var(--line-strong);border-radius:var(--r-pill)}
#themeToggle:hover{color:var(--accent);border-color:var(--accent);background:var(--accent-soft)}
section[id]{scroll-margin-top:calc(var(--header-h) + var(--s3))}
/* 标题层级：降低 slogan，抬高核心数据 */
.eyebrow{font-size:10.5px;letter-spacing:1.7px;text-transform:uppercase;color:var(--faint);font-weight:650;margin-top:var(--s6)}
h1{font-size:clamp(23px,3vw,31px);line-height:1.3;margin:var(--s3) 0 var(--s2);letter-spacing:-.7px;font-weight:720;color:var(--text)}
h2{font-size:18px;line-height:1.4;margin:0 0 var(--s3);font-weight:700;letter-spacing:-.2px}
h3{font-size:14px;margin:var(--s4) 0 var(--s2)}
.lead{color:var(--muted);max-width:780px;font-size:13.5px;margin:0 0 var(--s5)}
.note,.kpi .label{color:var(--muted);font-size:11.5px;line-height:1.65}
.note{margin-top:var(--s3);overflow-wrap:anywhere}
/* 三级区块：主区块 / 辅助区块 / 焦点区 */
section{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);
  padding:var(--s5);margin:var(--s4) 0;box-shadow:var(--shadow-sm)}
section>h2{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
section>h2::before{content:"";width:3px;height:17px;border-radius:2px;background:var(--accent);flex:0 0 auto}
section>h2 .pill{font-size:11px;font-weight:500}
main>section:not([id]){background:var(--surface-2);box-shadow:none;border-color:var(--line)}
main>section:not([id])>h2{font-size:16px}
main>section:not([id])>h2::before{background:var(--line-strong);height:14px}
#inventory{border-top:3px solid var(--accent);box-shadow:var(--shadow);margin-top:var(--s5);padding-bottom:var(--s4)}
#inventory>h2{font-size:clamp(25px,3.4vw,34px);line-height:1.3;letter-spacing:-1px;font-weight:750;margin:var(--s3) 0 var(--s2)}
#inventory>h2::before{display:none}
#inventoryTitle{margin:var(--s3) 0 var(--s2)}
/* 状态标签：语义配色，一眼区分风险/正常 */
.statusline{display:flex;flex-wrap:wrap;gap:var(--s2);align-items:center;margin:var(--s3) 0}
.pill{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:3px 10px;font-size:11.5px;
  line-height:1.55;font-weight:500;color:var(--muted);background:var(--inset);
  border:1px solid var(--line);border-radius:var(--r-pill);white-space:normal;overflow-wrap:anywhere}
.pill.risk{color:var(--amber);background:var(--amber-soft);border-color:var(--amber-line)}
.risk{color:var(--amber)}
/* 指标卡：统一语言、主次分离、hover 反馈 */
.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--s3);margin:var(--s4) 0}
.kpi{display:flex;flex-direction:column;gap:2px;min-width:0;background:var(--surface);
  border:1px solid var(--line);border-radius:12px;padding:var(--s4);box-shadow:var(--shadow-sm);
  transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}
.kpi:hover{transform:translateY(-2px);box-shadow:var(--shadow);border-color:var(--line-strong)}
.kpi .label{font-weight:500;letter-spacing:.2px}
.kpi .value{font:700 clamp(23px,2.6vw,30px)/1.3 ui-monospace,"SFMono-Regular",monospace;
  font-variant-numeric:tabular-nums;letter-spacing:-1px;white-space:nowrap;margin:2px 0;overflow-wrap:normal}
.kpi .value small{display:inline;font-size:10.5px;font-weight:500;letter-spacing:0;color:var(--faint);margin-left:5px}
.inventory-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s3);margin:var(--s4) 0}
.inventory-kpis .kpi{background:var(--inset);border-color:transparent;box-shadow:none}
.inventory-kpis .kpi:first-child{background:var(--accent-soft);border-color:var(--accent-line)}
.inventory-kpis .kpi:hover{box-shadow:var(--shadow-sm)}
.inventory-kpis .value{font-size:clamp(28px,3.4vw,40px);letter-spacing:-1.6px}
.up{color:var(--red)}.dn{color:var(--green)}
.mono{font-family:ui-monospace,"SFMono-Regular",monospace;font-variant-numeric:tabular-nums}
.notice{padding:var(--s3) var(--s4);margin:var(--s4) 0;color:var(--text);font-size:13px;
  background:var(--surface-2);border:1px solid var(--line);border-left:3px solid var(--amber);
  border-radius:0 10px 10px 0}
/* 长表：收进可滚动容器，表头吸顶，缩短整体滚动长度 */
.scroll{overflow:auto;max-width:100%;border:1px solid var(--line);border-radius:10px;background:var(--surface);
  scrollbar-width:thin;scrollbar-color:var(--line-strong) transparent;overscroll-behavior:contain}
.scroll::-webkit-scrollbar{width:9px;height:9px}
.scroll::-webkit-scrollbar-thumb{background:var(--line-strong);border:2px solid var(--surface);border-radius:9px}
.scroll::-webkit-scrollbar-track{background:transparent}
#intraday .scroll,#official .scroll,#channels .scroll,#discover .scroll{max-height:min(58vh,520px)}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:12.5px}
th,td{text-align:right;padding:9px 12px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
thead th{position:sticky;top:0;z-index:2;background:var(--inset);color:var(--muted);font-size:11px;
  font-weight:650;letter-spacing:.3px;white-space:nowrap;border-bottom:1px solid var(--line-strong)}
tbody tr:nth-child(even){background:var(--row-alt)}
tbody tr:hover{background:var(--accent-soft)}
tbody tr:last-child td{border-bottom:0}
th:first-child,td:first-child{text-align:left}
td{white-space:nowrap}
td.name{max-width:220px;min-width:130px;white-space:normal}
small{display:block;color:var(--faint);font-size:10.5px;line-height:1.5;white-space:normal}
#intradayRows th:first-child,#intradayRows td:first-child,#postcloseBody th:first-child{text-align:left}
.intraday-bad{color:var(--amber)}.intraday-ok{color:var(--muted)}
/* 折叠：面板化 + 箭头旋转反馈 */
details{margin:var(--s3) 0 0;border:1px solid var(--line);border-radius:10px;background:var(--surface-2);overflow:hidden}
summary{display:flex;align-items:center;gap:10px;min-height:42px;padding:10px var(--s4);
  cursor:pointer;list-style:none;font-size:12.5px;font-weight:650;color:var(--text);
  transition:background .18s ease}
summary::-webkit-details-marker{display:none}
summary::before{content:"";flex:0 0 auto;width:0;height:0;border-left:5px solid var(--muted);
  border-top:4px solid transparent;border-bottom:4px solid transparent;transition:transform .2s ease}
details[open]>summary::before{transform:rotate(90deg)}
details[open]>summary{border-bottom:1px solid var(--line)}
summary:hover{background:var(--accent-soft)}
details>:not(summary){margin-left:var(--s4);margin-right:var(--s4)}
details>:not(summary):last-child{margin-bottom:var(--s3)}
details>.scroll{max-height:none}
/* 工具栏与控件：统一尺寸、箭头、focus 与 hover */
.tools{display:flex;align-items:center;flex-wrap:wrap;gap:var(--s2);margin:var(--s3) 0;
  padding:var(--s3);background:var(--inset);border-radius:10px}
.tools label{font-size:11.5px;color:var(--muted);white-space:nowrap}
.tools label:has(input[type=checkbox]){display:inline-flex;align-items:center;gap:6px}
input,select,button{font:inherit;font-size:12.5px;color:var(--text);background:var(--surface);
  border:1px solid var(--line-strong);border-radius:var(--r-ctl);min-height:38px;padding:7px 11px;
  transition:border-color .18s ease,background .18s ease,box-shadow .18s ease}
input{min-width:0;flex:1;min-width:180px}
select{appearance:none;padding-right:30px;cursor:pointer;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%2394a3b8' stroke-width='1.5'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 11px center}
button{cursor:pointer;font-weight:600}
button:hover{border-color:var(--accent);background:var(--accent-soft)}
.tools button{color:var(--accent);border-color:var(--accent-line);background:var(--accent-soft)}
.tools input[type=checkbox]{flex:0 0 auto;width:16px;height:16px;min-width:0;min-height:0;padding:0;accent-color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
/* 图表与图例 */
.legend{display:flex;flex-wrap:wrap;gap:var(--s4);color:var(--muted);font-size:11.5px;margin:var(--s2) 0}
.legend span{display:inline-flex;align-items:center;gap:6px}
.legend span::before{content:"";width:9px;height:9px;border-radius:2px;background:var(--line-strong)}
.legend span:first-child::before{background:var(--red)}
.legend span:nth-child(2)::before{background:var(--green)}
.legend span:nth-child(3)::before{display:none}
#chart{margin-top:var(--s3);padding:var(--s3);background:var(--surface-2);border:1px solid var(--line);border-radius:10px}
svg{width:100%;height:200px;display:block}
.twocol{display:grid;grid-template-columns:1fr 1fr;gap:var(--s4)}
.empty{padding:var(--s4);color:var(--muted)}
.mobile-cards{display:none}
.cardrow{padding:var(--s3) 0;border-bottom:1px solid var(--line)}
.cardmetrics{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin-top:var(--s2)}
.cardmetrics span{font-size:12.5px}.cardmetrics small{font-size:10.5px}
footer{margin-top:var(--s6);padding:var(--s5) 0 var(--s7);border-top:1px solid var(--line);
  font-size:11.5px;line-height:1.8;color:var(--faint);overflow-wrap:anywhere}
/* 回到顶部：滚动后出现，不占首屏 */
#backTop{position:fixed;right:22px;bottom:22px;z-index:60;width:42px;height:42px;padding:0;
  display:grid;place-items:center;font-size:17px;line-height:1;border-radius:50%;
  background:var(--surface);border:1px solid var(--line-strong);box-shadow:var(--shadow);
  opacity:0;pointer-events:none;transform:translateY(8px);
  transition:opacity .2s ease,transform .2s ease,border-color .2s ease,color .2s ease}
#backTop.is-visible{opacity:1;pointer-events:auto;transform:none}
#backTop:hover{color:var(--accent);border-color:var(--accent);background:var(--accent-soft)}
@media(max-width:760px){
  :root{--header-h:88px}
  header,main{padding-left:var(--s4);padding-right:var(--s4)}
  header{position:sticky;flex-direction:row;flex-wrap:wrap;align-items:center;gap:0;
    min-height:var(--header-h);padding-top:var(--s2);padding-bottom:var(--s2)}
  header>strong{font-size:13px}
  nav{order:3;flex:1 0 100%;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:2px;margin-top:6px;padding:0}
  nav a{justify-content:center;min-height:32px;font-size:11.5px;padding:5px 2px}
  #themeToggle{position:absolute;right:var(--s4);top:9px;margin:0;min-height:30px;padding:4px 10px;font-size:11px}
  section,main>section:not([id]),#inventory{padding:var(--s4)}
  section{margin:var(--s3) 0}
  h1{font-size:23px;margin-top:var(--s4)}
  h2{font-size:16px}
  #inventory>h2{font-size:25px}
  .eyebrow{margin-top:var(--s5)}
  .kpis,.inventory-kpis{grid-template-columns:1fr 1fr;gap:var(--s2)}
  .kpi,.inventory-kpis .kpi{padding:var(--s3)}
  .inventory-kpis .kpi:first-child{grid-column:1/-1}
  .kpi .value{font-size:22px}
  .kpi .value small{display:block;margin:2px 0 0;font-size:10px}
  .inventory-kpis .value{font-size:30px}
  .twocol{grid-template-columns:1fr}
  .desktop-core{display:none}.mobile-cards{display:block}
  input,select{font-size:16px}
  .tools>*{max-width:100%}.tools input{flex-basis:100%;min-width:0}
  .name{max-width:140px}
  #intraday .scroll,#official .scroll,#channels .scroll,#discover .scroll{max-height:60vh}
  #backTop{right:14px;bottom:14px;width:38px;height:38px}
}
@media(prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *,*::before,*::after{transition:none!important;animation:none!important}
}
/* ==== 三阶段版本条：盘中 / 盘后 / 次日 ==== */
#stages{margin:var(--s5) 0 0;background:transparent;border:0;box-shadow:none;padding:0}
#stages>h2{margin-bottom:var(--s2)}
#intraday .kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
.intraday-meta{display:flex;flex-wrap:wrap;gap:var(--s2)}
.stage-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s3);margin-top:var(--s3)}
.stage-card{display:flex;flex-direction:column;gap:6px;min-width:0;padding:var(--s4);
  background:var(--surface);border:1px solid var(--line);border-left:3px solid var(--line-strong);
  border-radius:var(--r-card);box-shadow:var(--shadow-sm);text-decoration:none;color:inherit;
  transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}
.stage-card:hover{transform:translateY(-2px);box-shadow:var(--shadow);border-color:var(--line-strong)}
.stage-card.is-active{border-left-color:var(--accent);background:var(--accent-soft);box-shadow:var(--shadow)}
.stage-head{display:flex;align-items:center;gap:var(--s2);flex-wrap:wrap}
.stage-name{font-size:14px;font-weight:750;letter-spacing:-.2px}
.stage-badge{font-size:10.5px;font-weight:650;letter-spacing:.2px;padding:2px 7px;border-radius:var(--r-pill);
  border:1px solid var(--line-strong);color:var(--muted);background:var(--surface-2);white-space:nowrap}
.stage-badge.tone-live{color:var(--accent);background:var(--accent-soft);border-color:var(--accent-line)}
.stage-badge.tone-provisional{color:var(--amber);background:var(--amber-soft);border-color:var(--amber-line)}
.stage-badge.tone-verified{color:var(--green);background:var(--green-soft);border-color:var(--green-line)}
.stage-date{font:700 19px/1.3 ui-monospace,monospace;font-variant-numeric:tabular-nums;letter-spacing:-.5px}
.stage-desc{font-size:12px;color:var(--text);line-height:1.5}
@media(max-width:760px){.stage-grid{grid-template-columns:1fr;gap:var(--s2)}
  .stage-card{padding:var(--s3)}}
/* 概览与图表 */
header.product-header{gap:12px}
.product-brand{display:flex;gap:9px;align-items:center;color:var(--text);font-weight:750;text-decoration:none;white-space:nowrap}
.product-mark{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--group-bg);color:var(--group-text)}
.product-mark svg{width:17px;height:17px}
.product-actions{display:flex;align-items:center;gap:10px;white-space:nowrap}
.product-home{display:inline-flex;align-items:center;min-height:44px;color:var(--muted);font-size:13px;text-decoration:none}
.product-home:hover{color:var(--accent)}
.product-header nav a{min-height:40px}
.product-header #themeToggle,.product-actions button{position:static;margin:0;min-height:40px;padding:5px 10px}
.focus-hero{background:none;border:0;box-shadow:none;padding:0;margin:16px 0 24px}
.dashboard-intro{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:2px 8px;margin-bottom:12px;color:var(--muted);font-size:13px}
.dashboard-intro h1{display:flex;align-items:center;gap:8px;margin:0;font-size:14px;font-weight:550;letter-spacing:0;color:inherit}
.focus-date{color:var(--text);font-size:18px;font-weight:700}
.focus-grid{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(0,1fr);gap:16px;align-items:start}
.focus-breakdown{margin-top:16px;grid-template-columns:repeat(2,minmax(0,1fr))}
.product-header nav svg{display:none}
.focus-card,.focus-grid #inventory{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);box-shadow:var(--shadow-sm);padding:20px;margin:0;min-width:0}
.focus-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin-bottom:12px}
.focus-card-head h2{margin:0;font-size:19px}
#inventoryTitle{font-size:19px;line-height:1.4;margin:0}
.focus-more{display:inline-flex;align-items:center;min-height:32px;font-size:13px;text-decoration:none}
.focus-more:hover{text-decoration:underline}
.headline-metric{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;margin:0 0 4px;font-size:15px}
.focus-amount{font-size:clamp(30px,3.2vw,44px);line-height:1;font-variant-numeric:tabular-nums;letter-spacing:-.04em}
.focus-amount:empty{display:none}
#focusSubline{margin:12px 0 18px;font-size:13px;text-wrap:balance}
.focus-card figure{margin:0;padding:14px 0 0;border-top:1px solid var(--line)}
.focus-card-head .note{margin:0;font-size:12px}
#shareFacts{display:flex;gap:16px;flex-wrap:wrap;padding:14px 0;margin-bottom:8px;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
#shareFacts>div{flex:1 1 auto}
#shareFacts small{display:inline;color:inherit;margin-left:6px}
#shareFacts strong{display:block;font-size:clamp(18px,1.65vw,23px);color:var(--text);font-variant-numeric:tabular-nums}
#flowTrend{margin:16px 0 6px}
.dashboard-chart[role=slider]{cursor:crosshair;touch-action:pan-y pinch-zoom;user-select:none}
.dashboard-chart[role=slider] svg{pointer-events:none}
.overview-grid:not(:has(details[open])){align-items:stretch}
#flowReader{margin-top:16px}
.flow-overview figure .note{font-size:12px;margin:6px 0 0}
.focus-card details{background:var(--surface);padding-top:0}
.focus-card details summary{background:var(--inset)}

.trend-cursor{stroke:var(--accent);stroke-dasharray:3 3}
.trend-prior{stroke:var(--amber);stroke-dasharray:6 3;stroke-width:2.1;fill:none}
.prior-dot{fill:var(--amber);stroke:var(--surface);stroke-width:1.5}
.trend-reader:not([hidden]){display:flex;justify-content:space-between;align-items:center;border-radius:10px;margin:6px 0;background:var(--inset)}
.trend-reader button{height:44px;width:44px;flex:none;padding:0;background:none;border:0;color:var(--accent);font-size:24px}
.trend-reader button:disabled{cursor:default;color:var(--faint)}
.trend-reader output{display:flex;justify-content:center;flex-wrap:wrap;gap:0 16px;font-size:13px;text-align:center;font-variant-numeric:tabular-nums;font-weight:600}
.trend-reader output span{white-space:nowrap}

.focus-card figcaption{display:flex;justify-content:space-between;flex-wrap:wrap;gap:3px 12px;font-size:13px;font-weight:700}
.focus-card figcaption span{font-weight:500;color:var(--muted)}
.dashboard-chart svg{width:100%;height:auto}
.dashboard-chart text{fill:var(--muted);font:12px system-ui,sans-serif;font-variant-numeric:tabular-nums}
.dashboard-chart .gridline{stroke:var(--line);stroke-width:1}
.dashboard-chart .zero-line{stroke:var(--muted);stroke-width:1}
.dashboard-chart .inflow{fill:var(--red)}
.dashboard-chart .outflow{fill:var(--green)}
.dashboard-chart .neutral{fill:var(--muted)}
.dashboard-chart .latest-bar{stroke:var(--text);stroke-width:1.25}
.dashboard-chart .trend-line{stroke:var(--accent);fill:none;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.dashboard-chart .trend-point{fill:var(--amber);stroke:var(--inset);stroke-width:1}
.dashboard-chart .trend-last{fill:var(--accent);stroke:var(--inset);stroke-width:1.5}
.dashboard-chart .trend-gap{fill:var(--line);opacity:.52}
.dashboard-chart .trend-cycle{fill:var(--accent);opacity:.07}
.dashboard-chart .trend-reference{stroke:var(--muted);stroke-dasharray:4 4;opacity:.75}
.dashboard-chart .trend-label{fill:var(--text);font-weight:700}
.dashboard-chart .trend-axis-label{font-size:11px}
.focus-card .inventory-trend-head{align-items:center;gap:6px 10px}
#inventoryTrendTitle{color:var(--text);font-weight:700;font-size:16px}
.inventory-periods{display:flex;gap:2px;padding:3px;background:var(--inset);border-radius:10px}
.inventory-periods button{font-size:13px;min-height:34px;padding:4px 12px;white-space:nowrap;background:none;border:0;color:var(--muted)}
.inventory-periods button[aria-pressed=true]{background:var(--surface);box-shadow:var(--shadow-sm);color:var(--accent);font-weight:700}
.inventory-trend-legend{margin:12px 0 4px}
.trend-legend.inventory-trend-legend .prior i{width:14px;height:0;border-top:2px dashed var(--amber);border-radius:0}
.inventory-trend-note{margin:6px 0 0;font-size:12px}
.trend-legend{display:flex;gap:8px 16px;flex-wrap:wrap;color:var(--muted);font-size:12px}
.trend-legend i{display:inline-block;width:13px;height:2px;vertical-align:middle;margin-right:6px;background:var(--accent)}
.trend-legend span+span i{width:7px;height:7px;border-radius:50%;background:var(--amber)}
.inventory-trend-legend span:last-child i{width:13px;height:0;border-radius:0;border-top:1px dashed var(--muted);background:none}
.flow-legend i,.flow-legend span+span i{width:7px;height:7px;border-radius:2px;background:var(--red)}
.flow-legend span+span i{background:var(--green)}
.chart-empty{padding:32px 0;margin:0;text-align:center;color:var(--muted)}
.inventory-dual{display:grid;grid-template-columns:1.2fr 1fr 1fr;gap:0;margin:0;align-items:end}
.inventory-dual .dual-item{min-width:0}
.inventory-dual .dual-item+.dual-item{border-left:1px solid var(--line);border-radius:0;padding-left:clamp(10px,2vw,32px)}
.inventory-dual .dual-value{font:720 clamp(25px,2.5vw,36px)/1.25 system-ui,sans-serif;font-variant-numeric:tabular-nums;letter-spacing:-.04em}
.inventory-dual .dual-value small{display:inline;margin-left:4px;color:inherit;font-size:16px;font-weight:550}
.inventory-dual .dual-item:first-child .dual-value{color:var(--accent);font-size:clamp(38px,4vw,56px);line-height:1.12}
.inventory-dual .dual-label{font-size:13px;color:var(--muted)}
.inventory-dual .dual-value{display:flex;align-items:baseline;min-height:clamp(43px,4.5vw,63px);padding-top:clamp(3px,.45vw,6px)}
.inventory-dual .dual-item:first-child .dual-value{padding-top:0}
.inventory-dual .dual-note{font-size:12px;white-space:nowrap;margin-top:4px;color:var(--muted);line-height:1.5}
.inventory-dual b.up{color:var(--red)}
.inventory-dual b.dn{color:var(--green)}
.focus-card table{font-size:12.5px}
.focus-card .scroll{max-height:50vh;border:1px solid var(--line);border-radius:8px}
.focus-card details{margin:8px 0 0}
.focus-card details>summary{font-size:13px}
@media(min-width:600px){
  .inventory-details:not(:has(details[open])){display:grid;grid-template-columns:1fr 1fr;gap:10px}
}
.focus-insight ul{margin:0;padding:0 14px 10px 30px;color:var(--muted);font-size:13px}
.focus-stage{font-size:13px;margin:8px 0}
.inventory-gauge{margin:12px 0}
.gauge-track{position:relative;height:10px;background:var(--inset);border-radius:999px;border:1px solid var(--line)}
.gauge-fill{height:100%;border-radius:999px;background:var(--accent)}
.gauge-start,.gauge-now{position:absolute;top:-4px;width:2px;height:18px;background:var(--muted)}
.gauge-now{background:var(--accent);width:3px}
.gauge-labels{position:relative;display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-top:5px}
.gauge-origin{position:absolute;transform:translateX(-50%);white-space:nowrap}
.mix-date{margin:0}
.mix-context{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;margin:0 0 10px}
.mix-list,.mover-list{display:grid;gap:0;margin:0;padding:0;list-style:none}
.mix-row,.mover-row{padding:7px 0;border-top:1px solid var(--line)}
.mix-label,.mover-label{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.mix-name,.mover-name{font-size:13px;font-weight:650;overflow-wrap:anywhere}
.mix-percent,.mover-label strong{font-size:14px;white-space:nowrap}
.mix-code,.mix-units,.mover-code{font-size:11px;color:var(--muted)}
.mix-track,.mover-track{height:5px;background:var(--inset);border-radius:999px;margin-top:3px}
.mix-track span,.mover-track span{display:block;height:100%;border-radius:inherit;background:var(--accent)}
.mover-track{position:relative;background:linear-gradient(90deg,transparent calc(50% - .5px),var(--muted) calc(50% - .5px),var(--muted) calc(50% + .5px),transparent calc(50% + .5px)),var(--inset)}
.mover-track span{position:absolute;left:50%;background:var(--red)}
.mover-track span.outflow{left:auto;right:50%;background:var(--green)}
.mover-scale{display:grid;grid-template-columns:repeat(3,1fr);font-size:11px;color:var(--muted);margin:3px 0 0}
.mover-scale span:nth-child(2){text-align:center}
.mover-scale span:last-child{text-align:right}
.inventory-mix details .mix-list{margin:0 12px}
.dashboard-scope{margin:12px 0;font-size:12px}
.detail-group-title{margin:28px 0 0;font-size:21px}
.stage-card{position:relative;border-left:1px solid var(--line);padding-top:14px}
.stage-card.is-active{border-color:var(--accent-line)}
.stage-card:not(:last-child)::after{content:"";position:absolute;left:100%;top:28px;width:13px;border-top:1px solid var(--control-line)}
@media(max-width:900px){
  .focus-grid{grid-template-columns:minmax(0,1fr)}
  .focus-card,.focus-grid #inventory{padding:16px}
}
@media(max-width:760px){
  :root{--header-h:52px}
  header.product-header{padding:4px 12px;flex-wrap:nowrap;backdrop-filter:none;background:var(--surface)}
  .product-header nav{position:fixed;inset:auto 0 0;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));margin:0;
    padding:4px 2px calc(4px + env(safe-area-inset-bottom));background:var(--surface);border-top:1px solid var(--line)}
  .product-header nav a{flex-direction:column;gap:2px;font-size:11px;min-height:48px;padding:1px;border-radius:8px}
  .product-header nav svg{display:block;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
  main{padding:0 10px calc(60px + env(safe-area-inset-bottom))}
  #backTop{bottom:calc(70px + env(safe-area-inset-bottom))}
  .product-header #themeToggle,.product-actions button{min-height:44px}
  .focus-hero{margin-top:12px}
  .dashboard-intro{margin:0 3px 10px;font-size:12px}
  .dashboard-intro h1{font-size:12px;gap:6px}
  .focus-date{font-size:15px}
  .focus-more,.focus-card summary,.inventory-periods button{min-height:44px}
  .focus-card,.focus-grid #inventory{padding:14px}
  .focus-grid{gap:12px}
  .focus-breakdown{margin-top:12px}
  .inventory-dual .dual-item+.dual-item{padding-left:10px}
  .inventory-dual .dual-label,.inventory-dual .dual-note{font-size:12px}
  .inventory-dual .dual-value{font-size:clamp(22px,6.5vw,29px);min-height:clamp(36px,10.2vw,43px)}
  .inventory-dual .dual-item:first-child .dual-value{font-size:clamp(32px,9vw,38px)}
  .inventory-dual .dual-value small{font-size:13px}
  .inventory-periods button{font-size:12px;padding:4px 8px}
  .focus-card .trend-legend{font-size:11.5px;gap:6px 10px}
  .mix-label{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px}
  .mix-percent,.mix-units{text-align:right}
  .trend-reader output{line-height:1.55;font-size:12px}
  .focus-card-head h2,#inventoryTitle{font-size:17px}
  .stage-grid{gap:10px}
  .stage-card:not(:last-child)::after{left:27px;top:100%;width:0;height:11px;border-top:0;border-left:1px solid var(--control-line)}
}
@media(max-width:374px){
  .focus-card,.focus-grid #inventory{padding:12px}
  .product-brand{font-size:13px}
  .product-actions{gap:6px}
  .inventory-dual .dual-item+.dual-item{padding-left:6px}
  .inventory-dual .dual-note,.dashboard-intro{font-size:11px}
  .inventory-periods button{padding-inline:4px}
  .focus-card .inventory-trend-head{gap:5px}
  .inventory-dual .dual-label{font-size:11.5px}
  .focus-card-head{margin-bottom:8px}
  .dashboard-scope{margin:6px 0 8px}
  .focus-card figure{padding-top:8px}
  .inventory-trend-legend{margin:6px 0 2px}
  .focus-hero{margin-top:8px}
  .dashboard-intro{margin-bottom:6px}
  .focus-card .trend-legend{gap:4px 7px;font-size:11px}
  .trend-legend i{margin-right:3px}
  #inventoryTrendTitle{font-size:14px}
}
@media(max-width:295px){
  .product-mark{display:none}
  .inventory-dual{grid-template-columns:1fr 1fr;gap:10px}
  .inventory-dual .dual-item:first-child{grid-column:1/-1}
  .inventory-periods{flex:1}
  .inventory-periods button{flex:1}
}
.market-flow-core td{background:var(--accent-soft);font-weight:600}
.market-flow-core td:first-child{box-shadow:inset 3px 0 0 var(--accent)}
.market-flow-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}
.market-flow-kpis .kpi{background:var(--inset)}
.market-flow-kpis .note{margin-top:4px}
@media(max-width:760px){.market-flow-kpis{grid-template-columns:1fr}}

.pos-grid{grid-template-columns:minmax(0,1.33fr) minmax(0,1fr);margin-bottom:16px}
.pos-tiers:not([hidden]){display:grid;grid-template-columns:1.08fr 1fr 1fr;gap:7px}
.pos-tiers button{border:1px solid transparent;border-radius:12px;padding:10px 4px;min-width:0;cursor:pointer;color:var(--text);background:var(--inset);text-align:center}
.pos-tiers button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:var(--accent-soft)}
.pos-tiers strong{display:block;font-size:clamp(23px,2.5vw,35px);line-height:1.4;letter-spacing:-.03em}
.pos-tiers small,.pos-tiers span,.pos-tools small,.pos-members{font-size:12px;color:var(--muted)}
.pos-tiers strong small{margin-left:2px;color:inherit}
.pos-tiers span{font-weight:600;color:inherit}
.pos-kpis,.pos-tools{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:3px 9px;margin:10px 0;font-size:13px}
.pos-kpis span{white-space:nowrap}
.pos-tools button{font-size:13px;font-weight:600;cursor:pointer;background:transparent;border:none;border-bottom:2px solid transparent;padding:4px 8px;min-height:44px;color:var(--muted)}
.pos-tools button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}
.pos-scope,#posBasis,#posWarning,.pos-method{font-size:12px;line-height:1.65;margin:9px 0}
.pos-legend{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:center;font-size:12px;margin:14px 0 0}
.pos-legend span:before{content:"";display:inline-block;width:14px;height:3px;background:var(--accent);border-radius:2px;vertical-align:middle;margin-right:5px}
.pos-legend span+span:before{background:var(--amber)}
.pos-legend small{margin-left:auto}
#responseCard{margin:0 0 16px}
.response-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:12px 0}
.response-grid div{background:var(--inset);border-radius:9px;padding:10px 12px;display:grid;gap:3px}
.response-grid b{font-size:clamp(16px,2vw,20px);font-variant-numeric:tabular-nums}
.response-grid small{color:var(--muted);font-size:12px}
#resDay{white-space:pre-line;line-height:1.65}
#responseCard .pos-tools>div{display:flex;flex-wrap:wrap}
#resMarkers[hidden]{display:none}
#responseChart .pulse-path{stroke:var(--amber);fill:none;stroke-dasharray:6 3;stroke-width:2}
@media(max-width:740px){.response-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}.response-grid div{padding:9px}.response-grid small{font-size:11px}#responseCard .pos-tools button{padding:4px 6px;font-size:12px}#resDay{font-size:12px}}
#bookCard{margin-bottom:16px}#bookKpi b{font-size:17px}#bookChart .pulse-path,#posChart .pulse-path{stroke:var(--amber);stroke-width:2.1;stroke-dasharray:8 3;fill:none}
#posWarning:empty{display:none}
.pos-legend span:nth-child(3):before{background:var(--muted)}
#posChart .neutral-path{stroke:var(--muted);stroke-width:1.7;stroke-dasharray:4 3;fill:none}
.pos-switch{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));background:var(--inset);gap:2px;padding:3px;border-radius:10px}
#pulsePanel{border-radius:10px;background:var(--inset);padding:10px 12px;margin:10px 0;font-size:13px}
#pulsePanel:empty{display:none}
.pulse-head,.pulse-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 10px}
.pulse-head strong{color:var(--accent);font-size:18px}
.pulse-row{padding:7px 0;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}
.pulse-row small{flex-basis:100%;color:var(--muted);line-height:1.6}
#pulsePanel summary{min-height:44px;line-height:1.6;padding:11px 0;cursor:pointer}
#pulsePanel .note{margin:5px 0;line-height:1.6}
#pulsePanel details{margin:0;padding:0;background:none}
#posAugChart[hidden]{display:none}
#posAug:disabled{opacity:.55;cursor:default}
.pos-switch button{grid-column:span 3;padding:4px 0;background:none;border:none;color:var(--muted);font-size:13px;min-height:38px;white-space:nowrap;cursor:pointer}
.pos-switch button[aria-pressed=true]{background:var(--surface);color:var(--accent);font-weight:700;box-shadow:var(--shadow-sm);border-radius:8px}
.pos-line{display:grid;grid-template-columns:minmax(76px,1.2fr) 1fr .86fr 1fr;align-items:center;gap:3px 6px;padding:9px 0;text-align:right;font-size:13px}
.pos-line:first-child{color:var(--muted);font-size:12px;padding-bottom:4px}
.pos-line span:first-child{text-align:left}
.pos-line b{font-size:15px}
.pos-line i{display:block;grid-column:1/-1;background:var(--inset);height:5px;border-radius:8px;overflow:hidden}
.pos-line i:before{content:"";display:block;width:var(--w);height:100%;background:var(--accent);border-radius:8px}
.pos-line i.neg:before{background:var(--green)}
.pos-preview{margin-bottom:12px;padding:10px 14px;background:var(--accent-soft);border-radius:12px;font-size:13px;overflow-wrap:anywhere}
.pos-members p{margin:8px 0}
@media(max-width:900px){.pos-grid{grid-template-columns:minmax(0,1fr)}.pos-switch button{min-height:44px}}
@media(max-width:520px){.pos-tiers{gap:4px}.pos-tiers button{padding:9px 2px}.pos-kpis,.pos-tiers small,.pos-tiers span{font-size:11px}.pos-legend{gap:4px 9px}.pos-switch button,.pos-line{font-size:12px}.pos-line b{font-size:14px}#posDay{font-size:12px}}
@media(max-width:359px){.pos-line{gap:4px;grid-template-columns:76px 1fr 1fr 1fr}.pos-tiers small,.pos-tiers span{font-size:10px}.pos-switch button{font-size:11px}.pos-tiers strong{font-size:21px}}
</style></head><body>
<button id="backTop" aria-label="回到顶部" title="回到顶部">↑</button>
<header class="product-header">
<a class="product-brand" href="/gjd/"><span class="product-mark" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M4 15v-4m6 4V5m6 10V8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg></span>国家队 ETF 追踪</a>
<nav aria-label="ETF 追踪导航">
<a href="#focus"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4v16h18M6 14l5-6 4 4 6-8"/></svg>持仓</a>
<a href="#focusMovers"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20v-7h3v7zM11 20V4h3v16zM18 20V9h3v11z"/></svg>贡献</a>
<a href="#stages"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM8 9h8M8 14h5"/></svg>数据明细</a>
<a href="/gjd/cycle"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2"/></svg>历史复盘</a>
<a href="/tools/national-team-etf/segments.html"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>分段成交</a></nav>
<div class="product-actions"><a class="product-home" href="/">工具站</a><button id="themeToggle" aria-label="切换深浅色">主题</button></div></header>
<main>
__FOCUS_BLOCK__
<section id="stages" aria-labelledby="stagesTitle"><h2 id="stagesTitle">数据版本与披露进度</h2>
<div class="stage-grid" id="stageCards"></div></section>
<h2 class="detail-group-title">数据明细</h2>
<section id="intraday"><h2>盘中观察</h2>
<details><summary>行情与通道线索</summary>
<div class="statusline"><span class="pill" id="intradayStage">等待行情</span><span class="intraday-meta" id="intradayStatus"></span></div>
<div class="kpis" id="intradayKpis"></div><p id="positionLive" class="note"></p>
<div class="scroll"><table><thead><tr><th>ETF / 家族</th><th>现价</th><th>涨跌%</th><th>相对指数</th><th>折溢价%</th><th>通道线索</th><th>反向证据</th></tr></thead><tbody id="intradayRows"></tbody></table></div>
<p class="note">行情约每 60 秒刷新。盘中只观察价格与成交线索，买卖主体未知。<a href="/tools/national-team-etf/segments.html">查看分段成交与放量</a></p>
<details><summary>云端留档与事件</summary><p class="note" id="intradayEvents"></p></details></details></section>
<section id="postclose"><h2>盘后初值</h2>
<details><summary>反推净申赎与刻度</summary>
<p class="note" id="postcloseScope"></p>
<div id="postcloseBody"></div></details></section>
<section id="official"><h2>交易所正式份额 · 核心15只</h2><details><summary>展开完整15只明细、来源与修订</summary><p class="note" id="officialScope"></p><div class="scroll desktop-core"><table><thead><tr><th>ETF / 家族</th><th>前日 / 亿份</th><th>当日 / 亿份</th><th>变化 / 亿份</th><th>变化比例</th><th>敞口估算 / 亿元</th><th>5日 / 亿元</th><th>正式份额状态</th><th>来源</th></tr></thead><tbody id="officialRows"></tbody></table></div><div id="officialMobile" class="mobile-cards"></div><details><summary>最近交易日的正式份额变化</summary><div class="scroll"><table><thead><tr><th>日期</th><th>敞口估算 / 亿元</th><th>减少 / 增加</th><th>覆盖</th></tr></thead><tbody id="officialDays"></tbody></table></div></details><p class="note">正式份额确认的是基金净申赎。金额按份额变化×当日不复权成交均价估算，表示证券敞口变化；不是国家队实际现金流。无法据此识别赎回账户，也不能覆盖全部二级市场卖出。</p></details></section>
<section id="marketFlow"><h2>全市场 ETF 申赎背景 <span class="pill">T-1 · 非货币ETF</span></h2>
<details><summary>展开全市场、股票型与核心15对照</summary>
<p class="note" id="marketFlowScope">正在读取辅助报告…</p>
<div class="kpis market-flow-kpis" id="marketFlowKpis"></div>
<div class="twocol">
<div><h3>净申购前十</h3><div class="scroll"><table><thead><tr><th>ETF</th><th>估算净申赎 / 亿</th><th>份额变化</th></tr></thead><tbody id="marketFlowBuys"></tbody></table></div></div>
<div><h3>净赎回前十</h3><div class="scroll"><table><thead><tr><th>ETF</th><th>估算净申赎 / 亿</th><th>份额变化</th></tr></thead><tbody id="marketFlowSells"></tbody></table></div></div>
</div>
<p class="note" id="marketFlowQuality"></p>
<p class="note">只作背景：全市场总量含债券、商品、跨境；股票型按数据源分类，含 QDII/跨境，不等于境内股票ETF；金额为份额变化×净值估算，不是原始申赎成交额；买卖主体未知（I0）。核心15只正式份额与10份刻度仍以本页「交易所正式份额」为准。<a id="marketFlowJson" href="/tools/national-team-etf/data/market_flow/latest.json" target="_blank" rel="noopener">查看 JSON</a> · <a id="marketFlowHistory" href="/tools/national-team-etf/data/market_flow/history.csv" download>下载历史 CSV</a></p>
</details></section>
<section><h2>核心正式份额 · 分通道减仓观察</h2><details><summary>展开分通道减仓观察</summary><p class="note">使用相同固定核心成员，正式份额独立计算5/10/20日与事件状态；未覆盖的窗口不补历史反推。短期回补不自动清除旧事件。规则阈值尚未用实名交易校准。</p><div class="scroll"><table><thead><tr><th>家族</th><th>当日 / 亿元</th><th>5日</th><th>10日</th><th>20日</th><th>状态</th></tr></thead><tbody id="officialFamilies"></tbody></table></div></details></section>
<section><h2>历史补充 · 核心通道近100日换手率反推</h2><details><summary>展开近100日反推图</summary><div class="legend"><span>红：净申购</span><span>绿：净赎回</span><span>金额单位：亿元；缺失留空</span></div><p class="note">以下为供应商换手率反推序列，分母可能滞后或修订。与上方正式披露独立计算，避免混接两种口径；当日判断优先看上方正式份额。</p><div id="chart"></div></details></section>
<section id="channels"><h2>历史反推 · 分通道减仓观察</h2><details><summary>展开历史反推与通道状态</summary><p class="note">本表是换手率反推的历史观察状态，不能替代上方正式份额。份额回撤按过去63个交易日峰值计算，跨份额合并已换至同一单位。5/10/20日均使用逐日估算相加。短暂回补不会自动解除持续流出观察。</p>
<div class="tools"><label for="pool">观察范围</label><select id="pool"><option value="core">核心15只</option><option value="fixed">固定境内扩展池</option><option value="candidates">新发现候选</option><option value="all">全部已核算标的</option></select><input id="search" aria-label="搜索ETF代码、名称或家族" placeholder="搜索代码、名称或家族"><label><input type="checkbox" id="onlyRisk" style="min-height:0">仅看流出观察</label></div>
<div class="scroll desktop-core"><table><thead><tr><th>ETF / 跟踪家族</th><th>今日估算</th><th>5日</th><th>10日</th><th>20日</th><th>份额回撤</th><th>预警状态</th><th>身份依据</th></tr></thead><tbody id="fundRows"></tbody></table></div><div id="mobileRows" class="mobile-cards"></div><p id="fundCount" class="note"></p>
<details><summary>状态与身份如何分开判断</summary><p>“流出线索”保留尚未超出误差的小变化；“持续流出/加速”结合累计净赎回、规模比例和持续性；“暂缓/持续观察”保留事件过程；连续有效回补才解除。它们描述资金通道，不等于国家队减持确认。</p><p>I0：身份未知。I1：核心通道线索，角色本身不证明身份。I2：有已核验的历史持有人或政策关联资料，仍不证明当日交易。I3：当日、标的和方向都有实名公开证据。未经校准不展示概率。行为候选另看累计份额、历史异常、成交活跃和跨家族一致性；这些条件可能相关，不自动升级身份等级。</p><p>研究阈值：5日净赎回占期初规模0.5%、或稳健份额回撤1%，并结合持续天数；加速阈值为5日2%或单日1%。阈值可改、尚未以实名交易真值校准。</p></details></details></section>
<section><h2>固定境内池 · 家族视角</h2><details><summary>展开家族视角</summary><p class="note" id="familyScope"></p><div class="scroll"><table><thead><tr><th>家族</th><th>今日</th><th>5日</th><th>10日</th><th>流出广度</th><th>覆盖</th><th>状态</th></tr></thead><tbody id="familyRows"></tbody></table></div></details></section>
<section id="discover"><h2>ETF 候选扫描</h2><details><summary>候选 ETF 与样本关系</summary><p class="note" id="discoveryScope"></p><div class="tools"><label for="direction">线索排序</label><select id="direction"><option value="out">5日流出</option><option value="in">5日流入</option><option value="small">今日小额变化</option></select><button id="download">下载本页数据</button></div><div class="scroll"><table><thead><tr><th>ETF / 家族</th><th>今日估算</th><th>5日估算</th><th>舍入范围是否跨0</th><th>样本关系</th></tr></thead><tbody id="discoveryRows"></tbody></table></div><p class="note">分页完整仅指本次供应商目录，不代表已核对交易所全量ETF，可能遗漏新上市或未收录产品。目录按当前信息分类，尚未核实的家族会明确标记。发现队列不悄然改动固定历史总额；新候选需要登记后才能变更观察池版本。</p></details></section>
<section id="quality"><h2>数据可信程度</h2><details><summary>展开数据质量、误差与跨源核对</summary><div id="qualitySummary"></div><details><summary>误差、缺口与跨源核对</summary><div id="qualityDetails"></div></details><details><summary>方法、来源与识别边界</summary><p>估算份额＝成交量(手)×10000÷换手率(%)。相邻交易日份额差按真实份额合并比例换算，再乘当日不复权成交均价。份额对应证券敞口变化，未必是现金流，也不提供买卖主体。</p><p>换手率两位小数的舍入区间按±0.005个百分点传播；5日累计利用共享端点误差，不简单相加每日误差。区间不是统计置信区间，未涵盖分母日期错误、数据源修订等风险。</p><p>不把快照贴成历史日线，不用复权价格计算历史规模，不以指数涨跌、成本线、政策语言关闭监控。未登记的疑似份额行动会隔离；缺失不记0。</p><p><a href="https://etf.sse.com.cn/fund/quertion/">上交所ETF机制</a> · <a href="https://www.sse.com.cn/disclosure/fund/announcement/c/new/2024-09-23/510310_20240923_G18B.pdf">510310官方合并比例</a></p></details><details><summary>历史回放检验</summary><p id="evaluation"></p></details></details></section>
<footer>正式数据截止 __END__ · 构建 __BUILD__</footer>
</main><script type="application/json" id="dataset">__DATA__</script><script>
const D=JSON.parse(document.getElementById('dataset').textContent),$=id=>document.getElementById(id);
$('themeToggle').onclick=()=>{if(window.ToolSiteTheme){window.ToolSiteTheme.toggle();}else{document.documentElement.dataset.siteTheme=document.documentElement.dataset.siteTheme==='dark'?'light':'dark';}};
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(x,d=1)=>x===null||x===undefined?'—':(x>0?'+':'')+x.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d});
const val=x=>`<span class="mono ${x>0?'up':x<0?'dn':''}">${num(x)}</span>`;
const range=w=>w&&w.low!==null?`${num(w.low)} 至 ${num(w.high)} 亿`:'数据不足';
// 盘中实时区 render() 会调用 pill；精简 DOM 的验收环境走静态降级分支，测不到这里，
// 曾导致真实浏览器每轮抛 ReferenceError。保持全局定义，勿移进 IIFE。
const pill=(text,warn=false)=>`<span class="pill${warn?' risk':''}">${esc(text)}</span>`;
const I=D.inventory,ip=x=>x===null||x===undefined?'—':x.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
function renderInventoryMix(point){
 const target=$('inventoryMix'),total=point?.current_yi,parts=point?.components??[];
 const members=new Set(I?.members??[]),codes=new Set(parts.map(x=>x.code));
 const sum=parts.reduce((s,x)=>s+x.current_yi,0);
 if(!Number.isFinite(total)||total<=0||parts.length!==members.size||codes.size!==members.size||
    parts.some(x=>!members.has(x.code)||!Number.isFinite(x.current_yi)||x.current_yi<=0)||
    Math.abs(sum-total)>total*1e-9){
  target.textContent='当前构成数据未齐，暂不展示占比。';
  return;
 }
 const names=new Map((I.components??[]).map(x=>[x.code,x.name]));
 const rows=parts.slice().sort((a,b)=>b.current_yi-a.current_yi);
 const scale=Math.ceil((rows[0].current_yi/total*100+1e-9)/5)*5;
 const draw=(items,start=1)=>`<ol class="mix-list" role="list" start="${start}">${items.map(x=>{
  const pct=x.current_yi/total*100,units=x.current_yi/total*point.total_units;
  return `<li class="mix-row" data-etf="${esc(x.code)}">
   <div class="mix-label"><span class="mix-name">${esc(names.get(x.code)??x.code)}</span><strong class="mix-percent mono">${pct.toFixed(2)}%</strong>
   <span class="mix-code mono">${esc(x.code)}</span><span class="mix-units mono">折合 ${units.toFixed(2)} 份</span></div>
   <div class="mix-track" aria-hidden="true"><span style="width:${(pct/scale*100).toFixed(3)}%"></span></div></li>`;
 }).join('')}</ol>`;
 const shown=6;
 target.innerHTML=`<p class="note mix-context"><span>占核心 ${members.size} 只 ETF 当前恒价总存量的比例</span><span>横条满格为 ${scale}%</span></p>
  ${draw(rows.slice(0,shown))}
  ${rows.length>shown?`<details><summary>展开其余 ${rows.length-shown} 只 ETF</summary>${draw(rows.slice(shown),shown+1)}</details>`:''}`;
}
const built=D.built_at;
if(built)$('builtTime').textContent=`生成于 ${built.slice(0,4)===D.end.slice(0,4)?built.slice(5,10):built.slice(0,10)} ${built.slice(11,16)}`;

function renderInventoryDual(r,ok){
 const oc=I?.official_correction?.latest,ex=D.exchange.latest;
 const valid=oc?.date===D.end&&oc.complete&&oc.valid_members===15&&Number.isFinite(oc.units)
  &&ex?.complete&&ex.valid_members===15&&ex.date===D.end;
 const units=valid?oc.units:null;
 const previousDate=D.calendar.filter(d=>d<D.end).at(-1);
 const previous=I?.official_correction?.series?.find(p=>p.date===previousDate);
 const change=valid&&previous?.complete&&Number.isFinite(previous.units)?units-previous.units:null;
 const ratio=valid&&I.baseline_units>0?units/I.baseline_units:null;
 const metric=(name,value,note)=>`<div class="dual-item"><div class="dual-label">${name}</div><div class="dual-value">${value}</div><div class="dual-note">${note}</div></div>`;
 const delta=change===null?(valid?'交易所份额':'待复核'):`较前日 <b class="${change>0?'up':change<0?'dn':''}">${num(change,2)}</b>`;
 $('inventoryDual').innerHTML=metric('正式修正刻度',ip(units)+'<small>份</small>',delta)
  +metric('标准刻度',ok?ip(r.total_units):'—','换手率反推')
  +metric('占上轮基准',ratio===null?'—':(ratio*100).toFixed(1)+'%',`修正值 ÷ ${I?.baseline_units??'—'}`);
 const shares=valid&&Number.isFinite(oc.shares_total_yi)?ip(oc.shares_total_yi)+' 亿份':'—';
 $('shareFacts').innerHTML=`<div><span>交易所总份额</span><strong>${shares}</strong></div>
  <div><span>本轮净新增<small>标准刻度</small></span><strong>${ok&&Number.isFinite(r.net_added_units)?num(r.net_added_units,2)+' 份':'—'}</strong></div>`;
}

function renderInventory(){
 const r=I?.latest,ok=I?.complete&&r?.complete&&r.date===D.end&&Number.isFinite(r.total_units);
 const oc=I?.official_correction?.latest,ocOk=!!(oc?.complete&&oc.date===D.end&&Number.isFinite(oc.units));
 const ocSeries=new Map((I?.official_correction?.series??[]).filter(x=>x.complete&&Number.isFinite(x.units)).map(x=>[x.date,x.units]));
 renderInventoryMix(ok?r:null);renderInventoryDual(r,ok);
 let summary=ok?`标准刻度为上一轮基准的 ${(r.current_ratio*100).toFixed(1)}% · 起点的 ${(r.total_units/I.cycle_start_units).toFixed(1)} 倍`:'当前存量数据未齐，暂不展示比例。';
 if(ocOk)summary+=`；正式修正 ${ip(oc.units)} 份${oc.date===r?.date&&Number.isFinite(oc.delta_units)?`（较标准 ${num(oc.delta_units,2)} 份）`:`（截至 ${oc.date}）`}。`;
 $('inventorySummary').textContent=summary;
 $('inventoryKpis').innerHTML=[['标准刻度',ok?r.total_units:null],['本轮净新增',ok?r.net_added_units:null],['本轮起点',I?.cycle_start_units??null]].map(([label,v],i)=>`<div class="kpi"><div class="label">${esc(label)}</div><div class="value">${i===1?num(v,2):ip(v)}</div></div>`).join('');
 $('inventoryBasis').textContent=I?`10 份基准 ${I.reference_date} · 固定价格 ${I.price_date} · 正式修正只覆盖交易所正式份额完整日`:'基准待核对';
 $('inventoryMethod').innerHTML=I?`<p>10 份基准取上一轮 924 周期结束值。本轮从 ${I.cycle_start} 起算，起点存量取 ${I.cycle_anchor_date}。</p><p>恒价规模（亿元）：10 份基准 ${ip(I.reference_yi)}，起点 ${ip(I.cycle_start_yi)}${ok?`，当前 ${ip(r.current_yi)}，本轮净新增 ${num(r.net_added_yi,1)}`:''}。</p><p>正式修正刻度使用同日 15 只交易所正式份额合计，按同一固定价格和 10 份基准归一；它只与标准刻度并排展示，不并入换手率反推历史序列。${ocOk?`当前正式修正 ${ip(oc.units)} 份，标准 ${ip(r?.total_units)} 份，差 ${num(oc.delta_units,2)} 份。`:''}</p><p>以 ${I.alternative_reference_date} 历史峰值为 10 份时，当前为 ${ok?ip(r.alternative_units):'—'} 份。</p><p class="note">标准刻度份额来自换手率反推；正式修正来自交易所披露总份额。两者价格锚点相同，但份额口径不同。换手率分母、舍入和历史修订会影响标准刻度；正式数据未齐时留空。</p>`:'<p>暂无可用基准。</p>';
 $('inventoryDays').innerHTML=(I?.series??[]).slice(-10).reverse().map(x=>`<tr><td>${esc(x.date)}</td><td>${ip(x.total_units)}</td><td>${ocSeries.has(x.date)?ip(ocSeries.get(x.date)):'—'}</td><td>${num(x.net_added_units,2)}</td><td>${x.current_ratio===null?'—':(x.current_ratio*100).toFixed(1)+'%'}</td></tr>`).join('')||'<tr><td colspan="5">尚无完整观察记录</td></tr>';
 const g=$('inventoryGauge'),stage=$('inventoryStage');
 if(!ok){g.innerHTML='';stage.textContent='';return;}
 const s=(I.series||[]).filter(x=>x.complete!==false&&Number.isFinite(x.total_units));
 const d5=s.length>5?r.total_units-s[s.length-6].total_units:null;
 const d20=s.length>20?r.total_units-s[s.length-21].total_units:null;
 const peak=s.length?Math.max(...s.map(x=>x.total_units)):r.total_units;
 let label='低位徘徊';
 if(d20!==null&&d20>=.3&&d5!==null&&Math.abs(d5)<=.05)label='高位平台';
 else if(d20!==null&&d20>=.3&&d5!==null&&d5>.05)label='继续回补';
 else if(d5!==null&&d5<-.05)label='回吐中';
 else if(d20!==null&&d20<-.3)label='减仓中';
 const startPct=Math.max(0,Math.min(100,(I.cycle_start_units||0)/I.baseline_units*100));
 const curPct=Math.max(0,Math.min(100,(r.current_ratio||0)*100));
 g.innerHTML=`<div class="gauge-track" role="img" aria-label="当前 ${ip(r.total_units)} 份，起点 ${ip(I.cycle_start_units)} 份，基准 ${I.baseline_units} 份"><div class="gauge-fill" style="width:${curPct}%"></div><span class="gauge-start" style="left:${startPct}%"></span><span class="gauge-now" style="left:${curPct}%"></span></div><div class="gauge-labels"><span>0</span><span class="gauge-origin" style="left:${startPct}%">起点</span><span>${I.baseline_units} 份参照</span></div>`;
 stage.innerHTML=`阶段：<b>${esc(label)}</b> · 近20日 ${num(d20,2)} 份，近5日 ${num(d5,2)} 份${peak-r.total_units>.01?`，距本轮峰值 -${(peak-r.total_units).toFixed(2)} 份`:'，基本处于本轮峰值'}。`;
}
renderInventory();
const core=D.pools.core15.latest,ev=D.pools.core15.evaluation;
const O=D.exchange,of=O.latest;

function chartFrame(el,dates,min,max,step,centerTicks=false){
 const width=el.clientWidth||480,height=width<340?180:254,left=39,right=width-8,top=16,bottom=height-28;
 const y=value=>bottom-(value-min)/(max-min)*(bottom-top);
 const x=index=>left+(index+(centerTicks ? 0.5 : 0))/(centerTicks?dates.length:Math.max(1,dates.length-1))*(right-left);
 let guides='';
 for(let tick=min;tick<=max;tick+=step){
  const yy=y(tick);
  guides+=`<line class="${Math.abs(tick)<step/100?'zero-line':'gridline'}" x1="${left}" x2="${right}" y1="${yy}" y2="${yy}"/><text x="${left-6}" y="${yy+4}" text-anchor="end">${Number(tick.toPrecision(8))}</text>`;
 }
 const last=dates.length-1;
 const labels=new Set([0,Math.floor(last/2),last]);
 for(const index of labels){
  const anchor=index===0?'start':index===last?'end':'middle';
  const xx=index===0?left:index===last?right:x(index);
  guides+=`<text x="${xx}" y="${height-7}" text-anchor="${anchor}">${esc(dates[index].slice(5))}</text>`;
 }
 return {x,y,top,bottom,stepX:(right-left)/dates.length,draw(label,marks){
  el.innerHTML=`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}">${guides}${marks}</svg>`;
 }};
}

// 两张图共用交易日选择，触摸时保留纵向滚动和双指缩放。
function dayPicker(el,dates,prev,next,position,show){
 const max=dates.length-1;
 let index=-1;
 function select(i){
  i=Math.max(0,Math.min(max,i));
  if(index===i)return;
  index=i;
  el.selectedDate=dates[i];
  prev.disabled=i===0;next.disabled=i===max;
  const text=show(i);
  el.setAttribute?.('aria-valuemax',dates.length);
  el.setAttribute?.('aria-valuenow',i+1);
  el.setAttribute?.('aria-valuetext',text);
 }
 const seek=e=>{
  const box=el.getBoundingClientRect();
  select(Math.round(position((e.clientX-box.left)*el.clientWidth/box.width)));
 };
 el.onpointerdown=e=>{if(e.button===0){el.setPointerCapture(e.pointerId);seek(e);}};
 el.onpointermove=e=>{if(e.buttons===1||e.pointerType==='mouse')seek(e);};
 el.onkeydown=e=>{
  const dest={Home:0,End:max,ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1}[e.key];
  if(Number.isInteger(dest)){e.preventDefault();select(dest);}
 };
 prev.onclick=()=>select(index-1);
 next.onclick=()=>select(index+1);
 const saved=dates.indexOf(el.selectedDate);
 select(saved<0?max:saved);
}

function drawFlowTrend(){
 const el=$('flowTrend'),dates=D.calendar.filter(d=>d<=D.end).slice(-15);
 const byDate=new Map((O.series||[]).filter(r=>r.complete&&Number.isFinite(r.net_estimate)).map(r=>[r.date,r.net_estimate]));
 const values=dates.map(d=>byDate.get(d)),known=values.filter(Number.isFinite);
 $('flowReader').hidden=!known.length;
 if(!known.length){el.innerHTML='<p class="chart-empty">近期暂无完整的正式份额数据。</p>';el.tabIndex=-1;return;}
 const low=Math.min(0,...known),high=Math.max(0,...known);
 const magnitude=10**Math.floor(Math.log10((high-low||1)/4));
 const step=([1,2,2.5,5,10].find(n=>n*magnitude>=(high-low||1)/5)||10)*magnitude;
 const frame=chartFrame(el,dates,Math.floor(low/step)*step,Math.max(step,Math.ceil(high/step)*step),step,true);
 const zero=frame.y(0),bar=Math.max(2,frame.stepX*.65);
 const marks=values.map((v,i)=>{
  if(!Number.isFinite(v))return '';
  const yy=frame.y(v);
  const tone=v>0?'inflow':v<0?'outflow':'neutral';
  return `<rect class="${tone}${dates[i]===D.end?' latest-bar':''}" x="${frame.x(i)-bar/2}" y="${Math.min(zero,yy)}" width="${bar}" height="${Math.max(1,Math.abs(zero-yy))}" rx="1"><title>${esc(dates[i])} · ${num(v)} 亿元</title></rect>`;
 }).join('');
 frame.draw(`最近 ${dates.length} 个交易日的正式份额估算净申赎（亿元），红色为净申购，绿色为净赎回，缺失数据留空。`,marks+'<g id="flowCursor"></g>');
 const cursor=$('flowCursor');
 dayPicker(el,dates,$('prevFlow'),$('nextFlow'),xx=>(xx-frame.x(0))/frame.stepX,i=>{
  const v=values[i],date=dates[i],xx=frame.x(i);
  const amount=Number.isFinite(v)?`${num(v)} 亿元`:'数据未齐';
  $('flowValue').innerHTML=`<span>${esc(date)}</span><span class="${v>0?'up':v<0?'dn':''}">${amount}</span>`;
  if(cursor)cursor.innerHTML=`<line class="trend-cursor" x1="${xx}" x2="${xx}" y1="${frame.top}" y2="${frame.bottom}"/>`;
  return date+'，'+amount;
 });
}

let period='history';
const plot=$('inventoryTrend');
function drawInventoryTrend(){
 const showInventoryHistory=period==='history',compare=period==='compare';
 const el=plot,note=$('inventoryTrendNote'),current=I?.series??[];
 const history=I?.history?.series??[],all=[...history,...current];
 const series=showInventoryHistory?all:current;
 const previous=compare?history.slice(0,current.length).filter(r=>r.date<=I.reference_date):[];
 const revised=new Map((I?.official_correction?.series??[]).filter(r=>r.complete&&Number.isFinite(r.units)).map(r=>[r.date,r.units]));
 const usable=r=>r&&r.complete!==false&&Number.isFinite(r.total_units);
 const known=all.flatMap(r=>[usable(r)?r.total_units:null,revised.get(r.date)]).filter(Number.isFinite);
 if(!series.some(r=>usable(r)||(!compare&&revised.has(r.date)))){
  el.innerHTML='<p class="chart-empty">该区间暂无完整的存量刻度数据。</p>';
  $('trendReader').hidden=true;$('inventoryLegend').innerHTML='';note.textContent='';
  el.tabIndex=-1;el.onkeydown=el.onpointermove=el.onpointerdown=null;
  return;
 }
 $('trendReader').hidden=false;el.tabIndex=0;
 const width=el.clientWidth||480,height=width<425?206:260;
 const left=26,right=width-10,top=26,bottom=height-28;
 const first=showInventoryHistory?(I.history?.start??series[0].date):I.cycle_start;
 const last=series.at(-1).date;
 const session=i=>left+i/Math.max(1,series.length-1)*(right-left);
 const positions=new Map(series.map((r,i)=>[r.date,session(i)]));
 const x=date=>positions.get(date);
 const step=Math.max(1,Math.ceil(Math.max(I.baseline_units,...known)/6));
 const ceiling=Math.ceil(Math.max(I.baseline_units,...known)/step)*step;
 const y=value=>bottom-(bottom-top)*value/ceiling;
 const line=(cls,x1,y1,x2,y2)=>`<line class="${cls}" x1="${x1}" x2="${x2}" y1="${y1}" y2="${y2}"/>`;
 const label=(xx,yy,value,anchor='start',cls='trend-axis-label')=>
  `<text class="${cls}" x="${xx}" y="${yy}" text-anchor="${anchor}">${esc(value)}</text>`;
 const band=(cls,from,to)=>`<rect class="${cls}" x="${x(from)}" y="${top}" width="${x(to)-x(from)}" height="${bottom-top}"/>`;
 const marker=(date,value,cls,radius,name)=>
  `<circle class="${cls}" cx="${x(date)}" cy="${y(value)}" r="${radius}"><title>${esc(date)} · ${name} ${ip(value)} 份</title></circle>`;
 const short=date=>date.slice(5).replace('-','/');
 const firstStandard=series.find(usable),latest=series.findLast(usable);
 const boundary=showInventoryHistory&&first<I.cycle_start&&positions.has(I.cycle_start);
 const hasGap=showInventoryHistory&&firstStandard&&positions.has(first)&&firstStandard.date>first;
 let marks=hasGap?band('trend-gap',first,firstStandard.date):'';
 if(boundary)marks+=band('trend-cycle',I.cycle_start,last);
 for(let tick=0;tick<=ceiling;tick+=step){
  if(tick!==I.baseline_units)marks+=line(tick===0?'zero-line':'gridline',left,y(tick),right,y(tick));
  marks+=label(left-6,y(tick)+4,tick,'end');
 }
 marks+=line('trend-reference',left,y(I.baseline_units),right,y(I.baseline_units));
 if(boundary){
  const split=x(I.cycle_start);
  marks+=line('trend-reference',split,top,split,bottom);
  marks+=label((left+split)/2,14,'9·24 行情与回落','middle');
  if(right-split>32)marks+=label((split+right)/2,14,'本轮','middle');
 }else if(compare)marks+=label(left,14,'按交易日对齐 · 标准刻度');
 else marks+=label(left,14,`本轮 · ${first} 起`);
 const tickY=height-8;
 if(compare){
  for(const i of new Set([0,Math.floor(series.length/2),series.length-1])){
   marks+=label(session(i),tickY,`第 ${i+1} 日`,i===0?'start':i===series.length-1?'end':'middle');
  }
 }else{
  marks+=label(left,tickY,showInventoryHistory?first.slice(2).replaceAll('-','/'):short(first));
  if(showInventoryHistory){
   const ref=x(I.reference_date);
   if(ref>left+75&&right-ref>74)marks+=label(ref,tickY,`${I.reference_date.slice(2,4)}年末`,'middle');
   if(boundary&&x(I.cycle_start)-ref>65&&right-x(I.cycle_start)>65)
    marks+=label(x(I.cycle_start),tickY,I.cycle_start.slice(2,7).replace('-','/'),'middle');
  }else if(series.length>4){
   const middle=series[Math.floor(series.length/2)].date;
   marks+=label(x(middle),tickY,short(middle),'middle');
  }
  if(first!==last)marks+=label(right,tickY,showInventoryHistory?last.slice(2).replaceAll('-','/'):short(last),'end');
 }
 function trajectory(rows,cls){
  let path='',move=true;
  rows.forEach((row,i)=>{
   if(!usable(row)){move=true;return;}
   path+=`${move?'M':'L'}${session(i).toFixed(2)},${y(row.total_units).toFixed(2)} `;
   move=false;
  });
  return path?`<path class="${cls}" d="${path.trim()}"/>`:'';
 }
 if(compare)marks+=trajectory(previous,'trend-prior');
 marks+=trajectory(series,'trend-line');
 if(boundary){
  let peak=null,low=null;
  for(const r of history){
   if(!usable(r))continue;
   if(!peak||r.total_units>peak.total_units)peak=r;
   if(r.date>=I.reference_date&&(!low||r.total_units<low.total_units))low=r;
  }
  if(peak)marks+=marker(peak.date,peak.total_units,'trend-last',3.5,'上轮高点')+
    label(x(peak.date),y(peak.total_units)-9,ip(peak.total_units),'middle','trend-label');
  if(low&&low.date!==peak?.date)marks+=marker(low.date,low.total_units,'trend-last',3.5,'本轮前低点')+
    label(x(low.date)-5,y(low.total_units)+16,ip(low.total_units),'end','trend-label');
 }
 if(latest)marks+=marker(latest.date,latest.total_units,'trend-last',3.5,'标准刻度');
 if(!compare)for(const row of series){
  const value=revised.get(row.date);
  if(Number.isFinite(value))marks+=marker(row.date,value,'trend-point',showInventoryHistory?2.4:3,'正式修正');
 }
 const range=showInventoryHistory?'924 至今':compare?'同期对比':'仅看本轮';
 const desc=compare?'按交易日对齐两轮标准刻度':'折线为标准刻度，圆点为正式修正';
 el.innerHTML=`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${range}的 ETF 通道存量走势（份），${desc}">${marks}<g id="trendCursor"></g></svg>`;
 $('inventoryLegend').innerHTML=(compare
  ?'<span><i></i>本轮</span><span class="prior"><i></i>9·24 轮</span>'
  :'<span><i></i>标准刻度</span><span><i></i>正式修正</span>')
  +`<span><i></i>${I.reference_date.slice(0,4)} 年末 = ${I.baseline_units} 份</span>`;
 const gap=history.find(usable)?.date;
 note.textContent=compare?`本轮从 ${first} 起，上轮从 ${I.history?.start??"—"} 起。${gap?'上轮 '+gap+' 起样本齐全。':'上轮暂无完整样本。'}`
  :hasGap?`${firstStandard.date} 起核心样本齐全，此前留空`:`${first} 至 ${last} · 仅标注完整数据`;
 const cursor=$('trendCursor');
 dayPicker(el,series.map(r=>r.date),$('prevDay'),$('nextDay'),xx=>(xx-left)/(right-left)*(series.length-1),i=>{
  const row=series[i],prev=previous[i],xx=session(i),v=revised.get(row.date);
  const value=r=>usable(r)?ip(r.total_units):'—';
  const text=compare
   ?[`本轮 ${row.date}　${value(row)}`,`上轮 ${prev?.date??'—'}　${value(prev)}`]
   :[row.date,`标准 ${value(row)}　修正 ${ip(v)}`];
  $('trendValue').innerHTML=text.map(t=>`<span>${esc(t)}</span>`).join('');
  if(cursor)cursor.innerHTML=line('trend-cursor',xx,top,xx,bottom)
   +(usable(row)?marker(row.date,row.total_units,'trend-last',4.5,'标准刻度'):'')
   +(compare&&usable(prev)?marker(row.date,prev.total_units,'prior-dot',4,'上轮标准刻度'):'');
  return text.join('，')+' 份';
 });
}

const periods={history:$('inventoryHistoryButton'),cycle:$('inventoryCycleButton'),compare:$('inventoryCompareButton')};
for(const [key,button] of Object.entries(periods)){
 button.addEventListener('click',()=>{
  period=key;plot.selectedDate=null;
  for(const [k,btn] of Object.entries(periods))btn.setAttribute('aria-pressed',String(key===k));
  drawInventoryTrend();
 });
}
const P=D.position,ocNow=I?.official_correction?.latest;
const posTiers=['1.8','1.5','2.0'];
const tierData=(p,key)=>key==='1.8'?p:p?.comparisons?.[key];
const tierReady=p=>posTiers.every(key=>{
 const t=tierData(p,key);
 return t?.complete&&t.date===p.date&&t.rule?.multiple===Number(key)&&Number.isFinite(t.retained_units)&&t.groups?.retained?.length;
});
const tierCol=(col,key)=>key==='1.8'?col:col+'_'+key.replace('.','');
let chosenTier='1.8',posMode='retained',compareTiers=true;
const posOK=tierReady(P)&&P.date===D.end&&of?.complete&&of.date===D.end&&of.valid_members===15&&ocNow?.complete&&ocNow.date===D.end
 &&P.series?.at(-1)?.date===D.end&&Math.abs(P.channel_yi-ocNow.value_yi)<1e-6;
let pulseChart=false,bookAug=false,bookPnl=false;
const posButtons={retained:'posRetained',augmented:'posAug',window:'posWindowMix',expanded_pulse:'posExpanded',neutral:'posNeutral',pulse:'posPulse',reference:'posReference',channel:'posChannel'};
function positionMix(key){
 if(!posOK)return;
 for(const [name,id] of Object.entries(posButtons))$(id).setAttribute('aria-pressed',name===key?'true':'false');
 posMode=key;
 const P=tierData(D.position,chosenTier);
 const fixed=['reference','channel','neutral'].includes(key);
 $('posScope').textContent=fixed?'恒价 · 不随门槛变化':chosenTier+' 倍 · 恒价权重';
 const rows=P.groups[key],target=$('posBreakdown');
 const expected=P[key+'_yi'];
 const flow=['pulse','window','expanded_pulse'].includes(key);
 const active=key==='neutral'||key==='pulse';
 const ratios=expected>0;
 const pct=v=>Number.isFinite(v)?(100*v).toFixed(2)+'%':'—';
 const reference=new Map(P.groups.reference.map(r=>[r.name,r.ratio]));
 if(!rows?.length||!rows.every(r=>Number.isFinite(r.value_yi)&&(!ratios||Number.isFinite(r.ratio)))||
     Math.abs(rows.reduce((s,r)=>s+r.value_yi,0)-expected)>1e-6){
   target.textContent='指数分类未齐，暂停显示。';$('posMembers').innerHTML='';$('posBasis').textContent='';return;
 }
 const head=active?'较上轮¹':'折合份';
 const line=(r)=>{
   const diff=reference.get(r.name);
   const last=active?(ratios&&Number.isFinite(diff)?num((r.ratio-diff)*100,1):'—'):ip(r.value_yi*10/(key==='channel'?I.reference_yi:P.reference_yi));
   const label=flow?num(r.value_yi,0):r.value_yi.toLocaleString('zh-CN',{maximumFractionDigits:0});
   const w=ratios?Math.min(100,Math.abs(r.ratio)*100):0;
   return `<div class="pos-line mono"><span>${esc(r.name)}</span><b>${ratios?pct(r.ratio):'—'}</b><span>${label}</span><span>${last}</span><i aria-hidden="true" style="--w:${w}%" class="${r.value_yi<0?'neg':''}"></i></div>`;
 };
 target.innerHTML=`<div class="pos-line"><span>指数</span><span>${flow?'净贡献':'占比'}</span><span>折算亿</span><span>${head}</span></div>`+rows.map(line).join('');
 const basis={augmented:'含分时脉冲试算。窗口外仅补当天净份额变化，仍受各指数留存上限约束。',retained:'15 只同步及独立放量的估算留存。按指数用本轮净增限制余额，买方身份未知。',window:'15 只同步和独立放量窗口的净贡献，已去重，含净赎回。',expanded_pulse:'仅看同步窗口内 15 只的净贡献，含净赎回。',neutral:'10 只中性估算，按同一组历史日期扣除各指数其他持有人的规模。',pulse:'10 只放量窗口的净贡献，包含净赎回，可能为负或超过 100%。',reference:'2025 年末两家汇金在 10 只 ETF 中的直接署名持仓。',channel:'15 只全部持有人的交易所存量，折合份以上年末全通道为基准。'}[key];
 $('posBasis').textContent=`${basis}合计 ${ip(expected)} 亿元。`+(active?'¹ 与上轮披露权重相差的百分点。':'')+(ratios?'':'合计非正，暂不计算占比。');
 const codes=active||key==='reference'?P.members:I.members;
 $('posMembers').innerHTML=rows.map(r=>`<p><b>${esc(r.name)}</b>　${codes.filter(c=>D.instruments[c]?.family===r.name).map(c=>esc(c+' '+D.instruments[c].name)).join('、')}</p>`).join('');
}
function pulseNames(hits){
 return Object.entries(hits).map(([c,bars])=>esc(D.instruments[c]?.family||c)+' '+esc(c)+' '+bars.map(b=>esc(b.time)).join('、')).join(' · ')||'未达标';
}
function renderPulse(t){
 const el=$('pulsePanel'),p=P.pulse5,hits=p?.days?.[D.end];
 const ok=p?.date===D.end&&p.complete&&Number.isFinite(t.augmented_units);
 $('posAug').disabled=!ok;
 $('posAugChart').hidden=!ok;
 if(!ok){
   el.textContent='五分钟分时数据待补，暂停含脉冲试算。'+(p?.gaps?.length?'缺 '+p.gaps.length+' 个交易日。':'');
   return;
 }
 const col=tierCol('extra_codes',chosenTier),amt=tierCol('extra_yi',chosenTier);
 const dates=P.series.filter(r=>p.days[r.date]).reverse();
 const count=dates.reduce((n,r)=>n+(r[col]?r[col].split('|').length:0),0);
 const lines=dates.map(r=>{
   const list=Object.entries(p.days[r.date]),extras=r[col]?r[col].split('|'):[];
   if(!list.length)return '';
   const entries=list.map(([c,bars])=>`<small>${esc(D.instruments[c]?.family||'')} ${esc(c)} · ${extras.includes(c)?'日线窗口外':'日线已覆盖'}<br>${bars.map(b=>esc(b.time)+'　'+ip(b.ratio)+' 倍　超 '+ip(b.excess_yi)+' 亿').join('<br>')}</small>`).join('');
   return `<div class="pulse-row"><b>${esc(r.date.slice(5))} · ${list.length} 只</b><span>${extras.length?'窗口外净变化 '+num(r[amt],2)+' 亿':'均已覆盖'}</span>${entries}</div>`;
 }).join('');
 const open=el.querySelector?.('details')?.open;
 el.innerHTML=`<div class="pulse-head"><b>含 5 分钟脉冲试算</b><strong class="mono">${ip(t.augmented_units)} 份</strong></div>
 ${Object.entries(p.excluded_by_bound?.[D.end]||{}).map(([code,v])=>`<p class="note">${esc(code)} 分时金额未对齐，已核对 48 段成交量。单段至多 ${ip(v)} 亿，低于脉冲门槛，未计入金额基线。</p>`).join('')}
 <div class="pulse-head"><span>${D.end.slice(5)} · ${Object.keys(hits).length} 只达标</span><span>较 ${chosenTier} 倍留存 ${num(t.augmented_units-t.retained_units,2)} 份</span></div>
 <p class="note">${pulseNames(hits)}。成交无方向，买卖主体未知。</p>
 <details ${open?'open':''}><summary>${p.rule.start.slice(5)} 起 · 日线窗口外 ${count} 个 ETF 日</summary>
 <p class="note">按此前 ${p.rule.days} 日同一时段成交额中位数（至少 ${p.rule.min_days} 日有效），同时达到 ${p.rule.multiple} 倍且超出 ${p.rule.excess_yi} 亿元。时间为时段结束。仅在日线窗口外补计该产品当日交易所净份额变化，按恒价折算，赎回扣减。一天多次只记一次，不延至次日。逐指数留存上限仍适用。分时覆盖前沿用日线。</p>${lines}</details>`;
}
function renderPosition(){
 const P=tierData(D.position,chosenTier);
 if(!posOK){
  $('posKpis').textContent='正式份额或基准未齐，暂停推算。';$('posReader').hidden=true;
  $('posBasis').textContent='等待同日完整数据，缺失不填零。';
  return;
 }
 renderPulse(P);
 $('posLink').textContent=`15 只通道 ${ip(ocNow.units)} 份 · 9·24 ↓`;
 $('posTiers').hidden=false;
 const series=D.position.series;
 for(const key of posTiers){
  const btn=$('posT'+key.replace('.','')),t=tierData(D.position,key);
  const prev=series.at(-2)?.[tierCol('retained_units',key)];
  btn.setAttribute('aria-pressed',String(key===chosenTier));
  btn.innerHTML=`<span>${key} 倍 · ${key==='1.8'?'主参考':'对照'}</span><strong class="mono">${ip(t.retained_units)}<small>份</small></strong><small>${Number.isFinite(prev)?'较前日 '+num(t.retained_units-prev,2):'放量留存'}</small>`;
  btn.onclick=()=>{
   chosenTier=key;
   if(['reference','channel','neutral'].includes(posMode))posMode='retained';
   renderPosition();drawPosition();
  };
 }
 $('posKpis').innerHTML=`<span>${chosenTier} 倍留存 <b>${ip(P.retained_units)}</b></span><span>窗口净增 <b>${ip(P.window_units)}</b></span><span>原中性 <b>${ip(P.neutral_units)}</b></span>`;
 $('posWindow').textContent=`${chosenTier} 倍 · 当日 ${P.all_hits.length}/15 放量`+(P.triggered?' · 同步':P.in_window?' · 同步延续':'');
 $('posWarning').textContent=P.warnings.join('。')||`${chosenTier} 倍仅同步留存 ${ip(P.sync_retained_units)} 份，计入单只独立放量后 ${ip(P.retained_units)} 份。早期份额由换手率反推。`;
 $('posAugChart').onclick=()=>{pulseChart=true;positionMix('augmented');drawPosition();};
 $('posCompare').onclick=()=>{pulseChart=false;compareTiers=true;drawPosition();};
 $('posDetail').onclick=()=>{pulseChart=false;compareTiers=false;drawPosition();};
 $('posMethod').innerHTML=`<p><b>主参考 1.8 倍</b>　以 2023 年中为起点，9·24 回测五个披露期的新增份数平均绝对误差约 0.33 份。起点会影响排名。1.5 倍与 2.0 倍用于比较，三档不可相加，也不代表真实持仓上下限。</p><p>以 ${esc(P.reference_date)} 汇金投资和汇金资管两家在 10 只 ETF 的直接署名份额作基准，按 ${esc(P.price_date)} 价格折合 ${ip(P.reference_yi)} 亿元。下方 15 只通道以全部持有人为基准，两种刻度不能加减。</p>
 <p><b>窗口净增</b>　以每只 ETF 前 ${P.rule.volume_days} 日成交量中位数的 ${chosenTier} 倍为门槛。原 10 只中至少 ${P.rule.minimum} 只达标，统计全部 15 只当日及次日净变化，合计 ${ip(P.expanded_pulse_units)} 份。其余日期只计独立达标产品的当日和次日，另计 ${ip(P.window_units-P.expanded_pulse_units)} 份。每只每天只算一次，赎回扣减。</p>
 <p><b>放量留存</b>　按指数逐日累计窗口净变化，以${esc(P.anchor_date)} 收盘以来的同源累计净增为限，交易所数据齐全后再受正式存量相对本轮起点增量限制。上限最低为零，负余额先抵后续净增。窗口外回升不自动补回。仅为资金情景，可能混入普通申购，也可能漏掉换手承接。</p>
 <p><b>原中性</b>　从 10 只交易所存量中扣除历史其他持有人规模的中位数 ${ip(P.background_yi)} 亿元。以组合居中的两期分别计算各指数，负估算按零处理。完整交易所数据起始日前留空。</p>
 <p><b>原放量</b>　仅看原 10 只为 ${ip(P.pulse_units)} 份。从 ${esc(P.anchor_date)} 收盘起，至少 ${P.rule.minimum} 只成交量达到各自前 ${P.rule.volume_days} 日中位数的 ${chosenTier} 倍，累计当日和下一交易日的净变化，重叠只计一次。只看放量当日为 ${ip(P.direct_units)} 份。深市自 ${esc(P.source_start.szse)}、沪市自 ${esc(P.source_start.sse)} 留存份额，首个完整相邻日对起使用交易所差分，此前按换手率反推。</p>
 <p><b>宽松情景</b>　假定其他持有人维持 2025 年末的底量，原 10 只为 ${ip(P.relaxed_units)} 份。若再将样本扩至 15 只并保留相同的上轮汇金分母，估算为 ${ip(P.expanded_units)} 份。其他资金和场内换手都可能影响结果。</p>
 <p>沿用不同历史底量所得结果如下。属于假设敏感性，不能解释为置信区间。</p>
 <table><thead><tr><th>参考期</th><th>其他持有人 / 亿</th><th>本轮 / 份</th></tr></thead><tbody>${P.history.map(r=>`<tr><td>${esc(r.date)}</td><td>${ip(r.other_yi)}</td><td>${ip(r.scenario_units)}</td></tr>`).join('')}</tbody></table>`;
 for(const [key,id] of Object.entries(posButtons))$(id).onclick=()=>positionMix(key);
 positionMix(posMode);
}
function drawBook(){
 const t=tierData(P,chosenTier);
 const days=t.ledger;
 if(!days?.length||days.at(-1).date!==D.end){$('bookCard').hidden=true;return;}
 const canAug=!!days.at(-1).augmented;
 if(!canAug)bookAug=false;
 const pick=r=>bookAug&&r.augmented?r.augmented:r.daily;
 const last=pick(days.at(-1)),el=$('bookChart');
 const names=bookPnl?['累计盈亏','浮动盈亏']:['收盘市值','剩余成本'];
 const keys=bookPnl?['pnl','floating']:['value','cost'];
 $('bookAug').disabled=!canAug;
 for(const [id,on] of [['bookDaily',!bookAug],['bookAug',bookAug],['bookCost',!bookPnl],['bookPnl',bookPnl]]){
   $(id).setAttribute('aria-pressed',String(on));
   $(id).onclick=()=>{if(id==='bookDaily'||id==='bookAug')bookAug=id==='bookAug';else bookPnl=id==='bookPnl';drawBook();};
 }
 $('bookScope').textContent=D.end+' · '+chosenTier+' 倍 · '+(bookAug?'含脉冲':'日线')+'模拟 · 亿元';
 $('bookKpi').innerHTML=[['剩余成本',ip(last.cost)],['收盘市值',ip(last.value)],['浮盈亏',num(last.floating,2)],['浮动收益率',Number.isFinite(last.rate)?num(last.rate,2)+'%':'—'],['已实现',num(last.realized,2)],['累计盈亏',num(last.pnl,2)]].map(([k,v])=>`<span>${k} <b>${v}</b></span>`).join('');
 $('bookLegend').innerHTML=names.map(n=>`<span>${n}</span>`).join('');
 const dates=days.map(x=>x.date),v=days.flatMap(x=>keys.map(k=>pick(x)[k]));
 const lo=Math.min(0,...v),hi=Math.max(0,...v),step=Math.max(1,Math.ceil((hi-lo)/5));
 const frame=chartFrame(el,dates,Math.floor(lo/step)*step,Math.max(step,Math.ceil(hi/step)*step),step,true);
 const {x,y}=frame;
 const curves=keys.map((k,j)=>`<path class="${j?'pulse-path':'trend-line'}" d="${days.map((r,i)=>(i?'L':'M')+x(i).toFixed(1)+' '+y(pick(r)[k]).toFixed(1)).join('')}"/>`).join('');
 dayPicker(el,dates,$('bookPrev'),$('bookNext'),p=>(p-x(0))/(x(1)-x(0)),i=>{
   const row=pick(days[i]),text=dates[i].slice(5)+'　'+keys.map((k,j)=>names[j]+' '+ip(row[k])).join('　');
   frame.draw('模拟账本 · 亿元',curves+`<line x1="${x(i)}" x2="${x(i)}" y1="${frame.top}" y2="${frame.bottom}" class="trend-reference"/>`);
   $('bookDay').textContent=text;return text;
 });
}
let resMetric='resBp',resFull=false,resSame=false;
function drawResponse(){
 const z=D.response,el=$('responseChart');
 if(!z?.complete||z.date!==D.end){$('responseNote').textContent='等待同日份额与指数复核';return;}
 const now=z.latest,tier=now.tiers[chosenTier];
 const pct=n=>Number.isFinite(n)?num(n,2)+'%':'—';
 const efficiency=bp=>Number.isFinite(bp)?pct(bp/100):'样本不足';
 const grade=(r,t)=>[t.fast?'响应转强':'',t.drain?'短期接力':'',r.sustain?'持续接力':''].filter(Boolean).join(' · ')||(t.stress?'承压':'未触发');
 $('responseScope').textContent=z.date+' · '+chosenTier+' 倍';
 $('responseStats').innerHTML=[
  ['放量每百亿',efficiency(tier.bp),'正流入 '+ip(tier.positive)+' 亿'],
  ['五日沪深 300',pct(now.ret5),'剔除最强日 '+pct(now.exbest)],
  ['五日净申赎',num(now.net5)+' 亿','全通道 · '+now.breadth+'/5 指数上涨'],
  ['市场接力',now.sustain?'持续接力':tier.drain?'短期接力':'未确认','二十日达标 '+Math.min(3,now.streak)+'/3 天']
 ].map(([name,val,note])=>`<div><small>${name}</small><b>${val}</b><small>${note}</small></div>`).join('');
 $('responseNote').textContent=(tier.bp===null?'放量正流入不足 100 亿，暂停计算。':tier.fast?'放量响应转强。':tier.stress?'放量承压。':'放量响应未转强。')+
    '全部通道每百亿 '+efficiency(now.all_bp)+'。近 20 日净申赎 '+num(now.net20)+' 亿，沪深 300 '+pct(now.ret20)+'，'+now.breadth20+'/5 指数上涨。';
 const options={resBp:['每百亿涨跌','%',r=>(resFull?r.all_bp:r.tiers[chosenTier].bp)===null?null:(resFull?r.all_bp:r.tiers[chosenTier].bp)/100],
  resRet:['五日涨跌','%',r=>r.ret5],resNet:['全通道五日申赎','亿',r=>r.net5],resRest:['剔除最强日','%',r=>r.exbest]};
 function button(id,on,fn){const b=$(id);b.setAttribute('aria-pressed',String(on));b.onclick=()=>{fn();drawResponse()};}
 for(const k of Object.keys(options))button(k,k===resMetric,()=>{resMetric=k});
 for(const [id,v] of [['resWindow',false],['resFull',true]])button(id,resMetric==='resBp'&&resFull===v,()=>{resFull=v;resMetric='resBp'});
 for(const [id,v] of [['resEvent',false],['resSame',true]])button(id,resSame===v,()=>{resSame=v;el.selectedDate=null});
 const n=Math.min(z.current.length,resSame?z.prior.length:61),stop=z.prior.findIndex(r=>r.date==='2024-11-11')+1;
 const old=resSame?z.prior.slice(0,n):z.prior.slice(stop-n,stop);
 const cur=resSame?z.current.slice(0,n):z.current.slice(-n);
 const [label,unit,get]=options[resMetric],dates=cur.map(r=>r.date),format=n=>n===null?'—':num(n,unit==='亿'?1:2)+unit;
 $('resMarkers').hidden=resSame;
 const period=a=>a[0].date+' 至 '+a.at(-1).date;
 $('responseLegend').innerHTML=`<span>本轮 ${period(cur)}</span><span>上轮 ${period(old)}</span><small>${label} · ${unit}</small>`;
 const values=[0,...cur.map(get),...old.map(get)].filter(Number.isFinite);
 const low=Math.min(...values),high=Math.max(...values),size=Math.max(.01,(high-low)/5),base=10**Math.floor(Math.log10(size));
 const step=base*([1,2,2.5,5,10].find(v=>v*base>=size)||10);
 const frame=chartFrame(el,dates,Math.floor(low/step)*step,Math.ceil(high/step)*step||(!low?step:0),step);
 const {x,y,top,bottom}=frame;
 function path(rows,style){
  let line='',dots='',pen=false;
  rows.forEach((r,i)=>{const v=get(r);if(!Number.isFinite(v)){pen=false;return;}
   line+=(pen?'L':'M')+x(i).toFixed(1)+' '+y(v).toFixed(1);pen=true;
   if(!Number.isFinite(get(rows[i-1]||r))||!Number.isFinite(get(rows[i+1]||r))||i===0||i===n-1)
    dots+=`<circle cx="${x(i)}" cy="${y(v)}" r="1.9" fill="var(--${style==='pulse-path'?'amber':'accent'})"/>`;
  });
  return `<path class="${style}" d="${line}"/>`+dots;
 }
 let paths=path(old,'pulse-path')+path(cur,'trend-line');
 for(const [id,date] of [['resA','2024-09-24'],['resB','2024-10-22'],['resC','2024-11-11']]){
  const j=old.findIndex(r=>r.date===date);
  $(id).disabled=j<0;$(id).onclick=()=>{el.selectedDate=dates[j];drawResponse()};
  if(!resSame&&j>=0)paths+=`<line x1="${x(j)}" x2="${x(j)}" y1="${top}" y2="${bottom}" stroke="var(--amber)" stroke-dasharray="2 5" opacity=".55"/>`;
 }
 dayPicker(el,dates,$('resPrev'),$('resNext'),p=>(p-x(0))/(x(1)-x(0)),i=>{
  const dot=(r,col)=>Number.isFinite(get(r))?`<circle cx="${x(i)}" cy="${y(get(r))}" r="4" fill="var(--${col})"/>`:'';
  frame.draw(label,paths+`<line x1="${x(i)}" x2="${x(i)}" y1="${top}" y2="${bottom}" class="trend-reference"/>`+dot(old[i],'amber')+dot(cur[i],'accent'));
  const read=r=>r.date+'　'+format(get(r))+' · '+grade(r,r.tiers[chosenTier]);
  const text='本轮 '+read(cur[i])+'\n上轮 '+read(old[i]);
  $('resDay').textContent=text;return text;
 });
 $('resInfo').textContent=(resSame?'从两轮建仓首日起按交易日序号对齐。':'本轮最近 '+n+' 日对照上轮截至 11 月 11 日的等长区间，竖线标出上轮关键日。')+'横轴显示本轮日期，同列不代表同一市场阶段。'+(resMetric==='resBp'?'断线表示正流入不足 100 亿。':'');
}
function drawPosition(){
 if(!posOK)return;
 drawBook();drawResponse();
 const el=$('posChart');
 const rows=pulseChart?P.series.filter(r=>Number.isFinite(r.augmented_units)):compareTiers?P.series.filter(r=>Number.isFinite(r.retained_units)):P.series;
 const dates=rows.map(r=>r.date);
 const cols=pulseChart?['retained_units','augmented_units'].map(c=>tierCol(c,chosenTier)):compareTiers?posTiers.map(k=>tierCol('retained_units',k)):[tierCol('retained_units',chosenTier),tierCol('window_units',chosenTier),'neutral_units'];
 const labels=pulseChart?[chosenTier+' 倍留存','含脉冲试算']:compareTiers?posTiers.map(k=>k+' 倍'):[chosenTier+' 倍留存','窗口净增','原中性'];
 $('posLegend').innerHTML=labels.map(s=>`<span>${s}</span>`).join('')+'<small>单位 · 份</small>';
 $('posAugChart').setAttribute('aria-pressed',String(pulseChart));
 $('posCompare').setAttribute('aria-pressed',String(!pulseChart&&compareTiers));
 $('posDetail').setAttribute('aria-pressed',String(!pulseChart&&!compareTiers));
 const values=rows.flatMap(r=>cols.map(c=>r[c])).filter(Number.isFinite);
 const min=Math.min(...values),max=Math.max(...values);
 const step=pulseChart||compareTiers?Math.max(.1,Math.ceil((max-min)*2)/10):Math.max(1,Math.ceil((Math.max(1,max)-Math.min(0,min))/5));
 const lo=Math.floor((pulseChart||compareTiers?min:Math.min(0,min))/step)*step;
 const hi=lo+Math.max(1,Math.ceil((max-lo)/step))*step;
 const frame=chartFrame(el,dates,lo,hi,step);
 const {x,y,top,bottom}=frame;
 function curve(key,style){
  let path='',pen=false;
  rows.forEach((r,i)=>{const v=r[key];if(Number.isFinite(v)){path+=(pen?'L':'M')+x(i).toFixed(1)+' '+y(v).toFixed(1);pen=true;}else pen=false;});
  return `<path class="${style}" d="${path}"/>`;
 }
 const paths=curve(cols[1],'pulse-path')+(pulseChart?'':curve(cols[2],'neutral-path'))+curve(cols[0],'trend-line');
 dayPicker(el,dates,$('posPrev'),$('posNext'),p=>(p-x(0))/(x(1)-x(0)),j=>{
  const r=rows[j],cx=x(j);
  const dot=(v,col)=>Number.isFinite(v)?`<circle cx="${cx}" cy="${y(v)}" r="4" fill="var(--${col})"/>`:'';
  frame.draw(labels.join('、')+'，单位为份',paths+`<line x1="${cx}" x2="${cx}" y1="${top}" y2="${bottom}" class="trend-reference"/>`+dot(r[cols[1]],'amber')+dot(r[cols[2]],'muted')+dot(r[cols[0]],'accent'));
  const text=r.date.slice(5)+'　'+cols.map((col,i)=>labels[i].replace(' 倍','×')+' '+ip(r[col])).join('　');
  $('posDay').textContent=text;
  return text;
 });
}
renderPosition();
function drawDashboardCharts(){drawFlowTrend();drawInventoryTrend();drawPosition();}
drawDashboardCharts();
window.addEventListener('resize',drawDashboardCharts);

function renderMoverBars(rows){
 const el=$('focusBars'),max=Math.ceil(Math.max(0,...rows.map(r=>Math.abs(r.net)))/10)*10;
 if(!max){el.innerHTML='<p class="note">当日暂无净申购或净赎回排名。</p>';return;}
 el.innerHTML=`<ol class="mover-list" role="list">${rows.map(r=>`<li class="mover-row"><div class="mover-label"><span class="mover-name">${esc(r.x.name)} <span class="mover-code mono">${esc(r.x.code)}</span></span><strong>${val(r.net)}</strong></div><div class="mover-track" aria-hidden="true"><span class="${r.net<0?'outflow':'inflow'}" style="width:${Math.abs(r.net)/max*50}%"></span></div></li>`).join('')}</ol>
 <div class="mover-scale mono" aria-hidden="true"><span>−${max}</span><span>0</span><span>+${max}</span></div>`;
}

function renderFocus(){
 const complete=!!(of&&of.complete&&Number.isFinite(of.net_estimate)&&of.valid_members===of.expected_members);
 const state=O.tracking?.latest?.risk.state;
 $('focusStage').textContent=complete?`交易所正式份额${state?` · ${state}`:''}`:'交易所份额';
 if(!complete){
  $('focusDirection').textContent='正式份额未齐全';
  $('focusAmount').textContent='';
  $('focusSubline').textContent=`覆盖 ${of?.valid_members??0}/${of?.expected_members??15}，暂不展示合计。`;
  $('focusRows').innerHTML='<tr><td colspan="6">已取得的逐只数据见「全部 15 只」。</td></tr>';
  $('focusMobile').innerHTML='<div class="empty">已取得的逐只数据见「全部 15 只」。</div>';
  $('focusBars').textContent='正式份额未齐全，已披露数据可在全部明细中查看。';
  $('interpretation').hidden=true;
  return;
 }
 const items=Object.values(O.instruments||{}).filter(x=>x&&x.latest&&Number.isFinite(x.latest.net_estimate));
 const rows=items.map(x=>{
  const ser=Array.isArray(x.series)?x.series:[];
  const idx=ser.findIndex(y=>y.date===x.latest.date);
  const prev=idx>0&&Number.isFinite(ser[idx-1]?.net_estimate)?ser[idx-1].net_estimate:null;
  const sign=Math.sign(x.latest.net_estimate);
  let streak=0;
  for(let i=ser.length-1;i>=0;i--){const v=ser[i].net_estimate;if(!Number.isFinite(v)||sign===0||Math.sign(v)!==sign)break;streak++;}
  return {x,net:x.latest.net_estimate,prev,w5:(x.w5&&x.w5.complete)?x.w5.net_estimate:null,
   pct:Number.isFinite(x.latest.share_change_pct)?x.latest.share_change_pct:null,streak};
 }).sort((a,b)=>b.net-a.net);
 const buys=rows.filter(r=>r.net>0).slice(0,3);
 const sells=rows.filter(r=>r.net<0).slice(-3).reverse();
 const show=[...buys,...sells];
 renderMoverBars(show);
 const fmtPct=v=>v===null||v===undefined?'—':(v>0?'+':'')+v.toFixed(2)+'%';
 const streakText=(n,sign)=>n>=2?(sign>0?`连续${n}日净申购`:`连续${n}日净赎回`):'—';
 const rowHtml=r=>`<tr><td class="name"><b>${esc(r.x.name)}</b><small>${r.x.code} · ${esc(r.x.family)}</small></td><td>${val(r.net)}</td><td>${val(r.prev)}</td><td>${val(r.w5)}</td><td>${fmtPct(r.pct)}</td><td>${streakText(r.streak,Math.sign(r.net))}</td></tr>`;
 $('focusRows').innerHTML=show.map(rowHtml).join('')||'<tr><td colspan="6">尚无可用正式份额</td></tr>';
 $('focusMobile').innerHTML=show.map(r=>`<div class="cardrow"><b>${esc(r.x.name)}</b><small>${r.x.code} · ${esc(r.x.family)}</small><div class="cardmetrics"><span><small>今日净申赎</small>${val(r.net)}</span><span><small>前日</small>${val(r.prev)}</span><span><small>5日累计</small>${val(r.w5)}</span><span><small>份额变化</small>${fmtPct(r.pct)}</span></div><small>${streakText(r.streak,Math.sign(r.net))}</small></div>`).join('')||'<div class="empty">尚无可用正式份额</div>';
 const dir=of.net_estimate>0?'净申购':of.net_estimate<0?'净赎回':'基本持平';
 $('focusDirection').textContent=`ETF 通道${dir}`;
 $('focusAmount').textContent=of.net_estimate===0?'':`${num(Math.abs(of.net_estimate)).slice(1)} 亿`;
 $('focusAmount').className=`focus-amount${of.net_estimate>0?' up':of.net_estimate<0?' dn':''}`;
 $('focusSubline').textContent=`${of.expected_members}只中 ${of.inflow_count}只增加、${of.outflow_count}只减少${O.w5?.complete?` · 近5日 ${num(O.w5.net_estimate)} 亿`:''} · 买卖主体未确认（I0）`;
 const fams=Object.entries(O.families||{}).map(([name,f])=>{
  const net=Number.isFinite(f?.latest?.net)?f.latest.net:null;
  const members=f?.members||[];
  const pos=members.filter(c=>Number.isFinite(O.instruments?.[c]?.latest?.net_estimate)&&O.instruments[c].latest.net_estimate>0).length;
  const neg=members.filter(c=>Number.isFinite(O.instruments?.[c]?.latest?.net_estimate)&&O.instruments[c].latest.net_estimate<0).length;
  return {name,net,members:members.length,pos,neg};
 }).filter(x=>x.net!==null);
 const posF=fams.filter(x=>x.net>0).sort((a,b)=>b.net-a.net);
 const negF=fams.filter(x=>x.net<0).sort((a,b)=>a.net-b.net);
 const buyText=posF.length?`主要净申购：${posF.slice(0,3).map(x=>`${x.name} ${num(x.net)}（${x.pos}/${x.members} 增加）`).join('、')}。`:'';
 const sellText=negF.length?`主要净赎回：${negF.slice(0,3).map(x=>`${x.name} ${num(x.net)}（${x.neg}/${x.members} 减少）`).join('、')}。`:'';
 const pace=O.w5?.complete?`此前 4 日合计：${num(O.w5.net_estimate-of.net_estimate)} 亿。`:'';
 const notes=[buyText,sellText,pace].filter(Boolean);
 $('interpretation').hidden=!notes.length;
 $('interpretationRows').innerHTML=notes.map(x=>`<li>${esc(x)}</li>`).join('');
}
renderFocus();
async function renderMarketFlow(){
 const kpis=$('marketFlowKpis'); if(!kpis)return;
 const mfUrl='/tools/national-team-etf/data/market_flow/latest.json';
 let mf=null;
 try{
  if(typeof fetch!=='function')throw new Error('fetch unavailable');
  const r=await fetch(mfUrl,{cache:'no-store'});
  if(!r.ok)throw new Error('HTTP '+r.status);
  mf=await r.json();
 }catch(err){
  $('marketFlowScope').textContent='尚未取到全市场辅助报告；缺失不补0。';
  kpis.innerHTML='<div class="empty">全市场背景未同步或当前预览环境无法读取。</div>';
  return;
 }
 if(!mf||mf.status!=='ok'){
  $('marketFlowScope').textContent='全市场辅助报告状态异常，暂不展示。';
  kpis.innerHTML='<div class="empty">辅助报告未通过状态检查。</div>';
  return;
 }
 const s=mf.summary||{},q=mf.quality||{};
 const core=Number.isFinite(D.exchange?.latest?.net_estimate)?D.exchange.latest.net_estimate:null;
 const coreComplete=!!(D.exchange?.latest?.complete&&D.exchange.latest.valid_members===D.exchange.latest.expected_members);
 const stock=Number.isFinite(s.stock_net_flow_yi)?s.stock_net_flow_yi:null;
 const all=Number.isFinite(s.net_flow_yi)?s.net_flow_yi:null;
 let relation='—';
 if(Number.isFinite(stock)&&Number.isFinite(core)&&Math.abs(stock)>=1){
  relation=`${(core/stock*100).toFixed(0)}%`;
 }
 if(Number.isFinite(stock)&&Number.isFinite(core)&&Math.sign(stock)!==Math.sign(core))relation='方向背离';
 const ymd=x=>x&&String(x).length===8?`${String(x).slice(0,4)}-${String(x).slice(4,6)}-${String(x).slice(6)}`:(x||'—');
 const gen=mf.generated_at?String(mf.generated_at).replace('T',' ').slice(0,16):'—';
 $('marketFlowScope').textContent=`报告日 ${ymd(mf.trade_date)}（对比 ${ymd(mf.previous_trade_date)}） · 生成 ${gen} · AkShare ${mf.akshare_version||'—'}`;
 const kpi=(label,value,sub)=>`<div class="kpi"><div class="label">${esc(label)}</div><div class="value">${value}</div><div class="note">${esc(sub||'')}</div></div>`;
 kpis.innerHTML=[
  kpi('全市场非货币ETF',Number.isFinite(all)?val(all):'—',s.direction||''),
  kpi('其中股票型',Number.isFinite(stock)?val(stock):'—','排除债券/商品/跨境'),
  kpi('核心15 / 股票型',coreComplete?val(core):'<span class="risk">正式份额未齐</span>',coreComplete?('占股票型（含跨境） '+relation):'不以缺数估算')
 ].join('');
 const coreSet=new Set((D.pools?.core15?.members??[]).map(String));
 const row=(r)=>{
  const code=String(r.ts_code||'').split('.')[0];
  const isCore=coreSet.has(code);
  const pct=Number.isFinite(r.share_change_pct)?r.share_change_pct*100:null;
  return `<tr${isCore?' class="market-flow-core"':''}><td class="name"><b>${esc(r.name)}</b><small>${esc(code)} · ${esc(r.fund_type)}</small></td><td>${val(r.estimated_flow_yi)}</td><td>${pct===null?'—':(pct>0?'+':'')+pct.toFixed(2)+'%'}</td></tr>`;
 };
 const rows=(arr,id,empty)=>$(id).innerHTML=(arr&&arr.length?arr.map(row).join(''):`<tr><td colspan="3">${empty}</td></tr>`);
 rows(mf.top_subscriptions,'marketFlowBuys','无净申购');
 rows(mf.top_redemptions,'marketFlowSells','无净赎回');
 const totalSub=Number.isFinite(s.gross_subscription_yi)?num(s.gross_subscription_yi):'—';
 const totalRedeem=Number.isFinite(s.gross_redemption_yi)?num(-Math.abs(s.gross_redemption_yi)):'—';
 $('marketFlowQuality').textContent=`纳入 ${q.included_etfs??'—'} 只 · 排除货币 ${q.excluded_money_etfs??'—'} 只 · 交易所未匹配 ${q.exchange_unmatched_etfs??'—'} 只 · 未估值变化 ${q.unvalued_changed_etfs??'—'} 只 · 总申购分项 ${totalSub} 亿 / 总赎回分项 ${totalRedeem} 亿。`;
 const j=$('marketFlowJson'); if(j)j.href=mfUrl;
 const c=$('marketFlowHistory'); if(c)c.href='/tools/national-team-etf/data/market_flow/history.csv';
}
renderMarketFlow();
$('officialScope').textContent=`业务日 ${D.end}；资料状态：${O.stage}。正式份额与不复权价格配对覆盖 ${of.valid_members}/15。上交所口径为当日清算后份额；深交所按业务日记账，T日晚间初值以T+1早间更新为准。两日均取自同一交易所披露序列，份额披露精度为100份。`;
const ors=Object.values(O.instruments).sort((a,b)=>(a.latest?.net_estimate??Infinity)-(b.latest?.net_estimate??Infinity));
const shares=x=>x===null||x===undefined?'—':(x/1e8).toLocaleString('zh-CN',{minimumFractionDigits:4,maximumFractionDigits:4});
$('officialRows').innerHTML=ors.map(x=>{let r=x.latest;return `<tr><td class="name"><b>${esc(x.name)}</b><small>${x.code} · ${esc(x.family)}</small></td><td>${shares(r?.previous_shares)}</td><td>${shares(r?.shares)}</td><td>${r?.share_change===null||!r?'—':num(r.share_change/1e8,4)}</td><td>${r?.share_change_pct===null||!r?'—':num(r.share_change_pct,2)+'%'}</td><td>${val(r?.net_estimate)}</td><td>${val(x.w5.net_estimate)}</td><td><span class="pill risk">${esc(x.tracking?.latest?.risk.state??'数据不足')}</span><small>已观察${x.tracking?.observed_sessions??0}日${x.tracking?.peak_window_complete?'':'；回撤窗口未满63日'}</small></td><td><a href="${esc(x.url||x.source_page||'#')}">${x.source==='sse'?'上交所':x.source==='szse'?'深交所':'待获取'}</a><small>${esc(x.fetched_at||x.error||'尚无记录')}${x.source==='szse'?(x.next_morning_collected?' · 次日早间后采集':' · 当晚初值仍待复核'):''}</small></td></tr>`}).join('');
$('officialMobile').innerHTML=ors.map(x=>{let r=x.latest;return `<div class="cardrow"><b>${esc(x.name)}</b><small>${x.code} · ${esc(x.family)}</small><span class="pill risk">${esc(x.tracking?.latest?.risk.state??'数据不足')}</span><div class="cardmetrics"><span><small>份额变化 / 亿份</small>${r?.share_change===null||!r?'—':num(r.share_change/1e8,4)}</span><span><small>敞口估算 / 亿元</small>${val(r?.net_estimate)}</span><span><small>5日 / 亿元</small>${val(x.w5.net_estimate)}</span><span><small>份额变化比例</small>${r?.share_change_pct===null||!r?'—':num(r.share_change_pct,2)+'%'}</span></div><small>已观察${x.tracking?.observed_sessions??0}日 · ${esc(x.fetched_at??'待获取')}</small></div>`}).join('');
$('officialFamilies').innerHTML=Object.entries(O.families??{}).sort((a,b)=>(a[1].latest?.w5.net??Infinity)-(b[1].latest?.w5.net??Infinity)).map(([name,x])=>{const r=x.latest;return `<tr><td>${esc(name)}<small>核心${x.members.length}只</small></td><td>${val(r?.net)}</td><td>${val(r?.w5.complete?r.w5.net:null)}</td><td>${val(r?.w10.complete?r.w10.net:null)}</td><td>${val(r?.w20.complete?r.w20.net:null)}</td><td>${esc(r?.risk.state??'数据不足')}</td></tr>`}).join('');
$('officialDays').innerHTML=O.series.filter(x=>x.complete).slice(-10).reverse().map(x=>`<tr><td>${x.date}</td><td>${val(x.net_estimate)}</td><td>${x.outflow_count} / ${x.inflow_count}</td><td>${x.valid_members}/15</td></tr>`).join('')||'<tr><td colspan="4">连续正式份额尚不完整</td></tr>';
let chart=D.pools.core15.series;
function drawChart(){const max=Math.max(1,...chart.map(x=>Math.abs(x.net??0))),W=Math.max(280,$('chart').clientWidth||720),H=200,mid=94,step=(W-70)/chart.length;
$('chart').innerHTML=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="核心15只近100交易日净申赎柱形图"><line x1="42" x2="${W-12}" y1="${mid}" y2="${mid}" stroke="var(--line)"/><text x="0" y="20" fill="var(--muted)" font-size="11">${Math.round(max)}</text><text x="18" y="98" fill="var(--muted)" font-size="11">0</text>${chart.map((r,i)=>r.net===null?'':`<rect x="${42+i*step}" y="${r.net>0?mid-r.net/max*72:mid}" width="${Math.max(1,step*.72)}" height="${Math.abs(r.net)/max*72}" fill="${r.net>0?'var(--red)':'var(--green)'}"><title>${r.date} ${num(r.net)}亿元</title></rect>`).join('')}<text x="42" y="190" fill="var(--muted)" font-size="12">${chart[0].date}</text><text x="${W-12}" y="190" text-anchor="end" fill="var(--muted)" font-size="12">${chart.at(-1).date}</text></svg>`;}
drawChart();window.addEventListener('resize',drawChart);
function funds(){const mode=$('pool').value,q=$('search').value.trim().toLowerCase(),only=$('onlyRisk').checked;let rs=Object.values(D.instruments).filter(x=>mode==='all'||mode==='core'&&x.core||mode==='fixed'&&x.pool==='fixed_watch'||mode==='candidates'&&x.pool==='discovery_candidate').filter(x=>(x.code+x.name+x.family).toLowerCase().includes(q)).filter(x=>!only||x.latest?.risk.memory.active);rs.sort((a,b)=>(b.latest?.risk.memory.peak_level??-1)-(a.latest?.risk.memory.peak_level??-1)||(a.latest?.w5.net??Infinity)-(b.latest?.w5.net??Infinity));
$('fundRows').innerHTML=rs.map(x=>{let r=x.latest;return `<tr><td class="name"><b>${esc(x.name)}</b><small>${x.code} · ${esc(x.family)}</small></td>${r?[val(r.net),val(r.w5.net),val(r.w10.net),val(r.w20.net),`<span class="mono">${(r.share_dd*100).toFixed(1)}%</span>`,`<span class="pill risk">${esc(r.stale?'数据陈旧':r.risk.state)}</span>`,`<span class="pill">${esc(x.identity_evidence.level)}</span><small>${esc(x.behavior_clues.label)}</small>`].map(y=>'<td>'+y+'</td>').join(''):'<td colspan="7">数据不足</td>'}</tr>`}).join('')||'<tr><td colspan="8" class="empty">没有符合条件的ETF</td></tr>';
$('mobileRows').innerHTML=rs.map(x=>{let r=x.latest;return `<div class="cardrow"><b>${esc(x.name)}</b><small>${x.code} · ${esc(x.family)}</small><span class="pill risk">${esc(r?.stale?'数据陈旧':r?.risk.state??'数据不足')}</span> <span class="pill">${esc(x.identity_evidence.level)}</span><small>${esc(x.behavior_clues.label)}</small>${r?`<div class="cardmetrics"><span><small>今日 / 亿元</small>${val(r.net)}</span><span><small>5日 / 亿元</small>${val(r.w5.net)}</span><span><small>10日 / 亿元</small>${val(r.w10.net)}</span><span><small>份额回撤</small>${(r.share_dd*100).toFixed(1)}%</span></div>`:''}</div>`}).join('')||'<div class="empty">没有符合条件的ETF</div>';$('fundCount').textContent=`显示 ${rs.length} 只；金额均为亿元，— 表示缺数据。身份等级与风险状态互相独立。`;}
['pool','search','onlyRisk'].forEach(id=>$(id).addEventListener(id==='search'?'input':'change',funds));funds();
$('familyScope').textContent=`以下家族使用固定境内扩展池 ${D.pools.fixed_domestic.members.length} 只；与上方核心15只不是同一分母。流出广度只统计超出舍入误差的单日净赎回。`;
$('familyRows').innerHTML=Object.entries(D.families).sort((a,b)=>(a[1].latest?.w5.net??0)-(b[1].latest?.w5.net??0)).map(([name,v])=>{let r=v.latest;return `<tr><td>${esc(name)}<small>${v.members.length}只</small></td><td>${val(r?.net)}</td><td>${val(r?.w5.net)}</td><td>${val(r?.w10.net)}</td><td>${r?.outflow_breadth===null?'—':((r?.outflow_breadth??0)*100).toFixed(0)+'%'}</td><td>${r?.valid_members??0}/${r?.expected_members??v.members.length}</td><td>${esc(r?.stale?'数据陈旧':r?.risk.state??'数据不足')}</td></tr>`}).join('');
$('discoveryScope').textContent=`当前目录 ${D.discovery.catalogue_count} 只，分页${D.discovery.catalogue_complete?'完整':'不完整'}；扫描境内股票候选 ${D.discovery.scanned} 只，其中 ${D.discovery.valid_current} 只取到当日日线；目录中 ${D.discovery.cross_border_excluded} 只跨境单独排除。`;
function discovery(){let mode=$('direction').value,rs=D.discovery.queue.filter(x=>x.current);rs.sort((a,b)=>mode==='small'?Math.abs(a.net??Infinity)-Math.abs(b.net??Infinity):mode==='in'?(b.w5.net??-Infinity)-(a.w5.net??-Infinity):(a.w5.net??Infinity)-(b.w5.net??Infinity));$('discoveryRows').innerHTML=rs.slice(0,30).map(x=>`<tr><td class="name">${esc(x.name)}<small>${x.code} · ${esc(x.family)}</small></td><td>${val(x.net)}</td><td>${val(x.w5.net)}</td><td>${x.net===null?'数据不足':x.net_low<=0&&x.net_high>=0?'是，保留线索':'否，方向较稳'}</td><td>${x.in_fixed?'固定观察':'新发现候选'}</td></tr>`).join('')||'<tr><td colspan="5">尚无有效扫描数据</td></tr>';}$('direction').addEventListener('change',discovery);discovery();
$('qualitySummary').innerHTML=`<p>核心15只正式份额估值覆盖 <b>${of.valid_members}/15</b>；历史换手率反推覆盖 ${core.valid_members}/${core.expected_members}。正式份额敞口估算 ${num(of.net_estimate)} 亿元，反推 ${num(core.net)} 亿元，${of.complete?'相差 '+num(of.net_estimate-core.net)+' 亿元':'缺口未填补'}。${ors.filter(x=>x.latest?.outside_vendor_rounding).length}只当日正式份额落在反推舍入范围之外，不能仅靠舍入边界解释。</p><p>两条序列各自相邻日计算，完整历史反推未被短期官方数据悄然拼接覆盖。正式份额历史持续累积，已记录 ${(O.revisions??[]).length} 次数值修订；修订保留旧值和来源。历史披露份额锚点 ${D.quality.official_share_observations} 个。全部视图来自同一构建 <span class="mono">${esc(D.build_id)}</span>，修订后整表重算；缺失不会补0。</p>`;
$('qualityDetails').innerHTML=`<p>指数当日缺口：${esc(D.quality.missing_indices.join('、')||'无')}；不使用另一指数替代。隔离/异常记录 ${D.quality.issues.length} 条。</p><p>核心池5日舍入边界：${range(core.w5)}。边界只反映换手率舍入，不涵盖所有数据风险。</p><ul>${D.quality.crosscheck.map(x=>`<li>${x.code}：${esc(x.status)}${x.error?'（本次接口未取得可核验结果）':''}</li>`).join('')}</ul><p>历史披露锚点：</p><ul>${D.quality.official_share_checks.map(x=>`<li>${x.code} ${x.date}：${x.deviation_pct===null?'无同日记录':'反推份额偏差 '+x.deviation_pct.toFixed(4)+'%'}，<a href="${esc(x.source)}">原始报告</a></li>`).join('')}</ul><p>当日独立对账没有通过的标的不会显示“已核验准确”。</p>`;
$('evaluation').textContent=`当前修订数据回放中，核心池有 ${ev.n} 个可观察后续10日的持续流出事件，后续资金持续性代理命中 ${ev.proxy_hits} 次。身份准确率、召回率尚无真实交易标签，未给出数值。`;
$('download').onclick=()=>{const b=new Blob([JSON.stringify(D,null,2)],{type:'application/json'}),url=URL.createObjectURL(b),link=document.createElement('a');link.href=url;link.download='国家队观察_'+D.end+'_'+D.version+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
window.GJD={buildId:D.build_id,end:D.end,coreNet:core.net,officialNet:of.net_estimate,coreCount:D.pools.core15.members.length,inventoryUnits:I?.complete?I.latest.total_units:null,inventoryNetUnits:I?.complete?I.latest.net_added_units:null};
/* 三阶段版本条：盘中 / 盘后 / 次日。三者各自成版，后一版替代前一版。 */
window.StageCards=(function(){
  const st={intraday:null,postclose:null};
  const $=id=>document.getElementById(id);
  function card(o){return `<a class="stage-card${o.active?' is-active':''}" href="${o.href}">`+
    `<div class="stage-head"><span class="stage-name">${esc(o.name)}</span><span class="stage-badge ${o.tone}">${esc(o.badge)}</span></div>`+
    `<div class="stage-date">${esc(o.date||'待更新')}</div>`+
    `${o.desc?`<div class="stage-desc">${esc(o.desc)}</div>`:''}</a>`;}
  function draw(){
    const el=$('stageCards');if(!el)return;
    const live=st.intraday,pc=st.postclose;
    const active=live?.fresh?'intraday':pc?.pending_review&&pc.business_date>=D.end?'postclose':'verified';
    const pcBadge=pc?(pc.stage==='postclose_evening'?'晚间值':pc.stage==='postclose_partial'?'部分披露':
      (pc.pending_review?'初值级':'已被替代')):'待生成';
    const pcDesc=pc&&Number.isFinite(pc.primary_net_yi)
      ? (pc.stage==='postclose_evening'?`交易所净申赎 ${num(pc.primary_net_yi,2)} 亿`:
         pc.stage==='postclose_partial'?`SSE 10只 ${num(pc.primary_net_yi,2)} 亿，SZSE 待披露`:
         `反推净申赎 ${num(pc.primary_net_yi)} 亿`)
      : pc&&Number.isFinite(pc.vendor?.net_yi)?`反推净申赎 ${num(pc.vendor.net_yi)} 亿`:pc?'反推净额未齐':'';
    el.innerHTML=[
      card({name:'盘中',href:'#intraday',badge:'线索级',tone:'tone-live',date:live?.date,
        desc:live?.status||'等待实时行情',active:active==='intraday'}),
      card({name:'盘后',href:'#postclose',badge:pcBadge,tone:'tone-provisional',
        date:pc?.business_date,desc:pcDesc,active:active==='postclose'}),
      card({name:'次日',href:'#official',badge:of.complete?'定稿级':'待复核',tone:'tone-verified',
        date:D.end,desc:of.complete?'交易所正式份额':'正式份额未齐',active:active==='verified'}),
    ].join('');
  }
  draw();
  return {set(k,v){
    const prev=st[k];
    if(prev===v||k==='intraday'&&prev?.date===v.date&&prev?.status===v.status)return;
    st[k]=v;draw();
  }};
})();
/* 盘后三档：15:45 早值 / 19:30 晚间值 / 部分披露。晚间值优先用交易所份额。 */
(function(){
  const f=u=>fetch(u,{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);
  function legacy(){
    $('postcloseScope').textContent='暂无可用盘后初值。';
    $('postcloseBody').innerHTML='<p class="note"><a href="#official">查看交易所正式份额</a></p>';
  }
  function table(rows){return '<div class="scroll"><table><thead><tr><th>项目</th><th>值</th></tr></thead><tbody>'+
      rows.map(([label,value])=>`<tr><td>${esc(label)}</td><td>${esc(value)}</td></tr>`).join('')+'</tbody></table></div>';}
  function render(x){
    const o=x.official||{},v=x.vendor||{},iv=x.inventory||{},fl=x.flattened||{};
    const primary=x.primary||((o.complete)?'official':'vendor');
    const pn=Number.isFinite(x.primary_net_yi)?x.primary_net_yi:
      (primary==='official'?o.net_yi:primary==='official_sse'?(o.sse||{}).net_yi:v.net_yi);
    const scope=x.stage==='postclose_evening'
      ? `业务日 ${x.business_date} · 晚间值：SSE 正式 + SZSE T日晚间初值${x.superseded_by?' · 已由正式版替代':' · 待次晨修订'}`
      : x.stage==='postclose_partial'
      ? `业务日 ${x.business_date} · 部分披露：SSE 10只已出，SZSE 5只待披露`
      : `业务日 ${x.business_date} · ${x.pending_review?'待次日复核':'已由正式版替代'} · 反推结果不可作定稿`;
    $('postcloseScope').textContent=scope;
    let rows;
    if(primary==='official'){
      rows=[
        ['交易所净申赎',Number.isFinite(pn)?num(pn,2)+' 亿元':'数据不足'],
        ['其中 SSE 10只',Number.isFinite((o.sse||{}).net_yi)?num(o.sse.net_yi,2)+' 亿元':'—'],
        ['其中 SZSE 5只',Number.isFinite((o.szse||{}).net_yi)?num(o.szse.net_yi,2)+' 亿元':'—'],
        ['官方份额覆盖',(o.coverage??0)+'/'+(o.expected??15)],
        ['核心 15 只成交额',Number.isFinite(v.amount_yi)?num(v.amount_yi).replace(/^\+/,'')+' 亿元':'—'],
      ];
    }else if(primary==='official_sse'){
      rows=[
        ['SSE 10只小计',Number.isFinite(pn)?num(pn,2)+' 亿元':'数据不足'],
        ['SZSE 5只','待披露'],
        ['官方份额覆盖',(o.coverage??0)+'/'+(o.expected??15)],
        ['核心 15 只成交额',Number.isFinite(v.amount_yi)?num(v.amount_yi).replace(/^\+/,'')+' 亿元':'—'],
      ];
    }else{
      rows=[
        ['反推净申赎',Number.isFinite(pn)?num(pn)+' 亿元':'数据不足'],
        ['核心 15 只成交额',Number.isFinite(v.amount_yi)?num(v.amount_yi).replace(/^\+/,'')+' 亿元':'—'],
        ['10 份刻度',Number.isFinite(iv.total_units)?ip(iv.total_units)+' 份':'数据不足'],
        ['本轮净新增',Number.isFinite(iv.net_added_units)?num(iv.net_added_units,2)+' 份':'数据不足'],
        ['官方份额覆盖',(o.coverage??0)+'/'+(o.expected??15)],
      ];
    }
    const position=x.position;
    if(position?.date===x.business_date && (!x.position_version||x.position_version===P.version) && x.pending_review && !x.superseded_by && x.business_date>D.end){
      const ready=tierReady(position)&&o.complete&&primary==='official'&&Number.isFinite(position.neutral_units)&&Number.isFinite(position.pulse_units);
      const trial=ready?posTiers.map(k=>k+' 倍 '+ip(tierData(position,k).retained_units)+' 份').join(' · ')+` · 原中性 ${ip(position.neutral_units)} 份 · 身份未知`:
       (position.hits?`${position.rule?.multiple??''} 倍 ${position.hits.length}/10 只放量 · 份额待齐`:'份额待齐');
      $('pulseLive').hidden=true;
      const banner=$('positionPreview');
      if(banner){banner.hidden=false;banner.textContent=`${x.business_date} 盘后试算　${trial}，待次晨复核。下方沿用正式数据。`;}
      if(ready&&x.response?.complete&&x.response.date===x.business_date&&x.response.version===D.response?.version&&x.response.latest?.date===x.business_date){
        const r=x.response.latest,t=r.tiers['1.8'];
        rows.push(['承接效率 · 盘后试算',(t.bp===null?'放量正流入不足 100 亿':'每百亿 '+num(t.bp/100,2)+'%')+' · '+(r.sustain?'持续接力':t.drain?'短期接力':t.fast?'响应转强':'接力未确认')]);
      }
      const valuation=position.valuation;
      if(ready&&valuation?.date===x.business_date)rows.push(['日线模拟 · 1.8 倍',`剩余成本 ${ip(valuation.daily.cost)} 亿 · 浮盈亏 ${num(valuation.daily.floating,2)} 亿 · 累计盈亏 ${num(valuation.daily.pnl,2)} 亿`]);
      const pulse=position.pulse5;
      if(pulse?.date===x.business_date){
        const note=pulse.hits?pulseNames(pulse.hits)+(ready&&Number.isFinite(position.augmented_units)?' · 含脉冲试算 '+ip(position.augmented_units)+' 份':' · 等待份额复核'):'分时待补';
        if(banner)banner.textContent+=' 5 分钟脉冲 · '+note;
        rows.push(['5 分钟脉冲 · 方向未知',note]);
      }
      rows.push(['盘后试算 · 未定稿',trial]);
      if(ready)for(const k of posTiers)rows.push([k+' 倍试算结构',tierData(position,k).groups.retained.map(r=>r.name+' '+(Number.isFinite(r.ratio)?(r.ratio*100).toFixed(1)+'%':'—')).join(' · ')]);
    }
    const diagnostics=[
      ['口径',primary==='vendor'?'供应商换手率反推':'交易所正式份额差分'],
      ['生成时间',x.generated_at||'—'],
      ['份额比值中位数',Number.isFinite(fl.ratio_median)?fl.ratio_median.toFixed(6):'—'],
      ['份额疑似抹平',Number.isFinite(fl.count)?`严格 ${fl.count} 只；宽口径 ${fl.near_count??'—'} 只`:'—'],
    ];
    const note=x.stage==='postclose_evening'
      ? 'SSE 为交易所T日清算份额；SZSE 为T日晚间初值，次晨可能修订；10份刻度与供应商反推均待正式复核，不在晚间值中混算。'
      : x.stage==='postclose_partial'
      ? 'SSE 10只已披露，SZSE 5只尚未披露；本卡只展示SSE小计，不发布核心15完整合计。'
      : (x.revision_risk||'等待交易所次日复核。');
    $('postcloseBody').innerHTML=table(rows)+`<details><summary>数据核对</summary>${table(diagnostics)}
      <p class="note">${esc(note)}</p>
      ${x.superseded_by?`<p class="note">复核构建 ${esc(x.superseded_by)}</p>`:''}</details>`;
    if(window.StageCards)window.StageCards.set('postclose',x);
  }
  if(typeof fetch!=='function'){legacy();return;}
  f('/tools/national-team-etf/data/postclose/latest.json').then(x=>{
    if(x&&x.business_date){render(x);return;}
    f('/tools/national-team-etf/data/intraday/postclose.json').then(y=>{
      if(y&&y.business_date){
        render({business_date:y.business_date,generated_at:y.generated_at,pending_review:y.pending_review,
          official:{coverage:y.coverage,expected:y.expected},revision_risk:y.note||''});
      }else legacy();
    });
  });
})();
/* 当日盘中观察区：浏览器 JSONP 实时行情 + 低频采集器快照 */
(function(){
  const IDXMAP=__INDEX__,CORE=D.pools.core15.members.slice();
  const IDXSYM=[...new Set(Object.values(IDXMAP))];
  const symOf=c=>(/^[56789]/.test(c)?'sh':'sz')+c;
  const nameOf=c=>(D.instruments[c]&&D.instruments[c].name)||c;
  const famOf=c=>(D.instruments[c]&&D.instruments[c].family)||'行业主题/待核验';
  const $=id=>document.getElementById(id);
  // 精简 DOM / 无网络环境（含独立验收的 Node VM）不启动实时通道，保留静态结果。
  if(typeof fetch!=='function'||typeof setInterval!=='function'||
     typeof document.createElement!=='function'||!document.head){
    $('intradayStage').textContent='实时通道未启用';
    $('intradayRows').innerHTML='<tr><td colspan="7">当前环境无法加载实时行情。</td></tr>';
    $('intradayEvents').textContent='当前环境无法读取云端留档。';
    return;
  }
  function parseVar(sym){
    const v=window['v_'+sym];if(typeof v!=='string')return null;
    const f=v.split('~');if(f.length<40)return null;
    const g=i=>{const x=parseFloat(f[i]);return isFinite(x)?x:null;};
    return {vol:g(6),price:g(3),pct:g(32),premium:f.length>77?g(77):null,qt:f[30]||''};
  }
  function qtDate(s){return s&&s.length>=14?`${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)} ${s.slice(8,10)}:${s.slice(10,12)}:${s.slice(12,14)}`:'—';}
  function fetchLive(){
    return new Promise(resolve=>{
      const all=[...CORE.map(symOf),...IDXSYM];
      const s=document.createElement('script');s.charset='GBK';
      s.src='https://qt.gtimg.cn/q='+all.join(',')+'&r='+Date.now();
      let settled=false;const done=ok=>{if(settled)return;settled=true;s.remove();resolve(ok);};
      s.onload=()=>done(true);s.onerror=()=>done(false);
      document.head.appendChild(s);setTimeout(()=>done(false),9000);
    });
  }
  function render(liveOK){
    const now=new Date();
    const idxPct={};Object.entries(IDXMAP).forEach(([fam,sym])=>{const r=parseVar(sym);if(r)idxPct[fam]=r.pct;});
    const rows=CORE.map(c=>{
      const r=parseVar(symOf(c));if(!r)return null;
      const fam=famOf(c),ip=(idxPct[fam]===undefined?null:idxPct[fam]);
      return {code:c,name:nameOf(c),family:fam,vol:r.vol,price:r.price,pct:r.pct,
        relative:(r.pct!==null&&ip!==null)?r.pct-ip:null,premium:r.premium,qt:r.qt};
    }).filter(Boolean);
    const keyTime=rows.length?rows.map(r=>r.qt).sort().pop():'';
    const q=keyTime.length>=14?new Date(+keyTime.slice(0,4),+keyTime.slice(4,6)-1,+keyTime.slice(6,8),
      +keyTime.slice(8,10),+keyTime.slice(10,12),+keyTime.slice(12,14)):null;
    const lag=q?Math.round((now-q)/1000):null;
    const stale=(!q||lag>180||q.toDateString()!==now.toDateString());
    const support=rows.filter(r=>r.relative!==null&&r.relative>0.15).length;
    const retreat=rows.filter(r=>r.relative!==null&&r.relative<-0.15).length;
    const breadth=rows.length?Math.max(support,retreat)/rows.length:0;
    const leader=support>retreat*2?'承接线索':retreat>support*2?'撤退线索':'方向待确认';
    const status=!liveOK?'行情请求失败':!rows.length?'暂无行情':stale?'行情过期 / 非交易时段':'盘中实时';
    $('intradayStage').textContent=status;
    window.StageCards.set('intraday',{date:q?qtDate(keyTime).slice(0,10):null,status,fresh:liveOK&&!stale});
    $('intradayStatus').innerHTML=
      (q?pill('行情时间 '+qtDate(keyTime))+pill('延迟 '+lag+' 秒',lag>180):'')+
      pill('覆盖 '+rows.length+'/'+CORE.length,rows.length<CORE.length);
    $('intradayKpis').innerHTML=[
      ['观察方向',rows.length?leader:'—'],
      ['同步广度',rows.length?(breadth*100).toFixed(0)+'%':'—'],
    ].map(([a,b])=>`<div class="kpi"><div class="label">${esc(a)}</div><div class="value" style="font-size:20px">${esc(b)}</div></div>`).join('');
    const previous=new Date(now);
    do{previous.setDate(previous.getDate()-1);}while(previous.getDay()===0||previous.getDay()===6);
    const prior=`${previous.getFullYear()}-${String(previous.getMonth()+1).padStart(2,'0')}-${String(previous.getDate()).padStart(2,'0')}`;
    const core=rows.filter(r=>I.members.includes(r.code)&&P?.volume_baseline?.[r.code]>0&&Number.isFinite(r.vol)&&r.vol>0
      &&Math.abs(now-new Date(qtDate(r.qt).replace(' ','T')))<180000);
    const liveHits=k=>core.filter(r=>r.vol>=P.volume_baseline[r.code]*Number(k));
    const hhmm=now.getHours()*100+now.getMinutes();
    const inSession=(hhmm>=930&&hhmm<=1130)||(hhmm>=1300&&hhmm<1500);
    $('positionLive').textContent=liveOK&&!stale&&inSession&&posOK&&prior===D.end&&core.length===15
      ?'盘中达标 · '+posTiers.map(k=>k+' 倍 '+liveHits(k).length+'/15').join(' · ')+'。主参考涉及 '+([...new Set(liveHits('1.8').map(r=>r.family))].join('、')||'暂无')+'。份额待盘后。'
      :'盘中放量仅在交易时段、基准和十五只行情均齐全时显示。';
    $('intradayRows').innerHTML=rows.map(r=>{
      const ch=[];if(r.relative!==null&&Math.abs(r.relative)>=0.15)ch.push(r.relative>0?'相对指数偏强':'相对指数偏弱');
      if(r.premium!==null&&Math.abs(r.premium)>=0.25)ch.push('折溢价偏离');
      const ce=(r.relative!==null&&r.relative>0&&r.premium!==null&&r.premium<0)?'价格偏强但折价':'';
      return `<tr><td class="name"><b>${esc(r.name)}</b><small>${r.code} · ${esc(r.family)}</small></td>`+
        `<td>${r.price===null?'—':r.price.toFixed(3)}</td><td>${num(r.pct,2)}</td>`+
        `<td>${num(r.relative,2)}</td><td>${num(r.premium,2)}</td>`+
        `<td>${esc(ch.join('、')||'无')}</td><td>${esc(ce||'—')}</td></tr>`;
    }).join('')||'<tr><td colspan="7">暂无可用行情。</td></tr>';
  }
  fetch('/tools/national-team-etf/data/intraday/latest.json',{cache:'no-store'})
    .then(r=>r.ok?r.json():null).catch(()=>null).then(snapshot=>{
      $('intradayEvents').textContent=snapshot
        ? `留档 ${snapshot.generated_at||'—'} · 等级 ${snapshot.level||'—'} · 进行中事件 ${snapshot.event_summary?.active??0} 个 · 本次提醒 ${snapshot.alerts?.length??0} 条`
        : '暂无云端留档。';
    });
  async function refreshPulse(){
    const el=$('pulseLive');
    try{
      const resp=await fetch('/tools/national-team-etf/data/intraday/pulse5.json',{cache:'no-store'});
      const signal=resp.ok?await resp.json():null;
      if(!signal||signal.version!==P.version||signal.base_date!==D.end||signal.date<=D.end||!$('positionPreview').hidden){el.hidden=true;return;}
      el.textContent=signal.date+' 截至 '+signal.through+' · 5 分钟脉冲留档 · '+(signal.complete?pulseNames(signal.hits)+'。方向未知，等待盘后份额。':'数据不全，等待补采。');
      el.hidden=false;
    }catch{el.hidden=true;}
  }
  refreshPulse();setInterval(refreshPulse,300000);
  async function loop(){render(await fetchLive());}
  loop();setInterval(loop,60000);
})();
// 总览内还包含贡献榜。按区块的顶部位置选择当前入口，向上滚动也能切回总览。
(function(){
 if(!document.querySelectorAll)return;
 const links=Array.from(document.querySelectorAll('nav a[href^="#"]'));
 const targets=links.map(a=>$(a.hash.slice(1)));
 const back=$('backTop');
 let active=-1;
 function updateNav(){
  const index=targets.findLastIndex(section=>section&&section.getBoundingClientRect().top<=120);
  if(active!==index){
   active=index;
   links.forEach((a,i)=>{
    a.classList.toggle('is-active',i===active);
    if(i===active)a.setAttribute('aria-current','location');
    else a.removeAttribute('aria-current');
   });
  }
  back.classList.toggle('is-visible',window.scrollY>600);
 }
 window.addEventListener('scroll',updateNav,{passive:true});
 window.addEventListener('resize',updateNav);
 back.addEventListener('click',()=>window.scrollTo({top:0,behavior:'smooth'}));
 updateNav();
})();
/* 深链进入折叠区时自动展开对应 details；VM 精简 DOM 无 location，直接跳过。 */
(function(){
  if(typeof document==='undefined'||typeof location==='undefined'||typeof window==='undefined')return;
  function openHash(){
    var h=location.hash.slice(1);if(!h)return;
    var el=document.getElementById(h);if(!el||!el.querySelector)return;
    if(['inventory','focusMovers'].includes(h))return;
    var d=el.querySelector(':scope > details');if(d&&!d.open)d.open=true;
  }
  if(typeof window.addEventListener==='function')window.addEventListener('hashchange',openHash);
  openHash();
})();
</script></body></html>'''

SEGMENTS_CSS=r'''<style>
.seg-legend{display:flex;gap:14px;flex-wrap:wrap;color:var(--muted);font-size:12px;margin:8px 0 0}
.seg-swatch{display:inline-block;width:12px;height:12px;border-radius:3px;background:var(--accent);vertical-align:-1px;margin-right:5px}
.seg-ref{stroke:var(--faint);stroke-dasharray:5 4;stroke-width:1}
.seg-lunch{stroke:var(--line-strong);stroke-dasharray:3 4}
.seg-axis{fill:var(--muted);font-size:11px}
.seg-bar{fill:var(--accent)}
.seg-bar.weak{fill:var(--line-strong)}
</style>'''

SEGMENTS_BODY=r'''<main><div class="eyebrow">盘中线索的补充视角 · 与当日追踪共用构建 __BUILD__</div>
<h1>15 分钟分段活跃度</h1>
<p class="lead">把最近一个交易日的成交额拆成 16 个已收齐的 15 分钟整段，与近 20 个交易日同段中位数对比。它回答「这一段有多活跃」，不回答「谁在买」。</p>
<div class="notice">成交活跃度 ≠ 份额变化 ≠ 国家队买入。二级市场换手可能不改变总份额；买卖身份默认 I0，未确认。分段缺失不补 0。</div>
<div class="statusline" id="segStatus"><span class="pill">加载中</span></div>
<div class="tools"><button id="segRefresh" type="button">重新抓取</button><span class="note" id="segUpdated"></span><a href="/gjd/#intraday">返回当日追踪</a></div>
<div class="kpis" id="segKpis"></div>
<section><h2>分段成交额 · 与同段中位数对比</h2>
<p class="note" id="segScope"></p>
<div id="segChart" aria-live="polite"></div>
<div class="seg-legend"><span><span class="seg-swatch"></span>当日已收整段成交额 ÷ 同段中位</span><span>虚线 = 1.0 倍（与中位持平）</span><span>上午 8 段 · 午后 8 段</span></div>
<p class="lead" id="segTotals"></p>
<p class="note">柱高为倍数，悬浮可看金额；金额均为亿元。缺段、缺基线或当日 5 分钟 K 未取到时留空，不补 0。</p></section>
<section><h2>分 ETF 最新已收段</h2>
<p class="note">只列已收齐的整段；「覆盖段数」是该 ETF 当日可比的整段数。按最新段倍数降序，— 表示缺数据。</p>
<div class="scroll"><table><thead><tr><th>ETF / 家族</th><th>最新已收段</th><th>本段 / 亿元</th><th>同段中位 / 亿元</th><th>倍数</th><th>覆盖段数</th><th>说明</th></tr></thead><tbody id="segRows"><tr><td colspan="7">加载中</td></tr></tbody></table></div></section>
<section><h2>口径与边界</h2>
<p>数据源：新浪 5 分钟 K（单源），与基线同一序列；不与其他供应商或分时快照拼接。基线取近 20 个交易日的完整日、同段中位数；只有 16 段齐全的交易日进入样本，样本不足 5 日视为冷启动，不做升级判断。</p>
<p>15:00 段包含收盘集合竞价（14:57–15:00），大额收盘成交会把该段倍数显著抬高；它不是连续竞价时段的可比活跃度，也不能据此判断买卖主体。</p>
<p>页面在浏览器端额外抓取当日 5 分钟 K。若当日日期未晚于基线日，则退回展示基线样本最后一日，并明确标注「样本内回看」，不用于前视判断。基线由本机盘后任务刷新，随下一次正式发布同步到线上。</p>
<p>本页不输出国家队概率、盘中买入金额或份额结论；份额与净申赎请看 <a href="/gjd/#official">正式份额</a> 与 <a href="/gjd/#postclose">盘后初值</a>。</p>
<p class="note">构建 <span class="mono">__BUILD__</span> · 业务日 __END__ · 页面脚本直接读取供应商 JSONP，不产生 Git 提交</p></section>
<a href="/gjd/">返回当日追踪</a></main>'''

SEGMENTS_JS=r'''(function(){
  const metaEl=document.getElementById('segmeta');
  if(!metaEl)return;
  const META=JSON.parse(metaEl.textContent);
  const $=id=>document.getElementById(id);
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const pill=(text,warn=false)=>`<span class="pill${warn?' risk':''}">${esc(text)}</span>`;
  const fix2=x=>x===null||x===undefined?'—':Number(x).toFixed(2);
  const yi=x=>x===null||x===undefined?'—':Number(x).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const hm=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  const SLOTS=(()=>{const out=[];[[570,690],[780,900]].forEach(([a,b])=>{for(let m=a+15;m<=b;m+=15)out.push({slot:hm(m),morning:m<=690,ends:[m-10,m-5,m].map(hm)});});return out;})();
  const symOf=c=>(/^[56789]/.test(c)?'sh':'sz')+c;
  const bjNow=()=>{const d=new Date();return new Date(d.getTime()+(d.getTimezoneOffset()+480)*60000);};
  const ID='I0 当日买卖主体未确认';
  let B=null;const bars={};const st={mode:'sample',day:'',errors:[],at:null};

  function parseBars(rows){
    const now=bjNow(),out=[];
    (rows||[]).forEach(r=>{
      const m=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec((r&&r.day)||'');
      const a=Number(r&&r.amount);
      if(!m||!isFinite(a)||a<0)return;
      const t=new Date(+m[1],+m[2]-1,+m[3],+m[4],+m[5],0,0);
      if(t>new Date(now.getTime()-20000))return;
      out.push({day:m[1]+'-'+m[2]+'-'+m[3],hm:m[4]+':'+m[5],amount:a/1e8});
    });
    return out;
  }
  function codeSeg(c){
    const rows=bars[c];if(!rows||!rows.length)return null;
    let day='';rows.forEach(r=>{if(r.day>day)day=r.day;});
    const map={};rows.forEach(r=>{if(r.day===day)map[r.hm]=r.amount;});
    const seg={};
    SLOTS.forEach(s=>{let ok=true,sum=0;s.ends.forEach(h=>{const v=map[h];if(typeof v!=='number')ok=false;else sum+=v;});if(ok)seg[s.slot]=sum;});
    return {day,seg};
  }
  function jsonpOne(code){
    return new Promise(resolve=>{
      const name='gjdseg_'+code+'_'+Date.now()+'_'+Math.random().toString(36).slice(2,6);
      const s=document.createElement('script');
      s.charset='utf-8';
      s.src='https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20'+name+'=/CN_MarketDataService.getKLineData?symbol='+symOf(code)+'&scale=5&ma=no&datalen=48&_='+Date.now();
      let done=false;
      const finish=ok=>{
        if(done)return;done=true;
        try{s.remove();}catch(e){}
        const v=window[name];
        try{delete window[name];}catch(e){}
        resolve(ok&&Array.isArray(v)?v:null);
      };
      s.onload=()=>finish(true);s.onerror=()=>finish(false);
      if(!document.head||typeof document.head.appendChild!=='function'){finish(false);return;}
      document.head.appendChild(s);
      setTimeout(()=>finish(false),9000);
    });
  }
  function sumOf(list){
    const v=list.reduce((o,r)=>{if(r.ratio===null||r.ratio===undefined)return o;o.a+=r.amount;o.m+=r.median;o.n++;return o;},{a:0,m:0,n:0});
    return {amount:v.n?v.a:null,median:v.n?v.m:null,n:v.n,ratio:(v.n&&v.m>0)?v.a/v.m:null};
  }
  function computeMode(){
    let latest='';
    META.members.forEach(m=>{const x=codeSeg(m.code);if(x&&x.day>latest)latest=x.day;});
    const asOf=(B&&B.as_of_date)||'';
    st.mode=(latest&&asOf&&latest>asOf)?'live':'sample';
    st.day=st.mode==='live'?latest:(asOf||latest||'');
  }
  function summarize(){
    const rows=SLOTS.map(s=>({slot:s.slot,morning:s.morning,amount:null,median:null,n:0,ratio:null}));
    let used=0;
    META.members.forEach(m=>{
      const b=((B&&B.per_code)||{})[m.code];if(!b)return;
      const live=st.mode==='live'?codeSeg(m.code):null;
      let any=false;
      SLOTS.forEach((s,i)=>{
        const slotStats=(b.slots||{})[s.slot];
        if(!slotStats||slotStats.median===null||slotStats.median===undefined||!(slotStats.median>0))return;
        let a=null;
        if(st.mode==='live')a=(live&&live.day===st.day&&live.seg[s.slot]!==undefined)?live.seg[s.slot]:null;
        else a=(slotStats.prev===null||slotStats.prev===undefined)?null:slotStats.prev;
        if(a===null)return;
        rows[i].amount=(rows[i].amount??0)+a;
        rows[i].median=(rows[i].median??0)+slotStats.median;
        rows[i].n++;any=true;
      });
      if(any)used++;
    });
    rows.forEach(r=>{if(r.n&&r.median>0)r.ratio=r.amount/r.median;});
    return {rows,used};
  }
  function drawChart(rows){
    const el=$('segChart');if(!el)return;
    const W=Math.max(320,el.clientWidth||760),H=250,padL=46,padR=12,padT=20,padB=34;
    const plotW=W-padL-padR,plotH=H-padT-padB,base=padT+plotH;
    const values=rows.map(r=>r.ratio).filter(v=>v!==null&&v!==undefined);
    const max=Math.max(1.2,...values)*1.08;
    const bw=plotW/SLOTS.length;
    let svg=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="16个15分钟整段的成交额相对同段中位倍数">`;
    svg+=`<line x1="${padL}" x2="${W-padR}" y1="${base}" y2="${base}" stroke="var(--line)"/>`;
    const ref=base-plotH/max;
    svg+=`<line class="seg-ref" x1="${padL}" x2="${W-padR}" y1="${ref}" y2="${ref}"/>`;
    svg+=`<text class="seg-axis" x="${padL-6}" y="${ref+4}" text-anchor="end">1.0×</text>`;
    svg+=`<text class="seg-axis" x="${padL-6}" y="${padT+10}" text-anchor="end">${max.toFixed(1)}×</text>`;
    rows.forEach((r,i)=>{
      const x=padL+i*bw+bw*0.16;
      if(r.ratio===null||r.ratio===undefined){svg+=`<text class="seg-axis" x="${x+bw*0.34}" y="${base-6}" text-anchor="middle">—</text>`;return;}
      const h=Math.min(plotH,r.ratio/max*plotH);
      svg+=`<rect class="${r.ratio<1?'seg-bar weak':'seg-bar'}" x="${x}" y="${base-h}" width="${bw*0.68}" height="${Math.max(1,h)}" rx="2"><title>${r.slot} 合计 ${yi(r.amount)} 亿 / 同段中位 ${yi(r.median)} 亿 = ${fix2(r.ratio)}× · 覆盖 ${r.n} 只</title></rect>`;
      if(W>=680)svg+=`<text class="seg-axis" x="${x+bw*0.34}" y="${base+12}" text-anchor="middle">${fix2(r.ratio)}</text>`;
    });
    ['09:45','10:30','11:30','13:45','14:30','15:00'].forEach(lbl=>{
      const idx=SLOTS.findIndex(s=>s.slot===lbl);if(idx<0)return;
      svg+=`<text class="seg-axis" x="${padL+idx*bw+bw*0.34}" y="${H-4}" text-anchor="middle">${lbl}</text>`;
    });
    const mid=SLOTS.length/2;
    svg+=`<line class="seg-lunch" x1="${padL+mid*bw}" x2="${padL+mid*bw}" y1="${padT}" y2="${base}"/>`;
    svg+='</svg>';
    el.innerHTML=svg;
  }
  function chrome(summary){
    const b=B||{},live=st.mode==='live';
    const covered=summary.rows.filter(r=>r.ratio!==null).length;
    const am=sumOf(summary.rows.filter(r=>r.morning)),pm=sumOf(summary.rows.filter(r=>!r.morning)),day=sumOf(summary.rows);
    const latest=[...summary.rows].reverse().find(r=>r.ratio!==null&&r.ratio!==undefined);
    $('segStatus').innerHTML=[
      pill('业务日 '+(st.day||b.as_of_date||'—')),
      pill('基线 '+(b.as_of_date||'缺失')+' · 完整日 '+((b.complete_days||[]).length),!b.complete),
      pill(live?'模式：最近交易日':'模式：样本内回看',!live),
      pill('刷新 '+(st.at?st.at.toLocaleTimeString('zh-CN',{hour12:false}):'—')),
      pill('未取到 '+(st.errors.length||0)+' 只',st.errors.length>0),
      pill('身份：'+ID),
      pill('来源：新浪5分钟K')
    ].join('');
    $('segKpis').innerHTML=[
      ['最新已收段',latest?fix2(latest.ratio)+'×':'—',latest?latest.slot+' · 覆盖 '+latest.n+' 只':'尚无收齐的整段'],
      ['上午累计',am.ratio===null?'—':fix2(am.ratio)+'×',am.ratio===null?'缺段留空':yi(am.amount)+' / 中位 '+yi(am.median)+' 亿'],
      ['午后累计',pm.ratio===null?'—':fix2(pm.ratio)+'×',pm.ratio===null?'缺段留空':yi(pm.amount)+' / 中位 '+yi(pm.median)+' 亿'],
      ['已收整段',covered+'/16','覆盖 ETF '+summary.used+' 只；缺段不补0']
    ].map(([a,b,c])=>`<div class="kpi"><div class="label">${esc(a)}</div><div class="value" style="font-size:24px">${esc(b)}</div><div class="label">${esc(c)}</div></div>`).join('');
    $('segScope').textContent=live
      ? `最近交易日（${st.day}）为浏览器端抓取的新浪 5 分钟 K；基线截至 ${b.as_of_date}，早于该日，不构成前视比较。`
      : `没有晚于基线日（${b.as_of_date||'—'}）的完整分段，改为展示基线样本最后一日 ${st.day||'—'} 的分段；该日包含在中位数样本内，只作回看，不用于前视判断。`;
    if(!b.complete)$('segScope').textContent+=' 基线当前未通过完整性检查（勾稽或样本不足），以下倍数只作观察，不用于升级判断。';
    if(st.errors.length)$('segScope').textContent+=' 未取到当日 5 分钟 K 的代码已从合计中剔除，不补 0：'+st.errors.join('、')+'。';
    $('segTotals').textContent=day.ratio===null
      ? '当前没有可比的完整段：基线或当日 5 分钟 K 不足，缺口不补 0。'
      : `已收 ${day.n} 个整段合计 ${yi(day.amount)} 亿，同段中位合计 ${yi(day.median)} 亿，整体 ${fix2(day.ratio)}×；上午 ${am.ratio===null?'—':fix2(am.ratio)+'×'}，午后 ${pm.ratio===null?'—':fix2(pm.ratio)+'×'}。倍数只表示成交活跃度，不是净申购，也不是国家队买入金额。`;
    $('segUpdated').textContent=st.at?('本次抓取 '+st.at.toLocaleTimeString('zh-CN',{hour12:false})+' · 盘中每 5 分钟自动刷新'):'';
    const list=META.members.map(m=>{
      const b2=((B&&B.per_code)||{})[m.code];
      const liveSeg=st.mode==='live'?codeSeg(m.code):null;
      let last=null,count=0;
      SLOTS.forEach(s=>{
        const slotStats=b2&&b2.slots?b2.slots[s.slot]:null;
        if(!slotStats||!(slotStats.median>0))return;
        let a=null;
        if(st.mode==='live')a=(liveSeg&&liveSeg.day===st.day&&liveSeg.seg[s.slot]!==undefined)?liveSeg.seg[s.slot]:null;
        else a=(slotStats.prev===null||slotStats.prev===undefined)?null:slotStats.prev;
        if(a===null)return;
        count++;last={slot:s.slot,amount:a,median:slotStats.median,ratio:a/slotStats.median};
      });
      const notes=[];
      if(!b2)notes.push('无基线');
      if(st.mode==='live'&&(!liveSeg||liveSeg.day!==st.day))notes.push('当日5分钟K缺失');
      else if(st.mode==='live'&&Object.keys(liveSeg.seg).length<SLOTS.length)notes.push('部分整段未收齐，不补0');
      return {m,last,count,notes};
    });
    list.sort((x,y)=>(y.last?y.last.ratio:-1)-(x.last?x.last.ratio:-1));
    $('segRows').innerHTML=list.map(x=>`<tr><td class="name"><b>${esc(x.m.name)}</b><small>${esc(x.m.code)} · ${esc(x.m.family)}</small></td>`+
      `<td>${x.last?x.last.slot:'—'}</td><td>${x.last?yi(x.last.amount):'—'}</td><td>${x.last?yi(x.last.median):'—'}</td>`+
      `<td>${x.last?fix2(x.last.ratio)+'×':'—'}</td><td>${x.count}/16</td><td>${esc(x.notes.join('；')||'—')}</td></tr>`).join('')
      ||'<tr><td colspan="7">暂无可用分段</td></tr>';
    drawChart(summary.rows);
  }
  function renderMissing(){
    $('segStatus').innerHTML=[pill('基线缺失',true),pill('身份：'+ID),pill('来源：新浪5分钟K')].join('');
    $('segKpis').innerHTML='';
    $('segScope').textContent='尚未同步 15 分钟基线（data/intraday/baseline15.json）。基线由本机盘后任务生成，随下一次正式发布同步；缺口不补 0，也不代表没有交易。';
    $('segTotals').textContent='';
    $('segRows').innerHTML='<tr><td colspan="7">暂无可用基线，无法计算同段倍数</td></tr>';
    $('segChart').innerHTML='';
    $('segUpdated').textContent='';
  }
  function render(){computeMode();chrome(summarize());}
  function load(){
    st.at=new Date();st.errors=[];
    const p=(typeof fetch==='function')
      ?fetch('/tools/national-team-etf/data/intraday/baseline15.json',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null)
      :Promise.resolve(null);
    p.then(b=>{
      B=(b&&b.per_code&&Object.keys(b.per_code).length)?b:null;
      if(!B){renderMissing();return;}
      if(typeof document.createElement!=='function'||!document.head){chrome(summarize());return;}
      st.at=new Date();
      const codes=META.members.map(m=>m.code);
      Promise.all(codes.map(jsonpOne)).then(list=>{
        codes.forEach((c,i)=>{if(list[i])bars[c]=parseBars(list[i]);else st.errors.push(c);});
        render();
      });
    });
  }
  if(typeof window.addEventListener==='function')window.addEventListener('resize',()=>{if(B)drawChart(summarize().rows);});
  const btn=$('segRefresh');if(btn&&btn.addEventListener)btn.addEventListener('click',load);
  const t=bjNow(),mins=t.getHours()*60+t.getMinutes(),wd=t.getDay();
  if(typeof setInterval==='function'&&wd>=1&&wd<=5&&mins>=565&&mins<=910)setInterval(load,300000);
  load();
})();'''

