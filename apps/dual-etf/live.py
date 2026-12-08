"""Live dual-growth plans, simulated opening fills, and actual holdings."""
from datetime import datetime
import hashlib
import json
import math
import requests
from engine import FUNDS, SIGNALS, THEMES, prep, buy_target
from market import tables
import pandas as pd

RELEASE="dual-etf-v1"
BASE="https://1.688680.xyz/api/dual-etf?op=job"


class Ledger:
    def __init__(self, config, codes, branch):
        self.config=config
        self.codes=codes
        self.branch=branch
        self.cash={c[2:]:config["cash"]/len(codes) for c in codes}
        self.qty={c[2:]:int(config["holdings"].get(c[2:],0)) for c in codes}
        self.weights={}
        self.receivable={}
        self.log=[]
        self.last=None
        self.count=0
        self.armed=True
        self.max_date=None

    def actions(self, d, m):
        self.max_date=d
        for c in self.codes:
            code=c[2:]
            a=m["funds"][c]
            if d in a["splits"] and d>self.config["started"]:
                self.qty[code]=int(self.qty[code]*a["splits"][d]+1e-8)
            if d in a["dividends"] and d>self.config["started"]:
                pay,per=a["dividends"][d]
                key=(code,pay)
                self.receivable[key]=self.receivable.get(key,0)+self.qty[code]*per
        for key in list(self.receivable):
            code,pay=key
            if pay<=d: self.cash[code]+=self.receivable.pop(key)

    def record(self, r):
        k=r["code"]
        quantity=r["qty"] if r["side"]=="buy" else -r["qty"]
        was=sum(self.qty.values())
        if k not in self.qty or self.qty[k]+quantity<0: raise ValueError("actual shares")
        debit=quantity*r["price"]+r["fee"]
        if debit>sum(self.cash.values())+1e-6: raise ValueError("actual cash")
        self.qty[k]+=quantity
        self.cash[k]-=debit
        if self.cash[k]<0:
            for other in self.cash:
                if other==k: continue
                transfer=min(max(self.cash[other],0),-self.cash[k])
                self.cash[k]+=transfer
                self.cash[other]-=transfer
        if not was and sum(self.qty.values()):
            self.last=None
        if was and not sum(self.qty.values()):
            self.count=0
            self.armed=True
        self.log.append({**r,"actual":True,"action":"买入" if quantity>0 else "卖出"})

    def evaluate(self, d, f, funds, sessions):
        pauses=self.config.get("pauses",[])
        if (not self.config["enabled"] and not pauses) or any(
                x["start"]<=d and (not x["end"] or d<x["end"]) for x in pauses):
            return None
        holding=any(self.qty.values())
        if not holding:
            self.count=0
            self.armed=True
        if holding and f.both_above: self.armed=True
        if holding and self.armed and f.both_under:
            self.count+=1
            self.armed=False
        limit=3 if self.branch=="shadow" and bool(f.bull) else 1
        entry=bool(f.entry and not f.both_under and not holding)
        split=holding and f.both_under and 0<self.count<limit
        full=holding and f.both_under and self.count>=limit
        if full and self.last and self.last["action"]=="清仓" and self.last["count"]==self.count:
            return None
        if not (entry or split or full): return None
        due=next((x for x in sessions if x>d),None)
        if not due: return None
        action="买入" if entry else ("清仓" if full else "减仓")
        rows=[]
        for c in self.codes:
            k=c[2:]
            last=funds[c][0].loc[:d]
            if last.empty: continue
            r=last.iloc[-1]
            p=float(r.close)
            nav=self.cash[k]+self.qty[k]*p
            if entry:
                if not math.isfinite(r.risk) or r.risk<=0: continue
                w=min(self.config["maxWeight"],self.config["annualVol"]/r.risk)
                qty=buy_target(self.cash[k],nav,w,p,self.config["slip"],self.config["commission"],self.config["minCommission"])
            elif full:
                w=0.
                qty=self.qty[k]
            else:
                if self.last and self.last["action"]=="减仓" and self.last["count"]==self.count:
                    continue
                if k not in self.weights:
                    self.weights[k]=(self.qty[k]*p/nav) if nav>0 else 0.
                w=self.weights[k]*(3-self.count)/3
                qty=max(0,(self.qty[k]-int(nav*w/p//100*100))//100*100)
            if qty: rows.append({"code":k,"name":FUNDS[c][0],"action":action,"qty":int(qty),"price":p,"weight":round(w,8)})
        if not rows: return None
        title=("主策略" if self.branch=="main" else "影子策略")+" · "+action
        reason=("放量启动，按ETF近20日波动率定仓" if entry else
                f"科创50与国证芯片同时收破各自20日线，已计{self.count}次")
        self.last={"branch":self.branch,"date":d,"due":due,"reason":reason,"title":title,
                   "action":action,"count":self.count,"source":self.config["source"],"orders":rows}
        return self.last

    def fill(self,e,d,opens,funds,m):
        if e["due"]!=d: return
        for o in e["orders"]:
            k=o["code"]
            c=next(c for c in self.codes if c[2:]==k)
            if c not in opens: continue
            p=float(opens[c])
            old=funds[c][0].loc[:e["date"]]
            if old.empty or p<=0: continue
            div=m["funds"][c]["dividends"].get(d,[None,0])[1]
            factor=m["funds"][c]["splits"].get(d,1)
            ref=(float(old.close.iat[-1])-div)/factor
            limit=FUNDS[c][3]
            up=math.floor(ref*(1+limit)*1000+.5)/1000
            down=math.floor(ref*(1-limit)*1000+.5)/1000
            buy=o["action"]=="买入"
            if (buy and p>=up-1e-8) or (not buy and p<=down+1e-8):
                self.log.append({**o,"date":d,"signal":e["date"],"qty":0,"price":p,"status":"开盘触及涨跌停"})
                continue
            nav=self.cash[k]+self.qty[k]*p
            w=o["weight"]
            if buy:
                qty=buy_target(self.cash[k],nav,w,p,self.config["slip"],self.config["commission"],self.config["minCommission"])
                if qty: self.weights[k]=w
            elif w==0:
                qty=self.qty[k]
            else:
                qty=max(0,(self.qty[k]-int(nav*w/p//100*100))//100*100)
            if qty<=0: continue
            value=qty*p
            fee=max(value*self.config["commission"],self.config["minCommission"])
            cost=value*self.config["slip"]
            self.qty[k]+=qty if buy else -qty
            self.cash[k]+=(-value if buy else value)-fee-cost
            self.log.append({**o,"date":d,"signal":e["date"],"qty":int(qty),"price":p,
                             "fee":round(fee,2),"slip":round(cost,2),"status":"开盘模拟成交"})

    def snapshot(self,asof):
        return {"portfolioVersion":self.config["portfolioVersion"],"asOf":asof,
            "positions":{c:n for c,n in self.qty.items() if n},"cash":round(sum(self.cash.values()),6),
            "recordIds":[x["id"] for x in self.log if x.get("actual")],
            "log":self.log[-160:],"count":self.count,"last":self.last}


def build(m,state,status,now):
    calendar=m["calendar"]
    latest=calendar[-1]
    ix,funds=tables(m)
    config={**state["config"],"portfolioVersion":state["portfolioVersion"]}
    c=config["source"]
    df=prep(ix[c],pd.DataFrame({k:s.close for k,s in ix.items()}),amount_threshold=SIGNALS[c][1])
    codes=THEMES if config["target"]=="basket" else [SIGNALS[c][2]]
    actual=Ledger(config,codes,"main")
    sim=Ledger(config,codes,"main")
    shadow=Ledger(config,codes,"shadow")
    sessions=m["sessions"]
    known_opens=m["opens"]
    records={}
    for r in state.get("records",[]): records.setdefault(r["date"],[]).append(r)
    today=now.date().isoformat()
    days=sorted({d for d in calendar+list(known_opens)+list(records) if config["started"]<=d<=today})
    pending={}
    for d in days:
        opens=known_opens.get(d) if d>latest else {k:float(funds[k][0].loc[d,"open"]) for k in codes if d in funds[k][0].index}
        for b in (actual,sim,shadow): b.actions(d,m)
        for b in (sim,shadow):
            if b in pending and d>=pending[b]["due"] and opens:
                b.fill(pending.pop(b),d,opens,funds,m)
        for record in records.get(d,[]): actual.record(record)
        if d>latest: continue
        day=df.loc[d]
        actual.evaluate(d,day,funds,sessions)
        for b in (sim,shadow):
            event=b.evaluate(d,day,funds,sessions)
            if event: pending[b]=event
    events=[]
    for bank in (actual,shadow):
        if bank.last and bank.last["date"]==latest and status=="current": events.append(bank.last)
    row=df.iloc[-1]
    bb={}
    refs=[]
    for k in ("sh000688","sz980017"):
        b=ix[k].close
        bb[k]={"close":round(float(b.iat[-1]),4),"ma20":round(float(b.tail(20).mean()),4)}
        refs.append(b.rename(k))
    entry_status={}
    for k,(_,amt,_) in SIGNALS.items():
        f=ix[k]
        entry_status[k]={"return":float(f.close.pct_change().iat[-1]),
            "amountRatio":float(f.amount.iat[-1]/f.amount.iloc[-21:-1].mean()),"floor":amt}
    pub={"release":RELEASE,"state":status,"dataDate":latest,"computed":now.isoformat(),
         "regime":"牛市" if row.bull else "熊市" if row.bear else "中性",
         "bothUnder":bool(row.both_under),"bothAbove":bool(row.both_above),"entry":entry_status,
         "references":bb,"openingDate":max([*known_opens,""]),"next":next((s for s in sessions if s>latest),None)}
    ref=pd.concat(refs,axis=1)
    grid=ref.join(ref.rolling(20).mean().add_suffix("_ma")).tail(80)
    pub["referenceTail"]=[[d.date().isoformat(),*[round(float(v),4) for v in vals]] for d,vals in zip(grid.index,grid.values)]
    pub["quoteTail"]={}
    for ticker,(f,_) in funds.items():
        g=(f.close*f.split+f.dividend)/f.close.shift()
        a=g.fillna(1).cumprod()
        a=a/a.iat[-1]*f.close.iat[-1]
        pub["quoteTail"][ticker[2:]]=[[d.date().isoformat(),round(float(a.at[d]),4),float(x.close)] for d,x in f.tail(80).iterrows()]
    snap=actual.snapshot(actual.max_date or latest)
    snap["splitDates"]=sorted({d for ticker in codes for d in m["funds"][ticker]["splits"] if config["started"]<=d<=today})
    report={"release":RELEASE,"dataDate":latest,"openingDate":pub["openingDate"],
        "portfolioVersion":state["portfolioVersion"],"public":pub,"actual":snap,
        "main":sim.snapshot(sim.max_date or latest),"shadow":shadow.snapshot(shadow.max_date or latest),
        "sessions":[d for d in sessions if config["started"]<=d<=today],"events":events}
    return {**report,"hash":hashlib.sha256(json.dumps(report,sort_keys=True,ensure_ascii=False).encode()).hexdigest()}


def call(secret,body=None):
    h={"Authorization":"Bearer "+secret}
    if body is None: r=requests.get(BASE,headers=h,timeout=25)
    else: r=requests.post(BASE,json=body,headers=h,timeout=65)
    if not r.ok: raise RuntimeError(f"job API {r.status_code}: {r.text[:230]}")
    return r.json()
