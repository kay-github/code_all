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


def detect(rows, base, rule, slots=SLOTS):
    if not slots or not base or set(rows)!=CORE or set(base)!=CORE:
        return None
    hits={}
    for c in sorted(CORE):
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
    for d in expected:
        if d in days or d not in checked:
            continue
        i=dates.index(d)
        base=baseline(checked,dates[max(0,i-rule['days']):i],rule)
        hits=detect(checked[d],base,rule)
        if hits is not None:
            days[d]=hits
    gaps=[d for d in expected if d not in days]
    return dict(date=end,rule=rule,days=days,gaps=gaps,complete=bool(expected and not gaps),
                coverage=len(checked.get(end,{})),source_hash=digest(batch),identity='I0',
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
