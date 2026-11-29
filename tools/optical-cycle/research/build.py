"""Build the fixed, publication-dated industry comparison snapshot."""
from bisect import bisect_left, bisect_right
from concurrent.futures import ThreadPoolExecutor
from io import StringIO
from pathlib import Path
import csv
import json
import sys

import requests

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from sources import EASTMONEY, em_prices, public_json, ratio
from update import DATA, atomic_json

PV_START = "2020-12-21"
PV_END = "2024-12-31"
OPT_START = "2025-01-02"
MARKET_DATE = "2026-11-27"
RESEARCH_DATE = "2026-11-29"
HORIZONS = (5, 10, 20, 60)
ECB_RATES = "https://data-api.ecb.europa.eu/service/data/EXR/D.CNY+HKD.EUR.SP00.A"
H_ISSUANCE = (("2026-07-30", 54_500_000), ("2026-08-31", 62_675_000))
STOCK = {"pv": "601012", "optical": "300308"}
ANCHORS = {
    "601012": {
        "2021-11-01": "光伏牛市后期估值高点",
        "2022-04-26": "2022 年春季回撤低点附近",
        "2022-08-18": "光伏指数夏季反弹高点",
        "2023-08-07": "2023 年半年报快报后",
        "2023-12-29": "价格与利润下行确认后",
        "2024-12-31": "光伏亏损期",
    },
    "300308": {
        "2025-12-31": "2025 年末",
        "2026-06-22": "中际旭创本轮收盘高点",
        "2026-11-20": "通信设备指数的阶段低点",
        "2026-11-27": "本次研究末日",
    },
}


def phase(points, name, group, peak_open, peak_close, low_through, provisional=False):
    days = sorted(points)
    high = max((key for key in days if peak_open <= key <= peak_close), key=points.get)
    low = min((key for key in days if high <= key <= low_through), key=points.get)
    position = days.index(low)
    peak_level, low_level = points[high], points[low]

    def observation(index):
        if index >= len(days):
            return None
        day = days[index]
        value = points[day]
        return {"date": day, "return": ratio(value, low_level),
                "distance": ratio(value, peak_level),
                "recovered": round((value - low_level) / (peak_level - low_level) * 100, 2)
                if peak_level > low_level else None}

    return {
        "name": name, "group": group, "peak": high, "low": low,
        "peakOpen": peak_open, "peakClose": peak_close, "lowThrough": low_through,
        "peakLevel": peak_level, "lowLevel": low_level, "drawdown": ratio(low_level, peak_level),
        "elapsed": len(days) - 1 - position, "latest": observation(len(days) - 1) if provisional else None,
        "provisional": provisional,
        "windows": {str(n): observation(position + n) for n in HORIZONS},
    }


def quotes(code, first, last):
    output = {}
    for page in range(1, 12):
        response = public_json(EASTMONEY, params={
            "reportName": "RPT_VALUEANALYSIS_DET",
            "columns": "TRADE_DATE,CLOSE_PRICE,TOTAL_SHARES",
            "filter": f'(SECURITY_CODE="{code}")', "pageNumber": page, "pageSize": 500,
            "sortColumns": "TRADE_DATE", "sortTypes": -1,
        })["result"]
        rows = response["data"]
        for row in rows:
            day = row["TRADE_DATE"][:10]
            if first <= day <= last and row["CLOSE_PRICE"] and row["TOTAL_SHARES"]:
                output[day] = (float(row["CLOSE_PRICE"]), int(row["TOTAL_SHARES"]))
        if rows[-1]["TRADE_DATE"][:10] <= first or page == response["pages"]:
            break
    if not output:
        raise ValueError(f"no historical valuation quotes for {code}")
    return dict(sorted(output.items()))


def fx_rates(cutoff):
    response = requests.get(ECB_RATES, params={"startPeriod": "2026-07-30", "endPeriod": cutoff,
                                               "format": "csvdata"}, timeout=25)
    response.raise_for_status()
    series = {"CNY": {}, "HKD": {}}
    for row in csv.DictReader(StringIO(response.text)):
        if row["CURRENCY"] in series:
            series[row["CURRENCY"]][row["TIME_PERIOD"]] = float(row["OBS_VALUE"])
    cny, hkd = series["CNY"], series["HKD"]
    return {day: cny[day] / hkd[day] for day in cny.keys() & hkd.keys()}


def known_earnings(records, trade_date):
    return next((row for row in reversed(records) if row["date"] < trade_date), None)


