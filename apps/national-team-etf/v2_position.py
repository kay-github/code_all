"""Anonymous ETF scenarios. The historical sample and reference are frozen together."""
from __future__ import annotations

import math
from collections import defaultdict
from statistics import median

from v2_inventory import convert_units


class CostBook:
    """Model the nonnegative retained balance by group. Amounts are in 亿元."""
    def __init__(self, names, prices):
        self.baskets=defaultdict(list)
        for c in sorted(prices):
            self.baskets[names[c]].append(c)
        self.prices=prices
        self.qty=dict.fromkeys(prices,0.)  # Fixed-price exposure, not cash.
        self.cost=dict.fromkeys(prices,0.)
        self.realized=self.cash=0.

    def mark(self, balances, changes, quotes):
        value=0.
        for group,codes in self.baskets.items():
            old=sum(self.qty[c] for c in codes)
            delta=max(0.,balances[group])-old
            weight=sum(max(0.,changes[c]) for c in codes)
            if delta>weight+1e-6:
                raise ValueError('留存增长超过当日可归入增量')
            for c in codes:
                vwap,close=quotes[c]
                if delta>0 and weight>0:
                    change=delta*max(0.,changes[c])/weight
                elif delta<0:
                    change=self.qty[c]*(delta/old)
                else:
                    change=0.
                cash=change*vwap/self.prices[c]
                self.cash+=cash
                if change<0:
                    removed=self.cost[c]*(-change/self.qty[c])
                    self.realized+=-cash-removed
                    self.cost[c]-=removed
                else:
                    self.cost[c]+=cash
                self.qty[c]=max(0.,self.qty[c]+change)
                value+=self.qty[c]*close/self.prices[c]
        cost=sum(self.cost.values())
        if abs((value-self.cash)-(self.realized+value-cost))>1e-6:
            raise ValueError('模拟账本现金流与损益不平')
        return dict(cost=cost,value=value,floating=value-cost,realized=self.realized,
                    net_cash=self.cash,pnl=value-self.cash,rate=(value/cost-1)*100 if cost>1e-8 else None)


def summarize(series, calendar, end, actions, inventory, exchange, config, pulses=None):
    """Run the same ledger under each threshold. Legacy fields are always primary."""
    if config['multiple']!=1.8 or config.get('comparisons')!=[1.5,2.0]:
        raise ValueError('放量门槛与回测版本不一致')
    main = _one(series,calendar,end,actions,inventory,exchange,config,pulses)
    if pulses is not None:
        main['pulse5']=pulses
    main['rule']['comparisons'] = config['comparisons']
    if not main['complete']:
        return main
    main['comparisons'] = {}
    for k in config['comparisons']:
        other = _one(series,calendar,end,actions,inventory,exchange,dict(config,multiple=k),pulses)
        if not other['complete'] or [r['date'] for r in other['series']] != [r['date'] for r in main['series']]:
            raise ValueError(f'{k} 倍放量序列缺失或交易日不一致')
        # Store comparison histories once, aligned with the primary CSV ledger.
        for row, alt in zip(main['series'],other.pop('series')):
            for col in ('retained_units','window_units','hit_codes','window_codes'):
                row[f'{col}_{int(k*10)}'] = alt[col]
            for col in ('extra_codes','extra_yi','augmented_units'):
                if col in alt:
                    row[f'{col}_{int(k*10)}'] = alt[col]
        main['comparisons'][str(k)] = other
    return main


