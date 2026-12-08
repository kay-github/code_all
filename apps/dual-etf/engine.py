"""The validated daily ETF execution and signal rules used by replay and live jobs."""
from __future__ import annotations

from dataclasses import dataclass
import math

import numpy as np
import pandas as pd

FEE = .001



SIGNALS={"sz399006":("创业板指",1.35,"sz159915"),
         "sh000688":("科创50",1.5,"sh588000")}


FUNDS={
    "sh515880":("通信设备ETF","931160","2019-09-06",.10,"https://www.zhunshangshi.com/etf/515880SH/"),
    "sh515050":("5G通信ETF","931079","2019-10-16",.10,"https://pdf.dfcfw.com/pdf/H301_AP202506301700287035_1.pdf"),
    "sz159819":("人工智能ETF","930713","2020-09-23",.10,"https://www.zhunshangshi.com/etf/159819SZ/"),
    "sz159890":("云计算ETF","930851","2021-04-02",.10,"https://static.cninfo.com.cn/finalpage/2022-03-30/1212727325.PDF"),
    "sz159869":("动漫游戏ETF","930901","2021-03-05",.10,"https://static.cninfo.com.cn/finalpage/2021-05-31/1210121868.PDF"),
    "sh515030":("新能源汽车ETF","399976","2020-03-04",.10,"https://www.sse.com.cn/disclosure/announcement/listing/c/c_20200303_5003013.shtml"),
    "sh515790":("光伏ETF","931151","2020-12-18",.10,"https://etf.sse.com.cn/fundtrends/c/5288959.shtml"),
    "sz159915":("创业板ETF","399006","2011-12-09",.20,"https://www.szse.cn/disclosure/notice/fund/t20111207_516231.html"),
    "sh588000":("科创50ETF","000688","2020-11-16",.20,"https://www.sse.com.cn/disclosure/fund/announcement/c/2020-11-11/588000_20201111_2.pdf"),
}


THEMES=list(FUNDS)[:7]


BUDGET=1_000_000.0


COMMISSION=.0003


MINIMUM=5.0


SLIPPAGE=.0005


LOT=100


SUSPENDED={"sz159915": {pd.Timestamp("2021-02-08")}}


NO_OPEN_0930={"sz159915": {pd.Timestamp("2021-02-09")}}


def regimes(close, trend_window=60, breakout_window=40, drawdown=.15, votes=2):
    trend = close.rolling(trend_window).mean()
    bullish_trend = (close.gt(trend) & trend.gt(trend.shift(10))).sum(axis=1) >= votes
    bullish_breakout = close.gt(close.shift(1).rolling(breakout_window).max()).sum(axis=1) >= votes
    bearish_trend = (close.lt(trend) & trend.lt(trend.shift(10))).sum(axis=1) >= votes
    deep_weakness = (
        close.pct_change(20).lt(0) &
        close.div(close.rolling(trend_window).max()).le(1 - drawdown)
    ).sum(axis=1) >= votes
    return pd.Series(np.select(
        [bearish_trend | deep_weakness, bullish_trend | bullish_breakout],
        ["bear", "bull"], default="neutral"
    ), index=close.index, name="regime")


def metrics(nav):
    starting_nav = pd.Series([1.0], index=[nav.index[0] - pd.Timedelta(days=1)])
    curve = pd.concat([starting_nav, nav])
    daily = curve.pct_change().dropna()
    drawdown = curve / curve.cummax() - 1
    trough = drawdown.idxmin()
    peak = curve.loc[:trough].idxmax()
    yearly = {}
    last = 1
    for year, year_nav in nav.groupby(nav.index.year):
        yearly[str(year)] = float(year_nav.iloc[-1] / last - 1)
        last = year_nav.iloc[-1]
    return {
        "return": float(nav.iloc[-1] - 1),
        "max_drawdown": float(drawdown.min()),
        "drawdown_peak": str(peak.date()),
        "drawdown_trough": str(trough.date()),
        "sharpe": float(daily.mean() / daily.std(ddof=1) * math.sqrt(252)),
        "years": yearly,
    }


@dataclass(frozen=True)
class Rule:
    gap: float | None = None
    bear_ma60: bool = False
    self_ma20: bool = False
    peak_drawdown: float | None = None
    vol_target: float | None = None
    fixed_weight: float = 1
    confirm_two_closes: bool = False
    staged: bool = False


