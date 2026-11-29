from __future__ import annotations
import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"


def percentile_rank(series, value, window=756):
    s = series.dropna().tail(window)
    return float((s <= value).mean() * 100) if len(s) and pd.notna(value) else None


def max_drawdown(s):
    return float((s / s.cummax() - 1).min()) if len(s) else 0.0


def window_return(s, days):
    if len(s) <= days:
        return None
    return float(s.iloc[-1] / s.iloc[-1 - days] - 1)


def pct_change(a, b):
    return float(b / a - 1) if a and pd.notna(a) and pd.notna(b) else None


def log_change(a, b):
    return float(np.log(b / a)) if a and b and a > 0 and b > 0 and pd.notna(a) and pd.notna(b) else None


def build_group(group, key, prices, values):
    symbols = [x[0] for x in group["members"]]
    p = prices[prices.symbol.isin(symbols)].pivot(index="date", columns="symbol", values="close").sort_index()
    v = values[values.symbol.isin(symbols)].copy()
    v["implied_profit"] = v.market_cap / v.pe_ttm.replace(0, np.nan)
    cap = v.pivot(index="date", columns="symbol", values="market_cap").reindex(p.index)
    pe = v.pivot(index="date", columns="symbol", values="pe_ttm").reindex(p.index)
    pb = v.pivot(index="date", columns="symbol", values="pb").reindex(p.index)
    profit = v.pivot(index="date", columns="symbol", values="implied_profit").reindex(p.index)
    net_profit = profit.sum(axis=1, min_count=6)
    norm = p / p.iloc[0]
    valid = p.notna().sum(axis=1)
    basket = norm.mean(axis=1).where(valid >= 6)
    pos_pe = pe.where(pe > 0)
    metrics = pd.DataFrame(index=p.index)
    metrics["basket"] = basket
    metrics["benchmark"] = prices[prices.symbol == group["benchmark"]["symbol"]].set_index("date").close.reindex(p.index)
    metrics["etf"] = prices[prices.symbol == group["etf"]["symbol"]].set_index("date").close.reindex(p.index)
    metrics["pe_positive_median"] = pos_pe.median(axis=1)
    metrics["pb_median"] = pb.median(axis=1)
    metrics["pe_coverage"] = (pe > 0).sum(axis=1) / valid
    metrics["valuation_coverage"] = pe.notna().sum(axis=1) / valid
    metrics["net_profit"] = net_profit
    metrics["profit_growth_1y"] = net_profit / net_profit.shift(252) - 1
    metrics["ma60"] = basket.rolling(60, min_periods=30).mean()
    metrics["ma120"] = basket.rolling(120, min_periods=60).mean()
    metrics["breadth_ma60"] = (p > p.rolling(60, min_periods=30).mean()).sum(axis=1) / valid
    metrics["drawdown"] = basket / basket.cummax() - 1
    metrics["return_20d"] = basket.pct_change(20, fill_method=None)
    metrics["return_60d"] = basket.pct_change(60, fill_method=None)
    metrics["return_120d"] = basket.pct_change(120, fill_method=None)
    metrics["pb_percentile_3y"] = metrics.pb_median.rolling(756, min_periods=252).apply(lambda x: percentile_rank(x, x.iloc[-1]), raw=False)
    metrics["pe_percentile_3y"] = metrics.pe_positive_median.rolling(756, min_periods=252).apply(lambda x: percentile_rank(x, x.iloc[-1]), raw=False)
    metrics = metrics.dropna(subset=["basket"])
    return metrics, p, pe, pb, profit


def decompose(pe, p, start, end):
    out = []
    for sym in p.columns:
        p0, p1 = p.loc[start, sym], p.loc[end, sym]
        e0, e1 = pe.loc[start, sym], pe.loc[end, sym]
        if not all(pd.notna(x) and x > 0 for x in [p0, p1, e0, e1]):
            out.append({"symbol": sym, "status": "亏损或数据不足，PE分解不适用"})
            continue
        lr, le = np.log(p1 / p0), np.log(e1 / e0)
        lp = lr - le
        out.append({"symbol": sym, "price_return": float(np.exp(lr) - 1), "eps_return": float(np.exp(le) - 1),
                    "multiple_return": float(np.exp(lp) - 1), "pe_start": float(e0), "pe_end": float(e1)})
    return out


