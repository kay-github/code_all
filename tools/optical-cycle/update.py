"""Build the daily optical watch snapshot and publish threshold-change alerts."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from html import escape
import json
import os
from pathlib import Path
import sys
from zoneinfo import ZoneInfo

import requests

from sources import BUYERS, LEADERS, cash_capex, disclosures, finance, prices, ratio

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
CODES = tuple(LEADERS)
BENCH = "sz399006"
SITE = "https://1.688680.xyz/tools/optical-cycle/"
LABELS = ("未达阈值", "黄色 · 估值或个股压力", "橙色 · 多项压力", "红色 · 产业信号共振")
EVIDENCE = ROOT / "evidence.json"


def today():
    return datetime.now(ZoneInfo("Asia/Shanghai")).date()


def atomic_json(path, value):
    text = json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return
    temporary = path.with_suffix(".tmp")
    temporary.write_text(text, encoding="utf-8")
    temporary.replace(path)


def load_json(path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def latest_peak(points):
    return max(points, key=lambda day: (points[day], day))


def common_basket(bars):
    dates = sorted(set.intersection(*(set(series) for series in bars)))
    if not dates:
        raise ValueError("no shared trading dates")
    # Equal weight at first common close, buy and hold thereafter.
    return {day: sum(series[day] / series[dates[0]] for series in bars) * 100 / len(bars) for day in dates}


def market_data(securities, as_of):
    bench = securities[BENCH][0]
    values = [securities[f"sz{code}"][0] for code in CODES]
    basket = common_basket([*values, bench])
    dates = list(basket)
    latest = dates[-1]
    if latest != max(bench) or any(max(series) != latest for series in values) or len(dates) < 125:
        raise ValueError("different or insufficient close dates")
    if date.fromisoformat(as_of) - date.fromisoformat(latest) > timedelta(days=7):
        raise ValueError("stale close dates")
    # Rebalance to equal member weights 120 sessions before the snapshot.
    basket = common_basket([{day: series[day] for day in dates[-125:]} for series in values])
    dates = list(basket)
    lookback = dates[-120:]
    peak = latest_peak({day: basket[day] for day in lookback})
    breadth = sum(series[latest] < sum(series[day] for day in dates[-60:]) / 60 for series in values)
    relative = ratio(basket[latest] / bench[latest], basket[dates[-21]] / bench[dates[-21]])
    dd = ratio(basket[latest], basket[peak])
    recent_dd = [ratio(basket[day], max(basket[old] for old in dates[:i + 1]))
                 for i, day in enumerate(dates) if i >= len(dates) - 5]
    members = []
    for code, series in zip(CODES, values):
        hi = latest_peak({day: series[day] for day in lookback})
        members.append({"name": LEADERS[code][0], "drawdown": ratio(series[latest], series[hi]),
                        "dayReturn": ratio(series[latest], series[dates[-2]])})
    return {"date": latest, "members": members, "peakDate": peak, "drawdown": dd,
            "dayReturn": ratio(basket[latest], basket[dates[-2]]), "relative20": relative,
            "benchmarkDay": ratio(bench[latest], bench[dates[-2]]), "belowMA60": breadth,
            "marketWeak": dd <= -15 and relative <= -8 and breadth >= 2,
            "persistentWeak": max(recent_dd) <= -15 and relative <= -8 and breadth >= 2,
            "source": " / ".join(sorted({row[1] for row in securities.values()}))}


def at_most(value, limit):
    return value is not None and value <= limit


def at_least(value, limit):
    return value is not None and value >= limit


def financial_flags(row):
    earnings = (at_most(row["profitYoY"], -15) and at_most(row["priorProfitYoY"], -15)
                or at_most(row["profitYoY"], -25) and at_most(row["marginYoY"], -3)
                or at_most(row["marginYoY"], -3) and at_most(row["priorMarginYoY"], -3)
                and (at_most(row["profitQoQ"], -10) or at_most(row["profitYoY"], 0)))
    weak_cash = at_most(row["cashConversion"], 50) or at_most(row["cashConversionYoY"], -20)
    cash = (at_least(row["inventoryDaysYoY"], 20) or at_least(row["receivableDaysYoY"], 15)) and weak_cash
    return earnings, cash


def current_evidence(events, as_of):
    cutoff = date.fromisoformat(as_of) - timedelta(days=100)
    return [event for event in events if cutoff <= date.fromisoformat(event["date"]) <= date.fromisoformat(as_of)]


def signal(market, financials, buyers, events):
    earnings, cash, buyer_cuts = [], [], []
    for row in financials:
        a, b = financial_flags(row)
        if a:
            earnings.append(row["name"])
        if b:
            cash.append(row["name"])
    for row in buyers:
        if at_most(row["capexYoY"], -10) and at_most(row["priorCapexYoY"], -10):
            buyer_cuts.append(row["name"])
    negative = [row for row in events if row["kind"] in {"order_cut", "same_spec_price_cut", "capex_guidance_cut"}]
    verified = len({row["issuer"] for row in negative}) >= 2
    hard_supply = any(row["kind"] in {"order_cut", "same_spec_price_cut"} for row in negative)
    pressure = len(set(earnings + cash))
    reasons = []
    if market["marketWeak"]:
        reasons.append("三股回撤、相对创业板走弱、均线破位同时达到阈值")
    if earnings:
        reasons.append("财报盈利或毛利率承压 · " + "、".join(earnings))
    if cash:
        reasons.append("库存或应收周转变慢且回款承压 · " + "、".join(cash))
    if buyer_cuts:
        reasons.append("现金资本开支连续两季同比下降至少 10% · " + "、".join(buyer_cuts))
    if negative:
        reasons.append("已核证的官方负向披露 · " + "、".join(sorted({row["issuer"] for row in negative})))
    level = 0
    if market["marketWeak"] or pressure or buyer_cuts or negative:
        level = 1
    if pressure >= 2 or len(buyer_cuts) >= 2 or verified or (market["marketWeak"] and pressure):
        level = 2
    if len(earnings) >= 2 and (len(buyer_cuts) >= 2 or (verified and hard_supply)):
        level = 3
    elif verified and hard_supply and pressure >= 2 and market["persistentWeak"]:
        level = 3
    return level, reasons


def latest_fresh(rows, as_of, maximum_age):
    deadline = (date.fromisoformat(as_of) - timedelta(days=maximum_age)).isoformat()
    return [row for row in rows if row["period"] >= deadline and row["announced"] <= as_of]


def build(as_of, destination, price_end=None):
    old = load_json(destination, {})
    evidence = current_evidence(load_json(EVIDENCE, []), as_of)
    price_end = price_end or as_of
    start = (date.fromisoformat(price_end) - timedelta(days=275)).isoformat()
    tasks = {}
    with ThreadPoolExecutor(max_workers=8) as executor:
        for symbol in (*(f"sz{code}" for code in CODES), BENCH):
            tasks[("price", symbol)] = executor.submit(prices, symbol, start, price_end, 125)
        for code in CODES:
            tasks[("finance", code)] = executor.submit(finance, code, as_of)
            tasks[("disclosures", code)] = executor.submit(disclosures, code, as_of)
        for name, cik in BUYERS.items():
            tasks[("capex", name)] = executor.submit(cash_capex, name, cik, as_of)
        groups = {key: {} for key, _ in tasks}
        failed = []
        for (kind, name), future in tasks.items():
            try:
                groups[kind][name] = future.result()
            except (requests.RequestException, KeyError, TypeError, ValueError) as exc:
                print(f"{kind}/{name}: {type(exc).__name__}", file=sys.stderr)
                failed.append(f"{kind}/{name}")
    observed_market = None
    try:
        observed_market = market_data(groups["price"], as_of)
    except (KeyError, ValueError) as exc:
        print(f"market: {exc}", file=sys.stderr)
        failed.append("market/session")
    # Keep the last complete figures visible while gaps disable a new alert.
    market = observed_market or old.get("market")
    retrieved_finance = latest_fresh(list(groups["finance"].values()), as_of, 155)
    retrieved_buyers = latest_fresh(list(groups["capex"].values()), as_of, 155)
    financials = {row["name"]: {**row, "carried": True} for row in old.get("financials", [])}
    financials.update({row["name"]: row for row in retrieved_finance})
    buyers = {row["name"]: {**row, "carried": True} for row in old.get("buyers", [])}
    buyers.update({row["name"]: row for row in retrieved_buyers})
    members_with_data = min(len(retrieved_finance), sum(row["profitYoY"] is not None and row["marginYoY"] is not None
                                                       and row["cashConversion"] is not None for row in retrieved_finance))
    buyers_with_data = sum(row["capexYoY"] is not None and row["priorCapexYoY"] is not None for row in retrieved_buyers)
    coverage_ok = bool(observed_market and members_with_data >= 2 and buyers_with_data >= 2)
    # Same-session data can still arrive after a holiday or after the market close.
    level, reasons = signal(market, retrieved_finance, retrieved_buyers, evidence) if coverage_ok else (None, [])
    disclosure_items = {item["source"]: item for item in old.get("disclosures", [])}
    disclosure_items.update({item["source"]: item for row in groups["disclosures"].values() for item in row["items"]})
    cutoff = (date.fromisoformat(as_of) - timedelta(days=35)).isoformat()
    snapshot = {"asOf": as_of, "market": market, "coverageOk": coverage_ok, "gaps": failed,
                "freshFinance": members_with_data, "freshBuyers": buyers_with_data,
                "level": level, "label": LABELS[level] if level is not None else "数据不足 · 暂停判断",
                "reasons": reasons, "financials": list(financials.values()), "buyers": list(buyers.values()),
                "evidence": list(reversed(evidence)),
                "disclosures": sorted((item for item in disclosure_items.values() if cutoff <= item["date"] <= as_of),
                                      key=lambda item: item["date"], reverse=True)[:18]}
    atomic_json(destination, snapshot)
    return snapshot


def send_alert(snapshot, state_path, dry_run=False):
    level = snapshot["level"]
    if level is None:
        print("Alert skipped: incomplete data.")
        return
    old = load_json(state_path, {})
    previous = old.get("level", 1)
    day = snapshot["market"]["date"]
    if level == previous:
        return
    # Avoid lowering the baseline on a partial source refresh.
    if level < previous and (snapshot["freshFinance"] < len(CODES) or snapshot["freshBuyers"] < len(BUYERS)):
        return
    alert = level >= 2 and level > previous
    title = f"光通信周期观察 · {LABELS[level]}"
    if dry_run:
        if alert:
            print(f"[dry-run] {title} ({day})")
        return
    if alert:
        secret = os.environ.get("MONITOR_SECRET")
        if not secret:
            raise RuntimeError("MONITOR_SECRET missing")
        reasons = "".join(f"<li>{escape(reason)}</li>" for reason in snapshot["reasons"])
        content = f'<p>行情 {day}｜研究更新 {snapshot["asOf"]}</p><ul>{reasons}</ul><p><a href="{SITE}">查看财报、公告与走势</a></p>'
        response = requests.post("https://1.688680.xyz/api/top-radar?action=notify",
                                 headers={"Authorization": f"Bearer {secret}"},
                                 json={"title": title, "content": content}, timeout=18)
        if not response.ok or not response.json().get("ok"):
            raise RuntimeError(f"notification endpoint returned HTTP {response.status_code}")
        print("PushPlus accepted the alert.")
    atomic_json(state_path, {"level": level, "date": day})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", type=date.fromisoformat)
    parser.add_argument("--destination", type=Path, default=DATA / "latest.json")
    parser.add_argument("--notify", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.as_of and args.notify and not args.dry_run:
        parser.error("historical snapshots cannot send notifications")
    if args.notify:
        snapshot = load_json(args.destination, {})
        if snapshot.get("asOf") != today().isoformat() and not args.dry_run:
            parser.error("refusing to notify from a snapshot that was not collected today")
        send_alert(snapshot, DATA / "alert-state.json", args.dry_run)
        return
    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    as_of = args.as_of or now.date()
    price_end = as_of - timedelta(days=1) if not args.as_of and now.hour < 15 else as_of
    snapshot = build(as_of.isoformat(), args.destination, price_end.isoformat())
    print(f'{snapshot["asOf"]} {snapshot["label"]}')
    if not snapshot["coverageOk"]:
        sys.exit(2)


if __name__ == "__main__":
    main()