def trade(cash, quantity, price, weight, fee):
    before = quantity * price
    nav = before + cash
    if weight * nav >= before:
        after = weight * (nav + fee * before) / (1 + weight * fee)
    else:
        after = weight * (nav - fee * before) / (1 - weight * fee)
    fee_paid = fee * abs(after-before)
    new_cash = nav - after - fee_paid
    assert new_cash >= -1e-10 and after >= 0
    return new_cash, after / price, fee_paid, nav


def prep(series, close, return_threshold=.02, amount_threshold=1.5):
    both_under = (close[["sh000688","sz980017"]] < close[["sh000688","sz980017"]].rolling(20).mean()).all(axis=1)
    both_above = (close[["sh000688","sz980017"]] >= close[["sh000688","sz980017"]].rolling(20).mean()).all(axis=1)
    day_ret = series["close"].pct_change()
    entry = day_ret.ge(return_threshold) & series["amount"].div(series["amount"].shift(1).rolling(20).mean()).ge(amount_threshold)
    return series.assign(
        bull=regimes(close).eq("bull"),
        bear=regimes(close).eq("bear"),
        both_under=both_under,
        both_above=both_above,
        yesterday_under=both_under.shift(1,fill_value=False),
        entry=entry,
        ma60=series["close"].rolling(60).mean(),
        ma20=series["close"].rolling(20).mean(),
        vol=day_ret.rolling(20).std() * math.sqrt(252),
    )


def simulate(frame, shadow=False, rule=Rule(), fee=FEE):
    cash, quantity = 1.0, 0.0
    active_weight, next_weight = 0.0, 0.0
    peak, entry_weight = 0.0, 0.0
    count, armed = 0, True
    trigger = None
    daily = []
    orders = []
    skipped = []
    for r in frame.itertuples():
        day = r.Index
        if next_weight != active_weight:
            trigger_day, reason, signal_close = trigger
            if reason == "entry" and rule.gap is not None and r.open / signal_close - 1 > rule.gap:
                skipped.append((day, trigger_day, r.open / signal_close - 1))
                next_weight = 0
            else:
                cash, quantity, fee_paid, nav_open = trade(cash, quantity, r.open, next_weight, fee)
                orders.append((day, trigger_day, reason, active_weight, next_weight, fee_paid, nav_open))
                if reason == "entry":
                    entry_weight = next_weight
                    peak = r.open
                if active_weight == 0 or next_weight == 0:
                    count, armed = 0, True
                active_weight = next_weight
        nav = cash + quantity*r.close
        daily.append((day, nav, (quantity*r.close)/nav))
        if active_weight == 0:
            allowed = r.entry and not r.both_under
            if rule.bear_ma60 and r.bear:
                allowed = allowed and r.close >= r.ma60
            if rule.self_ma20:
                allowed = allowed and r.close >= r.ma20
            if allowed:
                next_weight = rule.fixed_weight
                if rule.vol_target is not None:
                    assert math.isfinite(r.vol) and r.vol > 0
                    next_weight = min(next_weight, rule.vol_target/r.vol)
                trigger = (day,"entry",r.close)
            continue
        peak = max(peak, r.close)
        if r.both_above:
            armed = True
        if r.both_under and armed:
            count += 1
            armed = False
        limit = 3 if shadow and r.bull else 1
        risk_stop = rule.peak_drawdown is not None and r.close / peak - 1 <= -rule.peak_drawdown
        line_stop = r.both_under and count >= limit and (not rule.confirm_two_closes or r.yesterday_under)
        if risk_stop or line_stop:
            next_weight, trigger = 0, (day,"peak_exit" if risk_stop else "line_exit",r.close)
        elif rule.staged and limit == 3 and r.both_under and count > 0:
            reduced = min(active_weight, entry_weight * (limit-count)/limit)
            if reduced < active_weight:
                next_weight, trigger = reduced, (day,"reduce",r.close)
    for dt, signal, *_ in orders:
        assert dt == frame.index[frame.index.get_loc(signal)+1]
    return pd.DataFrame(daily,index=None,columns=["date","nav","exposure"]).set_index("date"), orders, skipped