def _one(series, calendar, end, actions, inventory, exchange, config, pulses=None):
    """No cross-source differences, no forward fill, never use tomorrow's observations."""
    sample = config['sample']
    members = sorted(inventory['items'])
    dates = config['dates']
    ref = config['reference_date']
    anchor = config['cycle_anchor_date']
    price_day = config['price_date']
    if (len(sample) != len(set(sample)) or len(sample) != 10 or len(members) != 15
            or set(sample) != set(config['reports']) or set(config['groups']) != set(members)
            or set(config['extended_total']) != set(members) - set(sample)
            or config['inventory_version'] != inventory['version']
            or any(inventory[k] != config[k] for k in ('reference_date','cycle_anchor_date','price_date'))
            or len(dates) != 4 or dates != sorted(set(dates)) or dates[-1] != ref):
        raise ValueError('持仓情景与固定样本、基准或版本不一致')
    prices = {c: float(inventory['items'][c]['fixed_price']) for c in members}
    names = config['groups']
    def amount(c, shares, d):
        q = float(shares)
        if not math.isfinite(q) or q <= 0:
            raise ValueError('无效份额 '+c+' '+d)
        return convert_units(c,q,d,price_day,actions)*prices[c]/1e8

    def grouped(mapping):
        result = defaultdict(float)
        for c,v in mapping.items():
            result[names[c]] += v
        return dict(result)

    def composition(values):
        total = sum(values.values())
        return [dict(name=k, value_yi=v, ratio=v/total if total>0 else None)
                for k,v in sorted(values.items(),key=lambda item:-item[1])]

    other = {}
    history = []
    for date in dates:
        reports = {c:config['reports'][c][date] for c in sample}
        if any(not 0 < r['visible'] <= r['total'] or not r['source'] for r in reports.values()):
            raise ValueError('持有人披露记录不完整 '+date)
        visible = {c:amount(c,r['visible'],date) for c,r in reports.items()}
        other[date] = grouped({c:amount(c,r['total'],date)-visible[c] for c,r in reports.items()})
        history.append(dict(date=date,other_yi=sum(other[date].values()),visible_yi=sum(visible.values())))
    base = history[-1]['visible_yi']
    # Use the same two middle portfolio dates across all groups so the rows add up.
    order = sorted(dates,key=lambda d:sum(other[d].values()))
    middle = order[1:3]
    background = {g:sum(other[d][g] for d in middle)/2 for g in other[ref]}
    n = config['volume_days']
    multiple = config['multiple']
    minimum = config['minimum']
    info = dict(version=config['version'],date=end,identity=config['identity'],members=sample,
                reference_date=ref,reference_yi=base,price_date=price_day,anchor_date=anchor,
                history=history,background_dates=middle,background_yi=sum(background.values()),
                rule=dict(volume_days=n,multiple=multiple,minimum=minimum,following_days=1),
                source_start=config['source_start'])
    pending = dict(info,complete=False,reason='缺少完整数据',series=[])
    if end < price_day or anchor not in calendar or end not in calendar or calendar.index(anchor)<n-1:
        return dict(pending,reason='缺少本轮锚点或成交量历史')
    days = calendar[:calendar.index(end)+1]
    raw = {c:{r['date']:r for r in series.get(c,[])} for c in members}
    official = {c:{r['date']:r for r in exchange['instruments'].get(c,{}).get('series',[])}
                for c in members}
    start = {c:config['source_start']['szse' if c.startswith('1') else 'sse'] for c in members}

    def stock(day, codes):
        if any(day not in official[c] or official[c][day].get('share_action_quarantined')
               or not official[c][day].get('shares') for c in codes):
            return None
        return {c:amount(c,official[c][day]['shares'],day) for c in codes}

    def scenario(funds):
        gross = grouped({c:funds[c] for c in sample})
        # Censor negative group estimates, record censored groups separately.
        return {k:max(v-background[k],0.) for k,v in gross.items()}

    def volume(c,d):
        row = raw[c].get(d,{})
        v = row.get('vol_hand')
        if (not v or v<=0 or not math.isfinite(v)
                or 'unregistered_share_action_quarantined' in row.get('flags',[])):
            raise ValueError('成交量缺失或份额行动未核验 '+c+' '+d)
        return convert_units(c,v,d,price_day,actions)

    def pair(c,previous,d):
        # Freeze the first usable official pair. A subsequent archive hole is a failure.
        if previous >= start[c]:
            a,b = official[c].get(previous),official[c].get(d)
            if (not a or not b or a.get('share_action_quarantined') or b.get('share_action_quarantined')
                    or b.get('previous_date') != previous or b.get('share_change') is None):
                raise ValueError('缺少相邻交易所份额 '+c+' '+d)
        else:
            a,b = raw[c].get(previous),raw[c].get(d)
            if not a or not b or any('unregistered_share_action_quarantined' in r.get('flags',[]) for r in (a,b)):
                raise ValueError('历史份额缺失或份额行动未核验 '+c+' '+d)
            if any(r.get('share_source')!='vendor_turnover_estimate' for r in (a,b)):
                raise ValueError('历史份额来源不匹配 '+c+' '+d)
        return amount(c,b['shares'],d)-amount(c,a['shares'],previous)

    scale = 10/base
    # Same rules for all 15 funds. A fund/day belongs to at most one window.
    initial = grouped({c:amount(c,inventory['items'][c]['cycle_start_shares'],anchor) for c in members})
    flows = dict.fromkeys(members,0.)
    sync = dict.fromkeys(members,0.)
    growth = dict.fromkeys(initial,0.)
    retained = dict.fromkeys(initial,0.)
    sync_retained = dict.fromkeys(initial,0.)
    augmented = dict.fromkeys(initial,0.)
    observed = pulses['days'] if pulses else {}
    first_gap = min(pulses['gaps'],default='9999') if pulses else '9999'
    books=[CostBook(names,prices),CostBook(names,prices)]
    ledger=[]
    priced=all('vwap' in raw[c].get(end,{}) for c in members)
    previous_hits = set()
    direct = 0.
    triggers = covered = mixed = 0
    last_trigger = None
    points = []
    try:
        for j in range(days.index(anchor)+1,len(days)):
            d = days[j]
            previous = days[j-1]
            all_hits = {c for c in members if volume(c,d) >= multiple*median(
                volume(c,t) for t in days[j-n:j])}
            hits = [c for c in sample if c in all_hits]
            fired = len(hits)>=minimum
            event = fired or last_trigger == previous
            if fired:
                triggers += 1
                last_trigger = d
            if d == end:
                pending.update(hits=hits,triggered=fired,in_window=event,last_trigger=last_trigger)
            selected = set(members) if event else all_hits | previous_hits
            previous_hits = all_hits
            daily = {c:pair(c,previous,d) for c in members}
            window = {c:v if c in selected else 0. for c,v in daily.items()}
            for c,v in window.items():
                flows[c] += v
                if event:
                    sync[c] += v
            delta = sum(window[c] for c in sample) if event else 0.
            if fired:
                direct += delta
            covered += int(event)
            mixed += int(event and any(previous<start[c] for c in sample))
            values = stock(d,members)
            neutral = sum(scenario(values).values())*scale if values else None
            # Keep signed balances, including negative carry. Lost headroom cannot
            # reappear on a quiet rebound. Never add a stock to a flow.
            stock_by_group = grouped(values) if values else {}
            increments = grouped(window)
            # A five-minute pulse opens ONLY its own code/day. Signed exchange
            # changes are shared with the daily ledger; turnover is never added.
            extra = set(observed.get(d,{})) - selected
            added = grouped({c:daily[c] for c in sorted(extra)})
            for g,v in grouped(daily).items():
                growth[g] += v
                ceiling = growth[g]
                if values:
                    ceiling = min(ceiling,stock_by_group[g]-initial[g])
                augmented[g] = min(augmented[g]+increments[g]+added.get(g,0.),max(0.,ceiling))
                retained[g] = min(retained[g]+increments[g],max(0.,ceiling))
                sync_retained[g] = min(sync_retained[g]+(increments[g] if event else 0.),max(0.,ceiling))
            remaining = {g:max(0.,v) for g,v in retained.items()}
            points.append(dict(date=d,hits=len(hits),triggered=fired,in_window=event,change_yi=delta if event else None,
                               pulse_units=sum(sync[c] for c in sample)*scale,neutral_units=neutral,
                               broad_change_yi=sum(window.values()) if event else None,
                               hit_codes='|'.join(sorted(all_hits)),window_codes='|'.join(sorted(selected)),
                               single_change_yi=sum(window.values()) if selected and not event else None,
                               window_units=sum(flows.values())*scale,
                               retained_units=sum(remaining.values())*scale if values else None))
            if priced:
                quotes={}
                for c in members:
                    row=raw[c].get(d,{})
                    factor=convert_units(c,1.,price_day,d,actions)
                    if not all(math.isfinite(row.get(k) or 0.) and (row.get(k) or 0.)>0 for k in ('vwap','close')):
                        raise ValueError('缺少模拟估值价格 '+c+' '+d)
                    quotes[c]=(row['vwap']*factor,row['close']*factor)
                point=dict(date=d,daily=books[0].mark(retained,window,quotes))
                if d<first_gap:
                    alt=books[1].mark(augmented,{c:daily[c] if c in extra else window[c] for c in members},quotes)
                    if d in observed:
                        point['augmented']=alt
                ledger.append(point)
            if d in observed:
                points[-1].update(extra_codes='|'.join(sorted(extra)),extra_yi=sum(added.values()),
                    augmented_units=sum(max(0.,x) for x in augmented.values())*scale if d<first_gap and values else None)
        if not points or not values or not exchange['latest'].get('complete') or exchange['latest'].get('date')!=end:
            return dict(pending,reason='当日 15 只交易所份额未齐，仅观察放量信号')
        if any(t['neutral_units'] is None and t['date']>=max(start.values()) for t in points):
            return dict(pending,reason='交易所存量历史有缺口')
    except ValueError as exc:
        return dict(pending,reason=str(exc))
    components = scenario(values)
    gross = grouped({c:values[c] for c in sample})
    total = sum(gross.values())
    neutral = sum(components.values())
    for row in history:
        row['scenario_units'] = max(0.,total-row['other_yi'])*scale
    extra = sum(amount(c,v,ref) for c,v in config['extended_total'].items())
    broad = max(0.,sum(values.values())-history[-1]['other_yi']-extra)*scale
    original_flows = {c:sync[c] for c in sample}
    pulse = sum(original_flows.values())
    expanded_delta = sum(sync.values())
    retained_total = sum(remaining.values())
    warnings = []
    if any(gross[g]<background[g] for g in gross):
        warnings.append('部分指数的历史其他持有人规模高于当前总量，已按零估算并标记')
    if abs(neutral-pulse)*scale>=1:
        warnings.append('放量净增与中性存量相差至少 1 份，请复核底仓与窗口外变化')
    if points[-1]['triggered']:
        warnings.append('今日触发放量，下一交易日的份额尚未计入')
    # Today's final close becomes tomorrow's full-day benchmark. Only compare
    # unadjusted quantities after converting all 20 bars to the end day's unit.
    baseline = {c:median(convert_units(c,volume(c,d),price_day,end,actions) for d in days[-n:])
                for c in members}
    result = dict(info,complete=True,volume_baseline=baseline,neutral_units=neutral*scale,neutral_yi=neutral,
                pulse_units=pulse*scale,pulse_yi=pulse,direct_units=direct*scale,
                relaxed_units=history[-1]['scenario_units'],expanded_units=broad,
                low_units=min(r['scenario_units'] for r in history),
                high_units=max(r['scenario_units'] for r in history),
                channel_yi=sum(values.values()),trigger_days=triggers,window_days=covered,
                estimated_days=mixed,last_trigger=last_trigger,triggered=fired,in_window=event,
                hits=hits,warnings=warnings,series=points,
                expanded_pulse_yi=expanded_delta,expanded_pulse_units=expanded_delta*scale,
                retained_yi=retained_total,retained_units=retained_total*scale,
                sync_retained_units=sum(max(0.,v) for v in sync_retained.values())*scale,
                window_yi=sum(flows.values()),window_units=sum(flows.values())*scale,
                all_hits=sorted(all_hits),single_days=sum(r['single_change_yi'] is not None for r in points),
                groups=dict(neutral=composition(components),pulse=composition(grouped(original_flows)),
                            expanded_pulse=composition(grouped(sync)),window=composition(grouped(flows)),
                            retained=composition(remaining),
                            reference=composition(grouped(visible)),channel=composition(grouped(values))))
    if ledger:
        result['ledger']=ledger
    if pulses and pulses['complete']:
        rest={g:max(0.,v) for g,v in augmented.items()}
        result.update(augmented_yi=sum(rest.values()),augmented_units=sum(rest.values())*scale)
        result['groups']['augmented']=composition(rest)
    return result