def value_at(code, day, row, earnings, hong_kong, fx):
    a_close, total_shares = row
    report = known_earnings(earnings[code], day)
    ttm = None
    if report:
        last_fy, *ytd = report["inputs"]
        ttm = last_fy + (ytd[0] - ytd[1] if ytd else 0)
    n_h = next((count for effective, count in reversed(H_ISSUANCE) if day >= effective), 0) if code == "300308" else 0
    n_a = total_shares - n_h
    if not n_a > 0:
        raise ValueError(f"invalid shares on {code} {day}")
    h_close, rate = hong_kong.get(day), fx.get(day)
    if n_h == 0:
        cap = a_close * n_a / 1e8
    elif h_close and rate:
        cap = (a_close * n_a + h_close * rate * n_h) / 1e8
    else:
        cap = None
    return {"date": day, "aClose": a_close, "aShares": n_a, "hClose": h_close if n_h else None,
            "hShares": n_h, "cnyPerHkd": round(rate, 6) if rate and n_h else None,
            "marketCap": round(cap, 2) if cap is not None else None,
            "ttm": round(ttm, 2) if ttm is not None else None,
            "pe": round(cap / ttm, 2) if cap is not None and ttm is not None and ttm > 0 else None,
            "financialDate": report["date"] if report else None,
            "financialPeriod": report["period"] if report else None,
            "financialSource": report["source"] if report else None}


def surrounding(days, published):
    earlier = bisect_left(days, published) - 1
    later = bisect_right(days, published)
    return (days[earlier] if earlier >= 0 else None, days[later] if later < len(days) else None)


def event_values(event, series, values):
    group, published = event["group"], event["date"]
    index, company = series[group], values[STOCK[group]]
    before, after = surrounding(sorted(index), published)
    return {**event, "indexBefore": before, "indexAfter": after,
            "indexReturn": ratio(index[after], index[before]) if before and after else None,
            "before": company.get(before), "after": company.get(after)}


def build():
    cutoff = MARKET_DATE
    facts = json.loads((HERE / "disclosures.json").read_text(encoding="utf-8"))
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = {
            "pv": pool.submit(em_prices, "2.931151", PV_START, PV_END),
            "optical": pool.submit(em_prices, "2.931160", OPT_START, cutoff),
            "601012": pool.submit(quotes, "601012", "2021-10-25", PV_END),
            "300308": pool.submit(quotes, "300308", "2025-12-28", cutoff),
            "hk": pool.submit(em_prices, "116.03308", "2026-07-30", cutoff),
            "fx": pool.submit(fx_rates, cutoff),
        }
        raw = {key: job.result() for key, job in jobs.items()}
    if min(raw["pv"]) != PV_START or max(raw["pv"]) != PV_END or len(raw["pv"]) < 950:
        raise ValueError("incomplete PV index window")
    if min(raw["optical"]) != OPT_START or max(raw["optical"]) != cutoff:
        raise ValueError("optical index has no close on the requested cutoff")
    series = {key: raw[key] for key in ("pv", "optical")}
    phases = {
        "pv2021": phase(series["pv"], "光伏 · 2021 年初", "pv", "2021-01-01", "2021-02-28", "2021-05-01"),
        "pv2022": phase(series["pv"], "光伏 · 2022 年春", "pv", "2021-08-01", "2021-12-31", "2022-04-29"),
        "optical": phase(series["optical"], "通信设备 · 本轮", "optical", "2026-05-01", "2026-10-12",
                         cutoff, provisional=True),
    }
    values = {code: {d: value_at(code, d, row, facts["earnings"], raw["hk"], raw["fx"])
                     for d, row in raw[code].items()} for code in STOCK.values()}
    if values["300308"].get(cutoff, {}).get("pe") is None:
        raise ValueError("cutoff lacks a synchronized A/H close, exchange rate or earnings")
    if values["300308"]["2026-10-30"]["aShares"] != 1_115_234_641:
        raise ValueError("October share count disagrees with HKEX filing")
    selected = sorted((e for e in facts["events"] if e["date"] <= RESEARCH_DATE), key=lambda e: e["date"])
    events = [event_values(e, series, values) for e in selected]
    anchors = {code: [{**values[code][d], "label": label} for d, label in dates.items() if d in values[code]]
               for code, dates in ANCHORS.items()}
    return {"researchDate": RESEARCH_DATE, "comparisonDate": cutoff, "horizons": HORIZONS,
            "series": {key: list(points.items()) for key, points in series.items()},
            "phases": phases, "events": events, "valuations": anchors}


def main():
    payload = build()
    atomic_json(DATA / "phase-research.json", payload)
    for name, item in payload["phases"].items():
        print(name, item["peak"], item["low"], item["drawdown"], item["windows"])
    for code, rows in payload["valuations"].items():
        print(code, [(row["date"], row["marketCap"], row["ttm"], row["pe"]) for row in rows])


if __name__ == "__main__":
    main()