def schedule(frame,shadow):
    ref, orders, skips=simulate(frame,shadow,Rule(vol_target=.2,staged=shadow))
    assert not skips
    plan={}
    weight=None
    for date,signal,reason,old,new,*_ in orders:
        if reason=="entry":
            weight=new
        fraction=new/weight if reason=="reduce" else float(reason=="entry")
        if reason=="reduce":
            assert min(abs(fraction-1/3),abs(fraction-2/3))<1e-10
        plan[date]=(signal,reason,fraction)
    return plan,ref


def buy_target(cash, nav, weight, price, slip, commission=COMMISSION, minimum=MINIMUM):
    affordable=int(cash/(price*(1+commission+slip))//LOT*LOT)
    desired=int(nav*weight/price//LOT*LOT)
    qty=min(affordable,desired)
    while qty*price*(1+slip)+max(minimum,qty*price*commission)>cash and qty>0:
        qty-=LOT
    return qty


def etf_run(code, b, cash_actions, plan, calendar, budget, slip=SLIPPAGE, *, commission=COMMISSION, minimum=MINIMUM, budget_vol=.2, max_weight=1., starting_cash=None, starting_units=0, starting_weight=0.):
    _,_,listing,limit,_=FUNDS[code]
    listed=pd.Timestamp(listing)
    pending=None
    cash=budget if starting_cash is None else starting_cash
    units=starting_units
    entry_weight=starting_weight
    pay_wait={}
    last_close=0.0
    vol_by_day=b.risk.reindex(calendar).ffill()
    log=[]
    path=[]
    misses=[]
    splits=[]
    for date in calendar:
        q=b.loc[date] if date in b.index else None
        if q is None:
            if date>=listed:
                assert date in SUSPENDED.get(code,set())
        elif q.split!=1 and units:
            before=units
            units=math.floor(units*q.split+1e-8)
            splits.append((date,before,units,q.split))
        if date in cash_actions:
            payment,per=cash_actions[date]
            pay_wait[payment]=pay_wait.get(payment,0.0)+units*per
        cash+=pay_wait.pop(date,0.0)
        receivable=sum(pay_wait.values())
        if date in plan:
            assert pending is None, (code,pending,date)
            pending=plan[date]
        if pending is not None:
            signal,reason,fraction=pending
            buy=reason=="entry"
            # Confirm trading status and reject fills at the adverse exchange limit.
            has_open=q is not None and date not in NO_OPEN_0930.get(code,set())
            if has_open and pd.notna(q.limit_base):
                upper=math.floor(q.limit_base*(1+limit)*1000+.5)/1000
                lower=math.floor(q.limit_base*(1-limit)*1000+.5)/1000
                locked=(q.open>=upper-.000001) if buy else (q.open<=lower+.000001)
            else:
                locked=False
            risk=vol_by_day.get(signal,float("nan"))
            if buy:
                assert units==0
                if date<listed:
                    misses.append((date,signal,"尚未上市"))
                elif not np.isfinite(risk):
                    misses.append((date,signal,"波动率样本未满"))
                elif not has_open or locked:
                    misses.append((date,signal,"无可用开盘或到涨停"))
                else:
                    entry_weight=min(max_weight,budget_vol/risk)
                    volume=buy_target(cash,cash+receivable,entry_weight,q.open,slip,commission,minimum)
                    if volume:
                        notional=volume*q.open
                        comm=max(minimum,notional*commission)
                        slip_paid=notional*slip
                        cash-=notional+comm+slip_paid
                        units=volume
                        log.append((date,signal,reason,volume,q.open,notional,comm,slip_paid,entry_weight,volume/q.volume))
                pending=None
            elif units==0:
                pending=None
            elif has_open and not locked:
                nav_open=cash+units*q.open+receivable
                if fraction==0:
                    volume=units
                else:
                    target=int(nav_open*entry_weight*fraction/q.open//LOT*LOT)
                    volume=max(0,(units-target)//LOT*LOT)
                if volume:
                    notional=volume*q.open
                    comm=max(minimum,notional*commission)
                    slip_paid=notional*slip
                    cash+=notional-comm-slip_paid
                    units-=volume
                    log.append((date,signal,reason,-volume,q.open,notional,comm,slip_paid,entry_weight*fraction,volume/q.volume))
                pending=None
        if q is not None:
            last_close=q.close
        assert cash>=-1e-7 and units>=0
        path.append((cash+units*last_close+receivable)/budget)
    nav=pd.Series(path,index=calendar,name=code)
    assert nav.gt(0).all()
    return nav,log,misses,splits