def research_summary(group, key, m, p, pe):
    if key == "solar":
        start, top, bottom = "2019-12-31", "2021-08-30", "2025-04-09"
        middle = "2022-12-30"
    else:
        start, top, bottom = "2024-09-13", "2026-06-25", "2026-11-23"
        middle = bottom
    def point(d):
        return m.loc[:d].iloc[-1]
    a, b, c = point(start), point(top), point(bottom)
    latest = m.iloc[-1]
    windows = {
        "main_wave": decompose(pe, p, a.name, b.name),
        "first_kill": decompose(pe, p, b.name, middle),
        "full_kill": decompose(pe, p, b.name, c.name),
        "latest": decompose(pe, p, b.name, latest.name),
    }
    stages = []
    stage_defs = [("主升浪", a, b), ("主升后至2022末", b, point(middle)),
                  ("2022末至本轮低点", point(middle), c), ("低点至最新", c, latest)] if key == "solar" else [
                      ("主升浪", a, b), ("主升后至本轮低点", b, c), ("低点至最新", c, latest)]
    for label, x, y in stage_defs:
        stages.append({"stage": label, "start": x.name, "end": y.name,
                       "basket_return": float(y.basket / x.basket - 1),
                       "benchmark_return": pct_change(x.benchmark, y.benchmark),
                       "etf_return": pct_change(x.etf, y.etf),
                       "net_profit_change": pct_change(x.net_profit, y.net_profit),
                       "pb_start": x.pb_median, "pb_end": y.pb_median,
                       "pe_start": x.pe_positive_median, "pe_end": y.pe_positive_median,
                       "max_drawdown": max_drawdown(m.loc[x.name:y.name, "basket"])})
    return {"start": a.name, "top": b.name, "low": c.name, "stages": stages,
            "decomposition": windows, "latest_date": latest.name,
            "benchmark_peak_to_latest": pct_change(m.loc[:top, "benchmark"].max(), latest.benchmark)}


def heat_history(m):
    valid = m.dropna(subset=["pb_percentile_3y", "return_60d", "return_120d", "breadth_ma60"]).copy()
    valid["heat"] = (np.clip((valid.pb_percentile_3y - 45) / 45, 0, 1) * 40
                     + np.clip(valid.return_60d / 0.6, 0, 1) * 25
                     + np.clip(valid.return_120d / 1.2, 0, 1) * 20
                     + np.clip((valid.breadth_ma60 - 0.5) / 0.5, 0, 1) * 15)
    for horizon in (20, 60):
        valid[f"forward_max_dd_{horizon}d"] = valid.basket.iloc[::-1].rolling(horizon, min_periods=1).min().iloc[::-1] / valid.basket - 1
    return valid


def build_public(m, valid):
    latest = m.iloc[-1]
    heat = float(valid.heat.iloc[-1])
    growth = latest.profit_growth_1y
    if pd.notna(growth) and growth < -0.1 and latest.drawdown < -0.15:
        phase, label = "double_kill", "戴维斯双杀确认"
    elif heat >= 60:
        phase, label = "overheat", "过热警戒"
    elif latest.drawdown < -0.2:
        phase, label = "deep_pullback", "深调观察"
    elif heat < 35:
        phase, label = "cooling", "降温/筑底观察"
    else:
        phase, label = "neutral", "中性观察"
    days = ["date", "basket", "benchmark", "etf", "pe_positive_median", "pb_median", "net_profit", "profit_growth_1y",
            "drawdown", "return_20d", "return_60d", "return_120d", "breadth_ma60", "pb_percentile_3y", "pe_percentile_3y", "heat"]
    history = m.reindex(columns=[c for c in days if c != "date"]).reset_index()
    history = history.astype(object).where(pd.notna(history), None)
    return {"latest": {k: (None if pd.isna(latest.get(k)) else (float(latest[k]) if isinstance(latest.get(k), (int, float, np.number)) else latest[k])) for k in days if k != "date"},
            "latest_date": m.index[-1],
            "phase": phase, "phase_label": label, "heat_score": heat,
            "history": history.to_dict(orient="records"),
            "quality": {"valuation_coverage": float(latest.valuation_coverage),
                        "valuation_coverage_positive_pe": float(latest.pe_coverage),
                        "note": "固定当前成分池，存在幸存者偏差；负PE不进入PE中位数，但计入隐含净利润。"}}


def main():
    cfg = json.loads((ROOT / "config/universe.json").read_text(encoding="utf-8"))
    prices = pd.read_csv(DATA / "prices.csv", dtype={"symbol": str})
    values = pd.read_csv(DATA / "valuations.csv", dtype={"symbol": str})
    prices = prices[prices.close.gt(0)].copy()
    values = values[values.raw_close.gt(0)].copy()
    output = {"generated_at": pd.Timestamp.now(tz="Asia/Shanghai").isoformat(), "groups": {}}
    for key, group in cfg.items():
        m, p, pe, pb, profit = build_group(group, key, prices, values)
        if m.empty:
            print("EMPTY", key)
            continue
        valid = heat_history(m)
        output["groups"][key] = {"config": group, **build_public(m, valid), "research": research_summary(group, key, m, p, pe)}
        buckets = {"hot": valid[valid.heat >= 60], "normal": valid[valid.heat < 40]}
        output["groups"][key]["validation"] = {k: {"n": len(d), "median_forward_max_dd_60d": float(d.forward_max_dd_60d.median()),
                                                          "loss_rate_60d": float((d.forward_max_dd_60d < -0.15).mean())} for k, d in buckets.items()}
        m.to_csv(DATA / f"{key}_metrics.csv")
    (DATA / "analysis.json").write_text(json.dumps(output, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
    for key, g in output["groups"].items():
        print(key, g["latest_date"], g["phase_label"], round(g["heat_score"], 1))
        print(json.dumps(g["research"]["stages"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
