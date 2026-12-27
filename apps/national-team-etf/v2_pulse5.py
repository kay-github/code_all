"""Completed five-minute turnover windows. A hit is never a signed flow."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from statistics import median
import math
from v2_common import CORE, DATA, digest, read_json, write_json
from v2_intraday_baseline import fetch_sina, SESSIONS, TZ

SLOTS = [f'{m//60:02}:{m%60:02}' for start, end in SESSIONS for m in range(start+5,end+1,5)]
ARCHIVE = DATA.parent/'intraday'/'pulse5'
HISTORY = ARCHIVE/'history.json'


def fetch(day, through='15:00', live=False):
    """Keep incomplete days identifiable. Duplicate endpoints invalidate that code/day."""
    def one(c):
        try:
            meta, bars = fetch_sina(c, datalen=48 if live else 1023)
        except Exception as exc:
            print(f'五分钟数据缺失 {c} {type(exc).__name__}',flush=True)
            return c, {}
        dates = {}
        for b in bars:
            d, t = b['t'].date().isoformat(), b['t'].strftime('%H:%M')
            if d>day or (live and (d!=day or t>through)) or t not in SLOTS:
                continue
            row=dates.setdefault(d,{})
            row[t]=None if t in row else b['amount_yi']
        return c, dates
    result={}
    with ThreadPoolExecutor(max_workers=5) as pool:
        for c, dates in pool.map(one,sorted(CORE)):
            for d,row in dates.items():
                slots = [t for t in SLOTS if t<=through] if live else SLOTS
                if all(row.get(t) is not None for t in slots):
                    result.setdefault(d,{})[c]=[row[t] for t in slots]
    return result


def archive(run_id, bars, prior):
    path=ARCHIVE/(run_id+'.json.gz')
    if path.exists():
        raise ValueError('五分钟原始批次不可覆盖')
    write_json(path,dict(bars=bars,prior=prior,source='Sina scale=5'))


def minute_amounts(records, day, daily):
    """Rebuild a whole session from Tencent cumulative turnover through 15:00."""
    try:
        matches=[r for r in records if r['date']==day.replace('-','')]
        if len(matches)!=1:
            return None
        endpoints={t.replace(':','') for t in SLOTS}
        row=[]
        last_volume=last_amount=0
        for line in matches[0]['data']:
            fields=line.split()
            if fields[0] not in endpoints:
                continue
            _,_,v,a=fields
            volume,amount=float(v),float(a)
            if (len(row)>=48 or fields[0]!=SLOTS[len(row)].replace(':','') or
                    not math.isfinite(volume) or not math.isfinite(amount) or
                    amount<last_amount or volume<last_volume):
                return None
            row.append((amount-last_amount)/1e8)
            last_volume,last_amount=volume,amount
        if valid(row,daily.get('amount')) and abs(last_volume-daily['vol_hand'])<=1:
            return row
    except (KeyError,IndexError,TypeError,ValueError,AttributeError):
        pass
    return None


def archive_minutes(run_id, day, bars, history):
    """One request per affected code covers the latest five sessions, including old gaps."""
    import json
    from v2_sources import get, rows_of, symbol
    path=ARCHIVE/(run_id+'.minute.json.gz')
    if path.exists():
        raise ValueError('分时补档批次不可覆盖')
    def one(c):
        sym=symbol(c)
        prices=[r for r in rows_of(history.get(sym,{}),sym) if r[0]<=day and len(r)>8][-5:]
        if all(valid(bars.get(r[0],{}).get(c),float(r[8])/10000) for r in prices):
            return c,None
        url='https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+sym
        try:
            data=json.loads(get(url,timeout=6))['data'][sym]['data']
            if isinstance(data,list):
                return c,dict(url=url,records=data)
        except (ValueError,TypeError,KeyError,IndexError,OSError):
            pass
        print('五分钟成交额补档不可用',c,flush=True)
        return c,None
    with ThreadPoolExecutor(max_workers=4) as pool:
        checks={c:data for c,data in pool.map(one,sorted(CORE)) if data}
    if checks:
        write_json(path,checks)


def archive_volumes(run_id, day, bars, history):
    """Independent check only for complete Sina days that fail amount reconciliation."""
    import json
    from v2_sources import get, rows_of, symbol
    archive_minutes(run_id,day,bars,history)
    path=ARCHIVE/(run_id+'.volume.json.gz')
    if path.exists():
        raise ValueError('分时成交量复核批次不可覆盖')
    checks={}
    for c,row in bars.get(day,{}).items():
        sym=symbol(c)
        price=next((r for r in rows_of(history.get(sym,{}),sym) if r[0]==day),None)
        if not price or len(row)!=48 or valid(row,float(price[8])/10000):
            continue
        url='https://ifzq.gtimg.cn/appstock/app/kline/mkline?param='+sym+',m5,,240'
        try:
            data=json.loads(get(url,timeout=6))['data'][sym]['m5']
            checks[c]=dict(url=url,slots=[[r[0],float(r[5])] for r in data if r[0][:8]==day.replace('-','')])
        except (ValueError,TypeError,KeyError,IndexError,OSError):
            print('独立分时量复核不可用',c,flush=True)
    if checks:
        write_json(path,{day:checks})


def load_batch(run_id):
    batch=read_json(ARCHIVE/(run_id+'.json.gz'),{})
    check=read_json(ARCHIVE/(run_id+'.volume.json.gz'))
    if check:
        batch['volumes']=check
    minutes=read_json(ARCHIVE/(run_id+'.minute.json.gz'))
    if minutes:
        batch['minutes']=minutes
    return batch


def no_hit_bound(slots, daily, day, minimum):
    # A five-minute amount cannot exceed its volume (hands) times the day's high.
    if [t for t,_ in slots]!=[day.replace('-','')+t.replace(':','') for t in SLOTS]:
        return None
    units=[v for _,v in slots]
    if not all(math.isfinite(v) and v>=0 for v in units):
        return None
    high=daily.get('high')
    if not high or high<=0 or not daily.get('vol_hand') or abs(sum(units)-daily['vol_hand'])>1:
        return None
    ceiling=(max(units)+1)*100*high/1e8
    return ceiling if ceiling<minimum else None


def valid(row, amount):
    if (not row or len(row)!=48 or not amount or amount<=0 or
            not all(isinstance(x,(float,int)) and math.isfinite(x) and x>=0 for x in row)):
        return False
    # Small residuals between vendors are bounded at 3% of the signal floor.
    return abs(sum(row)-amount)<=min(amount*.01,max(amount*.002,.15))


def baseline(series, dates, rule):
    if len(dates)!=rule['days']:
        return None
    result={}
    for c in sorted(CORE):
        samples=[series[d][c] for d in dates if c in series.get(d,{})]
        if len(samples)<rule['min_days']:
            return None
        result[c]=[median(col) for col in zip(*samples)]
    return result


def detect(rows, base, rule, slots=SLOTS, excluded=frozenset()):
    if not slots or not base or set(rows)!=CORE-set(excluded) or set(base)!=CORE:
        return None
    hits={}
    for c in sorted(rows):
        if len(rows[c])!=len(slots) or len(base[c])!=48:
            return None
        events=[]
        for t,v,b in zip(slots,rows[c],base[c]):
            if not (math.isfinite(v) and math.isfinite(b) and v>=0 and b>0):
                return None
            if v>=rule['multiple']*b and v-b>=rule['excess_yi']:
                events.append(dict(time=t,amount_yi=round(v,4),excess_yi=round(v-b,4),ratio=round(v/b,2)))
        if events:
            hits[c]=events
    return hits


def scan(batch, series, calendar, end, rule):
    dates=[d for d in calendar if d<=end]
    expected=[d for d in dates if d>=rule['start']]
    prior=batch.get('prior',{})
    days={d:h for d,h in prior.get('days',{}).items() if d in expected and d<end
          and prior.get('rule')==rule and set(h)<=CORE}
    amounts={c:{r['date']:r.get('amount') for r in series[c]} for c in CORE}
    checked={d:{c:v for c,v in rows.items() if c in CORE and valid(v,amounts[c].get(d))}
             for d,rows in batch.get('bars',{}).items() if d<=end}
    # Revalidate cached replacements against this build. Never patch individual slots.
    saved=prior.get('tencent5',{}) if prior.get('rule')==rule else {}
    recovered={}
    for d in dates[-2*rule['days']:]:
        for c in CORE-set(checked.get(d,{})):
            rec=batch.get('minutes',{}).get(c,{}).get('records',[])
            daily=next((r for r in series[c] if r['date']==d),{})
            row=minute_amounts(rec,d,daily) if rec else None
            if row is None:
                row=saved.get(d,{}).get(c)
            if valid(row,daily.get('amount')):
                checked.setdefault(d,{})[c]=row
                recovered.setdefault(d,{})[c]=row
    excluded={}
    for d in expected:
        if d in days or d not in checked:
            continue
        i=dates.index(d)
        base=baseline(checked,dates[max(0,i-rule['days']):i],rule)
        # Never use bounds in the amount baseline, or as a synthetic hit.
        limits={}
        for c in CORE-set(checked[d]):
            raw=batch.get('bars',{}).get(d,{}).get(c,[])
            slots=batch.get('volumes',{}).get(d,{}).get(c,{}).get('slots',[])
            if len(raw)!=48 or not slots:
                continue
            daily=next((r for r in series[c] if r['date']==d),{})
            bound=no_hit_bound(slots,daily,d,rule['excess_yi'])
            if bound is not None:
                limits[c]=round(bound,5)
        hits=detect(checked[d],base,rule,excluded=limits)
        if hits is not None and limits:
            excluded[d]=limits
        if hits is not None:
            days[d]=hits
    gaps=[d for d in expected if d not in days]
    return dict(date=end,rule=rule,days=days,gaps=gaps,complete=bool(expected and not gaps),
                coverage=len(checked.get(end,{})),tencent5=recovered,excluded_by_bound=excluded,source_hash=digest(batch),identity='I0',
                baseline=baseline(checked,dates[-rule['days']:],rule))


def live(position, today):
    p=position.get('pulse5') or {}
    cut=datetime.now(TZ)-timedelta(seconds=20)
    slots=[t for t in SLOTS if t<=cut.strftime('%H:%M')]
    out=dict(date=today,through=slots[-1] if slots else None,complete=False,identity='I0',
             base_date=p.get('date'),version=position['version'])
    if not slots or p.get('date')!=position['date'] or not p.get('baseline') or position['date']>=today:
        return out
    rows=fetch(today,slots[-1],True).get(today,{})
    hits=detect(rows,p['baseline'],p['rule'],slots)
    return dict(out,coverage=len(rows),hits=hits,complete=hits is not None)
