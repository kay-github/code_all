"""Price response to ETF subscriptions. Shares represent channels, never buyer identity."""
import math

VERSION = '1.0'
TIERS = ('1.8', '1.5', '2.0')
INDICES = ('沪深300','科创50','创业板','中证500','中证1000')
FIRST = '2023-07-03'
CURRENT = '2026-07-16'


def response(gain, amount):
    # gain in percentage points, amount in 100 million yuan. Return basis points.
    return round(10000 * gain / amount, 4) if amount >= 100 else None


def calculate(rows):
    # date, five index closes, net flow and three volume-window net flows
    result = []
    stressed = {k: [] for k in TIERS}
    streak = 0
    for i, r in enumerate(rows):
        if i < 5:
            continue
        def change(n):
            return [(r[j]/rows[i-n][j]-1)*100 for j in range(1,6)]
        five = change(5)
        breadth = sum(x > 0 for x in five)
        recent = rows[i-4:i+1]
        net = sum(t[6] for t in recent)
        gross = sum(max(0,t[6]) for t in recent)
        best = max(rows[j][1]/rows[j-1][1] for j in range(i-4,i+1))
        residual = (r[1]/rows[i-5][1]/best-1)*100
        if i>=20:
            twenty = change(20)
            net20 = sum(t[6] for t in rows[i-19:i+1])
            b20 = sum(x>0 for x in twenty)
            streak = streak+1 if net20<=0 and twenty[0]>=3 and b20>=4 else 0
        tiers = {}
        for j,key in enumerate(TIERS,7):
            positive = sum(max(0,t[j]) for t in recent)
            bp = response(five[0],positive)
            stress = positive>=100 and five[0]<=0
            prior = any(stressed[key][-20:])
            stressed[key].append(stress)
            broad = prior and five[0]>=2 and breadth>=4
            tiers[key] = dict(positive=round(positive,4),bp=bp,stress=stress,prior=prior,
                              fast=broad and positive>=100 and five[0]*100>=positive,
                              drain=broad and net<=0)
        if r[0] >= FIRST:
            result.append(dict(date=r[0],ret5=round(five[0],5),net5=round(net,4),breadth=breadth,
                exbest=round(residual,5),all_bp=response(five[0],gross),tiers=tiers,
                net20=round(net20,4),ret20=round(twenty[0],5),breadth20=b20,streak=streak,sustain=streak>=3))
    return result


def build(seed, position, exchange, indices, calendar, end):
    state = dict(version=VERSION,date=end,complete=False)
    if not position.get('complete') or position['date']!=end:
        return dict(state,reason='等待同日持仓与交易所份额')
    if seed['version']!=VERSION or seed['columns']!=['date',*INDICES,'net',*TIERS]:
        raise ValueError('承接效率历史口径与模型不一致')
    rows = list(seed['rows'])
    cutoff = rows[-1][0]
    if cutoff!='2026-11-02' or end<cutoff or cutoff not in calendar:
        return dict(state,reason='历史与当前行情无法衔接')
    positions = {p['date']:p for p in position['series']}
    by_code = {c:{x['date']:x for x in item['series']} for c,item in exchange['instruments'].items()}
    for day in calendar[calendar.index(cutoff)+1:calendar.index(end)+1]:
        prices = [indices.get(name,{}).get(day) for name in INDICES]
        flows = {c:obs.get(day,{}).get('net_estimate') for c,obs in by_code.items()}
        if (len(flows)!=15 or day not in positions or any(not v or v<=0 or not math.isfinite(v) for v in prices)
                or any(v is None or not math.isfinite(v) for v in flows.values())):
            return dict(state,reason=day+' 五指数或十五只 ETF 数据缺失')
        p = positions[day]
        selected = [p['window_codes'+suffix].split('|') for suffix in ('','_15','_20')]
        rows.append([day,*prices,sum(flows.values()),*[sum(flows[c] for c in codes if c) for codes in selected]])
    if any(b[0]<=a[0] for a,b in zip(rows,rows[1:])):
        raise ValueError('承接效率交易日重复或乱序')
    series = calculate(rows)
    now = [r for r in series if r['date']>=CURRENT]
    prior = [r for r in series if r['date']<CURRENT]
    if (len(prior)!=736 or prior[-1]['date']!='2026-07-15' or [r['date'] for r in now]!=list(positions)
            or not now or now[-1]['date']!=end or not exchange.get('w5',{}).get('complete')
            or abs(now[-1]['net5']-exchange['w5']['net_estimate'])>.001):
        raise ValueError('承接效率与持仓日期或五日正式申赎不符')
    return dict(state,complete=True,latest=now[-1],current=now,prior=prior)
