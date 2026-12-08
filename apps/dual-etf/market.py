"""Read the validated data and extend it using two exchange quote channels."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from io import StringIO
import gzip
import inspect
import json
from pathlib import Path
import re

import numpy as np
import pandas as pd
import requests

from engine import FUNDS

ROOT = Path(__file__).resolve().parent
INDEX = ("sz399006", "sh000688", "sz980017")
ALL = (*INDEX, *FUNDS)
ETF_FIELDS = ["open", "close", "high", "low", "volume"]
CN = timezone(timedelta(hours=8))
HEADER = {"User-Agent": "Mozilla/5.0"}


def as_frame(rows, cols):
    f = pd.DataFrame(rows, columns=["date", *cols])
    f["date"] = pd.to_datetime(f.date)
    return f.set_index("date").sort_index()


def market_delta(large):
    start = large["baseEnd"]
    return {
        "indices": {c: [r for r in a if r[0] > start] for c,a in large["indices"].items()},
        "funds": {c: {"bars": [r for r in a["bars"] if r[0] > start], "splits": a["splits"], "dividends": a["dividends"]} for c,a in large["funds"].items()},
        "calendar": [d for d in large["calendar"] if d > start],
        "sessions": large.get("sessions", []),
        "opens": large.get("opens", {}),
    }


def read_market(delta=None):
    with gzip.open(ROOT/"data"/"validated-market.json.gz", "rt", encoding="utf-8") as file:
        m = json.load(file)
    m["baseEnd"] = m["calendar"][-1]
    d = delta or {}
    m["calendar"].extend(d.get("calendar",[]))
    for code, rows in d.get("indices",{}).items():
        m["indices"][code].extend(rows)
    for code, updates in d.get("funds",{}).items():
        m["funds"][code]["bars"].extend(updates["bars"])
        for f in ("splits","dividends"):
            m["funds"][code][f].update(updates.get(f,{}))
    m["opens"] = d.get("opens",{})
    sess = json.loads((ROOT/"data"/"exchange-calendar.json").read_text(encoding="utf-8"))
    m["sessions"] = sorted(set(sess + d.get("sessions",[]) + m["calendar"]))
    return m


def tables(m):
    indices = {c:as_frame(v,["open","close","amount"]) for c,v in m["indices"].items()}
    funds = {}
    for code, v in m["funds"].items():
        b = as_frame(v["bars"],ETF_FIELDS)
        b["split"] = 1.
        b["dividend"] = 0.
        for d,n in v["splits"].items():
            if d in b.index: b.loc[d,"split"] = n
        actions = {}
        for d,(p,n) in v["dividends"].items():
            if d in b.index:
                b.loc[d,"dividend"] += n
                actions[pd.Timestamp(d)] = (pd.Timestamp(p),n)
        ret = (b.close*b.split+b.dividend)/b.close.shift()-1
        b["risk"] = ret.rolling(20,min_periods=20).std()*np.sqrt(252)
        b["limit_base"] = (b.close.shift()-b.dividend)/b.split
        funds[code] = (b,actions)
    return indices,funds


def get(url, referer, params=None, cookies=None):
    r = requests.get(url, params=params, cookies=cookies, headers={**HEADER,"Referer":referer},timeout=(5,14))
    r.raise_for_status()
    return r


def live_quotes():
    codes = ",".join(ALL)
    tx = get("https://qt.gtimg.cn/q="+codes,"https://gu.qq.com/").content.decode("gb18030")
    sn = get("https://hq.sinajs.cn/list="+codes,"https://finance.sina.com.cn/").content.decode("gb18030")
    t = {code: val.split("~") for code,val in re.findall(r'v_(\w+)="([^"]+)"',tx)}
    s = {code: val.split(",") for code,val in re.findall(r'hq_str_(\w+)="([^"]+)"',sn)}
    checked = {}
    for c in ALL:
        x,y=t.get(c,[]),s.get(c,[])
        if len(x)<35 or len(y)<32: continue
        d = x[30][:8]
        if y[30].replace("-","") != d or len(d)!=8 or y[31]<"09:30:00": continue
        if float(x[6]) <= 0: continue
        op = float(x[5])
        if op<=0 or abs(op-float(y[1])) > (.015 if c in INDEX else .0001): continue
        checked[c]={"date":y[30],"time":y[31],"open":op,"close":float(x[3]),
                    "high":float(x[33]),"low":float(x[34]),"volume":float(y[8])}
    return checked


def xueqiu(c,cookies,count):
    end=int(datetime.now(CN).timestamp()*1000)
    p={"symbol":c.upper(),"begin":end,"period":"day","type":"normal",
       "count":-count,"indicator":"kline"}
    raw=get("https://stock.xueqiu.com/v5/stock/chart/kline.json",
            "https://xueqiu.com/",p,cookies).json()["data"]
    if raw["symbol"]!=c.upper(): raise ValueError("code mismatch")
    f=pd.DataFrame(raw["item"],columns=raw["column"])
    f.index=pd.to_datetime(f.timestamp,unit="ms",utc=True).dt.tz_convert(CN).dt.tz_localize(None).dt.normalize()
    if not f.index.is_unique: raise ValueError("duplicate quote")
    return f


def sina_daily(c):
    from akshare import stock_zh_index_daily
    import inspect
    decoder=inspect.unwrap(stock_zh_index_daily).__globals__
    js=decoder["py_mini_racer"].MiniRacer()
    js.eval(decoder["hk_js_decode"])
    url=f"https://finance.sina.com.cn/realstock/company/{c}/hisdata/klc_kl.js"
    raw=get(url,"https://finance.sina.com.cn/").text
    f=pd.DataFrame(js.call("d",raw.split("=")[1].split(";")[0].strip('"')))
    f.index=pd.to_datetime(f.pop("date")).dt.tz_localize(None).dt.normalize()
    return f


def action_dates(c,m):
    f = get(f"https://fundf10.eastmoney.com/fhsp_{c[2:]}.html","https://fund.eastmoney.com/")
    tables = pd.read_html(StringIO(f.text))
    dividends = next(x for x in tables if "除息日" in x.columns)
    splits = next(x for x in tables if "拆分折算日" in x.columns)
    new_splits={}
    new_dividends={}
    for row in splits.to_dict("records"):
        d=str(row["拆分折算日"])
        if d<=m["baseEnd"] or "暂无" in d: continue
        eligible = [s for s in m["sessions"] if s>d]
        if not eligible: raise ValueError("missing split session")
        a,b=str(row["拆分折算比例"]).split(":")
        new_splits[eligible[0]]=float(b)/float(a)
    for row in dividends.to_dict("records"):
        d=str(row["除息日"])
        if d<=m["baseEnd"] or "暂无" in d: continue
        amount=float(re.search(r"\d+(\.\d+)?",str(row["每10份分红"])).group())/10
        new_dividends[d]=[str(row["分红发放日"]),amount]
    return new_splits,new_dividends


def refresh_market(m, now=None):
    now = now or datetime.now(CN)
    today = now.date().isoformat()
    if not any(d>today for d in m["sessions"]):
        import akshare as ak
        cal=ak.tool_trade_date_hist_sina()
        m["sessions"]=sorted(set(m["sessions"]+[str(x) for x in cal.trade_date]))
    due = [d for d in m["sessions"] if m["calendar"][-1] < d <= today
           and (d!=today or now.strftime("%H:%M")>="15:15")]
    live = live_quotes() if due or (today>m["calendar"][-1] and today in m["sessions"] and now.strftime("%H:%M")>="09:35") else {}
    if today in m["sessions"] and now.strftime("%H:%M")>="09:35" and all(
          live.get(c,{}).get("date")==today for c in FUNDS):
        m["opens"][today]={c:live[c]["open"] for c in FUNDS}
    if not due:
        return m,"current"
    s=requests.Session()
    s.get("https://xueqiu.com/",headers=HEADER,timeout=(5,15)).raise_for_status()
    cookie=s.cookies.get_dict()
    def pull(c):
        x=xueqiu(c,cookie,max(30,len(due)+5))
        hist=sina_daily(c) if any(d!=today for d in due) or c not in live else None
        acts=action_dates(c,m) if c in FUNDS else None
        return c,(x,hist,acts)
    with ThreadPoolExecutor(max_workers=5) as pool:
        q=dict(pool.map(pull,ALL))
    for d in due:
        day=pd.Timestamp(d)
        rows={}
        for c,(x,h,acts) in q.items():
            if day not in x.index: return m,"source_pending"
            row=x.loc[day]
            other=live.get(c) if d==today else None
            if not other or other["date"]!=d:
                if h is None or day not in h.index: return m,"source_pending"
                other=h.loc[day]
            fields=["open","close","amount"] if c in INDEX else ETF_FIELDS
            tolerance=.015 if c in INDEX else .0001
            if not all(np.isfinite(row[k]) and row[k]>0 for k in fields) or any(
                    abs(float(row[k])-float(other[k]))>tolerance for k in ("open","close")):
                return m,"source_pending"
            if c in FUNDS and not row.low<=min(row.open,row.close)<=max(row.open,row.close)<=row.high:
                raise ValueError(f"invalid OHLC {c} {d}")
            rows[c]=[d,*[float(row[k]) for k in fields]]
        for c,row in rows.items():
            if c in INDEX: m["indices"][c].append(row)
            else:
                m["funds"][c]["bars"].append(row)
                split,div=q[c][2]
                m["funds"][c]["splits"].update(split)
                m["funds"][c]["dividends"].update(div)
        m["calendar"].append(d)
        m["opens"].pop(d,None)
    return m,"current"