def intraday_signal(position, record):
    """Only a full-session volume threshold. A single frame cannot certify flows."""
    from datetime import date, timedelta
    day = record['business_date']
    previous = date.fromisoformat(day)-timedelta(days=1)
    while previous.weekday() >= 5:
        previous -= timedelta(days=1)
    pending = dict(complete=False,date=day,note='基线、交易日或行情不完整，不作放量判断')
    if (record.get('freshness')!='fresh' or record.get('out_of_session') or
            not position.get('complete') or position.get('date')!=previous.isoformat()):
        return pending
    members = position['members']
    basis = position.get('volume_baseline',{})
    quotes = {r['code']:r for r in record['rows'] if r.get('data_status')=='ok'}
    if len(members)!=10 or any(not basis.get(c) or not (quotes.get(c) or {}).get('vol_hand')
                               or quotes[c]['vol_hand'] <= 0 for c in members):
        return pending
    rule = position['rule']
    complete = len(basis)==15 and all((quotes.get(c,{}).get('vol_hand') or 0)>0 and basis[c]>0 for c in basis)
    def measure(k):
        hits = [c for c in members if quotes[c]['vol_hand']>=basis[c]*k]
        all_hits = sorted(c for c,v in basis.items() if quotes[c]['vol_hand']>=v*k) if complete else None
        return dict(multiple=k,hits=hits,all_hits=all_hits,triggered=len(hits)>=rule['minimum'],
                    groups=sorted({quotes[c]['family'] for c in hits}))
    main = measure(rule['multiple'])
    comparisons = {str(k):measure(k) for k in rule.get('comparisons',[])}
    def label(x):
        count = str(len(x['all_hits']))+'/15' if complete else '15 只未齐'
        return f"{x['multiple']:.1f} 倍 {count}（核心 {len(x['hits'])}/10）"
    note = '主参考 '+' · '.join(label(x) for x in [main,*comparisons.values()])+'，份额待盘后'
    return dict(main,complete=True,date=day,base_date=previous.isoformat(),comparisons=comparisons,note=note)
