"""Rebuild the fixed comparison windows and as-traded valuation anchors."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import sys

from sources import LEADERS, EASTMONEY, em_prices, prices, public_json, ratio
from update import DATA, atomic_json, common_basket, latest_peak

PV_START = "2020-12-21"
PV_END = "2024-12-31"
OPT_START = "2022-12-30"
OPT_END = "2026-11-27"
VALUATION = {
    "601012": ["2020-03-23", "2021-11-01", "2022-04-26", "2022-07-01", "2022-08-17",
               "2022-12-30", "2023-08-03", "2023-08-07", "2023-08-21", "2023-10-31",
               "2023-12-29", "2024-04-30", "2024-12-31"],
    "300308": ["2022-12-30", "2023-06-20", "2024-12-31", "2025-04-07", "2025-12-31",
               "2026-06-22", "2026-09-28", "2026-09-29", "2026-10-12", "2026-11-17", "2026-11-23", "2026-11-26", "2026-11-27"],
}


def step_data(points, keep):
    dates = list(points)
    return [[d, round(points[d], 4)] for i, d in enumerate(dates)
            if i % 5 == 0 or d in keep or d == dates[-1]]


def valuations(code, dates):
    matches = {}
    earliest = min(dates)
    for page in range(1, 10):
        result = public_json(EASTMONEY, params={
            "reportName": "RPT_VALUEANALYSIS_DET", "columns": "TRADE_DATE,CLOSE_PRICE,PE_TTM,TOTAL_MARKET_CAP",
            "filter": f'(SECURITY_CODE="{code}")', "pageSize": 500, "pageNumber": page,
            "sortColumns": "TRADE_DATE", "sortTypes": -1,
        })["result"]
        rows = result["data"]
        for row in rows:
            day = row["TRADE_DATE"][:10]
            if day not in dates:
                continue
            pe = row["PE_TTM"]
            cap = row["TOTAL_MARKET_CAP"]
            matches[day] = {"close": row["CLOSE_PRICE"], "pe": round(pe, 2) if pe is not None and pe > 0 else None,
                            "marketCap": round(cap / 1e8, 2),
                            "profitTTM": round(cap / pe / 1e8, 2) if pe else None}
        if len(matches) == len(dates) or rows[-1]["TRADE_DATE"][:10] <= earliest or page >= result["pages"]:
            break
    return dict(sorted(matches.items()))


def best(points, first, last, high=True):
    window = {d: value for d, value in points.items() if first <= d <= last}
    return latest_peak(window) if high else min(window, key=window.get)


def marks(points, peak_period, trough_end, rebound_end=None):
    peak = best(points, *peak_period)
    trough = best(points, peak, trough_end, high=False)
    rebound = best(points, trough, rebound_end) if rebound_end else list(points)[-1]
    return {"peak": peak, "peakClose": points[peak], "trough": trough, "troughClose": points[trough],
            "rebound": rebound, "reboundClose": points[rebound],
            "drawdown": ratio(points[trough], points[peak]), "bounce": ratio(points[rebound], points[trough]),
            "distance": ratio(points[rebound], points[peak])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-valuations", action="store_true")
    args = parser.parse_args()
    with ThreadPoolExecutor(max_workers=10) as pool:
        p = pool.submit(em_prices, "2.931151", PV_START, PV_END)
        longi_early = pool.submit(prices, "sh601012", "2020-03-02", "2022-08-31", 540)
        longi_late = pool.submit(prices, "sh601012", "2022-08-01", PV_END, 550)
        symbols = ["sz" + code for code in LEADERS] + ["sz399006"]
        early = {s: pool.submit(prices, s, OPT_START, "2024-12-31", 455) for s in symbols}
        late = {s: pool.submit(prices, s, "2024-12-31", OPT_END, 435) for s in symbols}
        val = {} if args.no_valuations else {s: pool.submit(valuations, s, days) for s, days in VALUATION.items()}
        pv_index = p.result()
        longi = {**longi_early.result()[0], **longi_late.result()[0]}
        quotes = {}
        for symbol in symbols:
            first, first_source = early[symbol].result()
            second, second_source = late[symbol].result()
            joined = sorted(set(first) & set(second))
            if not joined:
                raise ValueError("no overlapping price anchors")
            # Rebase the previous segment when the sources or quote scales differ.
            scale = second[joined[-1]] / first[joined[-1]]
            quotes[symbol] = {**{day: v * scale for day, v in first.items()}, **second}
            print(f"{symbol}: {first_source} / {second_source}")
        raw_values = {code: item.result() for code, item in val.items()}
    if sorted(pv_index)[0] != PV_START or max(pv_index) != PV_END or len(pv_index) < 950:
        raise ValueError("incomplete benchmark history")
    if longi_early.result()[1] != longi_late.result()[1]:
        raise ValueError("Longi series requires matching adjusted quote sources")
    optics = common_basket([{d: v for d, v in quotes[s].items() if d >= "2025-04-07"} for s in symbols[:3]])
    optical_leaders = {s: marks(quotes[s], ("2026-06-01", "2026-10-12"), "2026-11-26")
                       for s in symbols[:3]}
    summary = {
        "pv": marks(pv_index, ("2021-09-01", "2021-12-31"), "2022-04-29", "2022-08-31"),
        "longi": marks(longi, ("2021-09-01", "2021-12-31"), "2022-04-29", "2022-08-31"),
        "pvFirstPullback": marks(pv_index, ("2021-01-01", "2021-02-28"), "2021-05-01", "2021-11-01"),
        "longiFirstPullback": marks(longi, ("2021-01-01", "2021-02-28"), "2021-05-01", "2021-11-01"),
        "optical": marks(optics, ("2026-06-01", "2026-10-12"), "2026-11-26"),
        "opticalAutumn": marks(optics, ("2026-09-01", "2026-10-12"), "2026-11-26"),
        "opticalLeaders": optical_leaders,
        "priorOptical": marks(optics, ("2025-08-01", "2025-12-31"), "2026-04-10", "2026-10-12"),
    }
    base_opt = summary["optical"]["peak"]
    if max(optics) != OPT_END:
        raise ValueError("stale optical history")
    anchors = {day for block in [summary["pv"], summary["longi"], summary["optical"],
                                *optical_leaders.values(), summary["priorOptical"], summary["opticalAutumn"],
                                summary["pvFirstPullback"], summary["longiFirstPullback"]]
               for name, day in block.items() if name in {"peak", "trough", "rebound"}}
    anchors.update(["2020-03-23", "2022-11-30", "2023-05-29", "2023-08-21", "2023-10-31", "2024-04-30",
                    "2025-04-07", "2025-12-31", "2026-09-30", "2026-11-13", "2026-11-16", "2026-11-26"])
    result = {"comparisonDate": OPT_END, "summary": summary, "valuation": raw_values,
              "series": {"pv": step_data(pv_index, anchors), "longi": step_data(longi, anchors),
                         "optical": step_data(optics, anchors | {base_opt}),
                         "benchmark": step_data(quotes["sz399006"], anchors),
                         **{s[2:]: step_data(quotes[s], anchors) for s in symbols[:3]}}}
    atomic_json(DATA / "history.json", result)
    for k, v in summary.items():
        print(k, v)
    for k, v in raw_values.items():
        print(k, v)


if __name__ == "__main__":
    main()
