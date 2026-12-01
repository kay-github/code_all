# -*- coding: utf-8 -*-
"""持有视角的仓位模型（纯标准库）。

设计目标：不做“空仓等完美信号”的二选一，而是先给一个由风险预算决定的
战略底仓，再用趋势确认分段加仓/减仓；趋势转弱时先卖趋势仓，底仓留给
风险预算和深度回撤后的修复。

口径：
- 目标组合年化波动 18%，底仓 = clip(18% / 60日已实现波动, 25%, 45%)
- 趋势加仓：MA20 转向上 +10%，MA60 转向上 +10%，MA250 转向上 +20%，
  突破前 25 日高 +10%
- 趋势硬止损：跌破前 20 日低点，趋势仓清零，仅留底仓
- 熊市风险上限：年线向下且深度回撤时，总仓位上限 40%-50%
- 回测按收盘生成仓位、次日收盘收益计入，单边成本 5bp；仅用于研究，
  不是收益承诺。
"""
import math
import statistics as st


TARGET_VOL = 0.18
BASE_FLOOR = 0.25
BASE_CAP = 0.45
MAX_POS = 0.85
COST = 0.0005


def sma(values, n):
    out = [None] * len(values)
    total = 0.0
    for i, value in enumerate(values):
        total += value
        if i >= n:
            total -= values[i - n]
        if i >= n - 1:
            out[i] = total / n
    return out


def prior_max(values, n):
    out = [None] * len(values)
    for i in range(1, len(values)):
        if i >= n:
            out[i] = max(values[i - n:i])
    return out


def prior_min(values, n):
    out = [None] * len(values)
    for i in range(1, len(values)):
        if i >= n:
            out[i] = min(values[i - n:i])
    return out


def clip(value, low, high):
    return max(low, min(high, value))


def _metrics(equity, returns, positions):
    if len(equity) < 2:
        return None
    years = len(returns) / 252.0
    cagr = equity[-1] ** (1 / years) - 1 if years > 0 and equity[-1] > 0 else None
    vol = st.pstdev(returns) * math.sqrt(252) if len(returns) > 1 else None
    sharpe = (st.mean(returns) * 252 / vol) if vol else None
    peak = equity[0]
    maxdd = 0.0
    for value in equity:
        peak = max(peak, value)
        maxdd = min(maxdd, value / peak - 1)
    return {
        "cagr": round(cagr, 4) if cagr is not None else None,
        "vol": round(vol, 4) if vol is not None else None,
        "sharpe": round(sharpe, 3) if sharpe is not None else None,
        "maxdd": round(maxdd, 4),
        "exposure": round(sum(positions) / len(positions), 4) if positions else None,
    }


