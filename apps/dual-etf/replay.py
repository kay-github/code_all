"""Generate replay series and compare the original cash and order results."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import gzip
import json
import math

import numpy as np
import pandas as pd

from engine import FUNDS, SIGNALS, THEMES, BUDGET, prep, schedule, etf_run, metrics
from market import tables, read_market

ROOT=Path(__file__).resolve().parent
STARTS=[("2021–2023","2021-01-01","2023-12-31"),("2024–2026-12-08","2024-01-01","2026-12-08")]


def replay(market):
    ix,funds=tables(market)
    close=pd.DataFrame({c:d.close for c,d in ix.items()})
    start=[STARTS[0],(STARTS[1][0],STARTS[1][1],market["calendar"][-1])]
    out=[]; order_rows=[]; curves={}
    for label,a,b in start:
        for signal,(sname,amt,bench) in SIGNALS.items():
            d=prep(ix[signal],close,amount_threshold=amt).loc[a:b]
            for arm,shadow in [("主策略",False),("影子",True)]:
                plan,_=schedule(d,shadow)
                paths=[]
                summaries=[]
                aggregate=[]
                for c in [*THEMES,bench]:
                    p,logs,misses,_=etf_run(c,*funds[c],plan,d.index,BUDGET/7 if c in THEMES else BUDGET)
                    summaries.append([c[2:],p,logs,misses])
                    if c in THEMES:
                        paths.append(p)
                        aggregate.extend(logs)
                    for day,sd,reason,delta,price,nominal,fee,slip,target,share in logs:
                        order_rows.append([label,sname,arm,c[2:],day.date().isoformat(),sd.date().isoformat(),
                               reason,delta,price,nominal,fee,slip,target])
                basket=pd.concat(paths,axis=1).mean(axis=1)
                summaries.append(["BASKET7",basket,aggregate,[]])
                for c,p,logs,misses in summaries:
                    m=metrics(p)
                    out.append([label,sname,arm,c,m["return"],m["max_drawdown"],m["sharpe"],
                                sum(o[2]=="entry" for o in logs),len(logs),sum(o[6] for o in logs),sum(o[7] for o in logs)])
                    if c in (bench[2:],"BASKET7") and label==STARTS[1][0]:
                        curves[f"{signal}/{arm}/{c}"]=[[d.date().isoformat(),round(float(v),7)] for d,v in p.items()]
    return out,order_rows,curves


def validate(data, orders):
    ref=pd.read_csv(ROOT/"data"/"expected-replay.csv",dtype={"ETF代码":str})
    expected={tuple(r[:4]):tuple(r[4:]) for r in ref.itertuples(index=False,name=None)}
    assert len(data)==len(expected)
    for *key,ret,dd,sr,buy,total,fees,slip in data:
        values=[ret,dd,sr,buy,total,fees,slip]
        np.testing.assert_allclose(values,expected[tuple(key)],rtol=1e-9,atol=2e-9,err_msg=str(key))
    with gzip.open(ROOT/"data"/"expected-orders.csv.gz","rt",encoding="utf-8") as f:
        original=pd.read_csv(f,dtype={"ETF代码":str})
    expected_rows=[]
    for row in original.to_dict("records"):
        expected_rows.append([row[k] for k in ["区间","买入信号","策略","ETF代码","成交日","信号日",
            "动作","成交份额","真实开盘价","开盘成交额","佣金","滑点成本","目标仓位"]])
    left=sorted(orders,key=lambda a:a[:7])
    right=sorted(expected_rows,key=lambda a:a[:7])
    assert len(left)==len(right)
    for a,b in zip(left,right):
        assert a[:8]==b[:8],(a,b)
        np.testing.assert_allclose(a[8:],b[8:],rtol=1e-9,atol=2e-9)
    return {"scenarios":len(data),"fills":len(orders),"end":"2026-12-08"}


if __name__=="__main__":
    m=read_market()
    data,orders,curves=replay(m)
    checks=validate(data,orders)
    both=pd.DataFrame({c:f.close for c,f in tables(m)[0].items()})
    ma=[[d.date().isoformat(),*[round(float(v),4) for v in values]]
        for d,values in zip(both.index[-220:],both[["sh000688","sz980017"]].join(
            both[["sh000688","sz980017"]].rolling(20).mean().add_suffix("_ma")).iloc[-220:].values)]
    _,funds=tables(m)
    charts={}
    for c,(f,_) in funds.items():
        price=(f.close*f.split+f.dividend)/f.close.shift()
        adjusted=price.fillna(1).cumprod()
        adjusted=adjusted/adjusted.iat[-1]*f.close.iat[-1]
        charts[c[2:]]=[[d.date().isoformat(),round(float(p),4),round(float(raw),4)]
           for d,p,raw in zip(f.index,f.assign(adj=adjusted).adj,f.close) if d>=pd.Timestamp("2024-01-01")]
    data={"release":"dual-etf-v1","meta":checks,"metrics":data,"orders":orders,"curves":curves,"charts":charts,"references":ma,
          "funds":{c[2:]:[a[0],a[1],a[2]] for c,a in FUNDS.items()}}
    public=ROOT/"public"
    public.mkdir(exist_ok=True)
    (public/"replay.json").write_text(json.dumps(data,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
    print(json.dumps(checks,ensure_ascii=False))