def build(rows):
    dates = [r["date"] for r in rows]
    close = [float(r["close"]) for r in rows]
    high = [float(r["high"]) for r in rows]
    low = [float(r["low"]) for r in rows]
    n = len(rows)
    if n < 80:
        return None

    ma20 = sma(close, 20)
    ma60 = sma(close, 60)
    ma250 = sma(close, 250)
    hh25 = prior_max(high, 25)
    ll20 = prior_min(low, 20)
    rets = [close[i] / close[i - 1] - 1 for i in range(1, n)]
    vol60 = [None] * n
    for i in range(60, n):
        vol60[i] = st.pstdev(rets[i - 60:i]) * math.sqrt(252)

    positions = [0.0] * n
    bases = [0.0] * n
    add_ma20_on = [False] * n
    add_ma60_on = [False] * n
    add_ma250_on = [False] * n
    add_break_on = [False] * n
    hard_stop = [False] * n
    caps = [MAX_POS] * n

    for i in range(n):
        if i < 250 or not vol60[i] or not ma250[i]:
            continue
        base = clip(TARGET_VOL / vol60[i], BASE_FLOOR, BASE_CAP)
        bases[i] = base
        dd = close[i] / max(high[max(0, i - 249):i + 1]) - 1
        ma20_up = ma20[i] > ma20[i - 5] if i >= 5 and ma20[i - 5] else False
        ma60_up = ma60[i] > ma60[i - 10] if i >= 10 and ma60[i - 10] else False
        ma250_up = ma250[i] > ma250[i - 60] if i >= 60 and ma250[i - 60] else False
        add_ma20_on[i] = bool(close[i] > ma20[i] and ma20_up)
        add_ma60_on[i] = bool(close[i] > ma60[i] and ma60_up)
        add_ma250_on[i] = bool(close[i] > ma250[i] and ma250_up)
        add_break_on[i] = bool(hh25[i] and close[i] > hh25[i] * 1.005)
        p = base
        if add_ma20_on[i]:
            p += 0.10
        if add_ma60_on[i]:
            p += 0.10
        if add_ma250_on[i]:
            p += 0.20
        if add_break_on[i]:
            p += 0.10
        if ll20[i] and close[i] < ll20[i] * 0.995:
            p = base
            hard_stop[i] = True
        cap = MAX_POS
        if close[i] < ma250[i] and ma250_up is False:
            cap = 0.50
        if dd < -0.50:
            cap = min(cap, 0.40)
        elif dd < -0.35:
            cap = min(cap, 0.50)
        elif dd < -0.25:
            cap = min(cap, 0.45)
        caps[i] = cap
        positions[i] = min(cap, max(base, p))

    # 次日收盘收益；仓位在前一日收盘确定，调仓成本按仓位变化扣减。
    eq = [1.0]
    strat_rets = []
    for i in range(1, n):
        p = positions[i - 1]
        cost = abs(p - positions[i - 2]) * COST if i >= 2 else 0.0
        r = p * rets[i - 1] - cost
        eq.append(eq[-1] * (1 + r))
        strat_rets.append(r)
    # 买入持有基准
    bh = [1.0]
    for r in rets:
        bh.append(bh[-1] * (1 + r))

    # OOS：2019 年起，仍使用全历史指标预热。
    oos_i = next((i for i, d in enumerate(dates) if d >= "2019-01-01"), max(0, n - 1))
    oos_eq = [1.0]
    oos_rets = []
    for i in range(oos_i + 1, n):
        p = positions[i - 1]
        cost = abs(p - positions[i - 2]) * COST
        r = p * rets[i - 1] - cost
        oos_eq.append(oos_eq[-1] * (1 + r))
        oos_rets.append(r)
    oos_pos = positions[oos_i:]

    t = n - 1
    lv = close[t]
    base_now = bases[t] or (clip(TARGET_VOL / vol60[t], BASE_FLOOR, BASE_CAP) if vol60[t] else BASE_FLOOR)
    addons = [
        {"key": "ma20", "label": "MA20 转向上", "value": 0.10, "level": round(ma20[t], 2), "on": bool(add_ma20_on[t])},
        {"key": "ma60", "label": "MA60 转向上", "value": 0.10, "level": round(ma60[t], 2), "on": bool(add_ma60_on[t])},
        {"key": "ma250", "label": "MA250 转向上", "value": 0.20, "level": round(ma250[t], 2), "on": bool(add_ma250_on[t])},
        {"key": "break25", "label": "突破前25日高", "value": 0.10, "level": round(hh25[t] * 1.005, 2) if hh25[t] else None, "on": bool(add_break_on[t])},
    ]
    tactical = sum(a["value"] for a in addons if a["on"])
    total = positions[t]
    dd_now = lv / max(high[-250:]) - 1
    hard_line = ll20[t] * 0.995 if ll20[t] else None
    return {
        "model": "risk_budget_core_plus_trend",
        "target_vol": TARGET_VOL,
        "base": round(base_now, 4),
        "tactical": round(max(0.0, total - base_now), 4),
        "raw_tactical": round(tactical, 4),
        "total": round(total, 4),
        "cap": round(caps[t], 4),
        "max_position": round(caps[t], 4),
        "vol60": round(vol60[t], 4),
        "drawdown52": round(dd_now, 4),
        "ret20": round(close[t] / close[t - 20] - 1, 4) if t >= 20 else None,
        "addons": addons,
        "levels": {
            "close": round(lv, 2),
            "ma20": round(ma20[t], 2),
            "ma60": round(ma60[t], 2),
            "ma250": round(ma250[t], 2),
            "hh25": round(hh25[t], 2) if hh25[t] else None,
            "break25": round(hh25[t] * 1.005, 2) if hh25[t] else None,
            "ll20": round(ll20[t], 2) if ll20[t] else None,
            "hard_stop": round(hard_line, 2) if hard_line else None,
            "low52": round(min(low[-250:]), 2),
        },
        "backtest": {
            "full": _metrics(eq, strat_rets, positions[1:]),
            "oos": _metrics(oos_eq, oos_rets, oos_pos[1:]),
            "start": dates[0],
            "end": dates[t],
            "cost": COST,
        },
        "note": "底仓由18%目标波动与60日已实现波动决定；趋势仓分段加仓，跌破前20日低点先清趋势仓。",
    }
