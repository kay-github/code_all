from __future__ import annotations
import argparse
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd
import requests

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
UA = {"User-Agent": "Mozilla/5.0", "Referer": "https://quote.eastmoney.com/"}
KLINE = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
VALUE = "https://datacenter-web.eastmoney.com/api/data/v1/get"


def get_json(url, params, retries=10):
    last = None
    for i in range(retries):
        try:
            r = requests.get(url, params=params, headers=UA, timeout=30)
            r.raise_for_status()
            j = r.json()
            if j.get("rc") == 102:
                time.sleep(5 + i * 2)
                raise ValueError("rate limited rc=102")
            if j.get("rc") not in (0, None) or ("klines" not in r.text and "result" not in r.text):
                raise ValueError(f"invalid response rc={j.get('rc')}")
            return j
        except Exception as exc:
            last = exc
            time.sleep(0.25 + i * 2)
    raise RuntimeError(f"{url} failed: {last}")


def fetch_prices(symbol, start="2018-01-01"):
    code = symbol[-6:]
    market = "2" if symbol.startswith("2") else "1" if symbol.startswith("sh") or code.startswith("5") else "0"
    try:
        j = get_json(KLINE, {
            "secid": f"{market}.{code}", "klt": 101, "fqt": 1, "lmt": 100000,
            "beg": start.replace("-", ""),
            "end": pd.Timestamp.now(tz="Asia/Shanghai").strftime("%Y%m%d"),
            "fields1": "f1,f2,f3,f4,f5,f6",
            "fields2": "f51,f52,f53,f54,f55,f56,f57",
        }, retries=4)
        lines = ((j.get("data") or {}).get("klines") or [])
        if lines:
            frame = pd.DataFrame([x.split(",") for x in lines], columns=["date", "open", "close", "high", "low", "volume", "amount"])
            frame[["open", "close", "high", "low", "volume", "amount"]] = frame[["open", "close", "high", "low", "volume", "amount"]].astype(float)
            frame["symbol"] = symbol
            return frame[["symbol", "date", "open", "close", "high", "low", "volume"]]
    except RuntimeError:
        if not symbol.startswith(("sh", "sz")):
            raise
    import akshare as ak
    frame = ak.stock_zh_a_daily(symbol=symbol, adjust="qfq")
    frame["date"] = pd.to_datetime(frame["date"]).dt.strftime("%Y-%m-%d")
    frame = frame[frame.date >= start].copy()
    frame["symbol"] = symbol
    return frame[["symbol", "date", "open", "close", "high", "low", "volume"]]


def fetch_values(symbol, min_date="2018-01-01"):
    short = symbol[-6:]
    frames = []
    for page in range(1, 30):
        j = get_json(VALUE, {
            "reportName": "RPT_VALUEANALYSIS_DET", "columns": "ALL",
            "filter": f'(SECURITY_CODE="{short}")', "pageSize": 1000,
            "pageNumber": page, "sortColumns": "TRADE_DATE", "sortTypes": "-1",
        })
        result = j.get("result") or {}
        rows = result.get("data") or []
        if not rows:
            break
        for r in rows:
            frames.append([symbol, r["TRADE_DATE"][:10], r.get("CLOSE_PRICE"), r.get("TOTAL_MARKET_CAP"),
                           r.get("PE_TTM"), r.get("PB_MRQ"), r.get("PS_TTM")])
        if len(rows) < 1000 or rows[-1]["TRADE_DATE"][:10] < min_date:
            break
    return pd.DataFrame(frames, columns=["symbol", "date", "raw_close", "market_cap", "pe_ttm", "pb", "ps_ttm"])


def fetch_one(symbol, start, full):
    raw_p = DATA / f"raw_{symbol}_prices.csv"
    raw_v = DATA / f"raw_{symbol}_values.csv"
    cached_p = pd.read_csv(raw_p) if raw_p.exists() else pd.DataFrame()
    cached_v = pd.read_csv(raw_v) if raw_v.exists() else pd.DataFrame()
    if full and not cached_p.empty and not cached_v.empty:
        return cached_p, cached_v
    print("fetch", symbol, flush=True)
    if full and not cached_p.empty:
        p = cached_p
    else:
        p = fetch_prices(symbol, start)
        if not p.empty:
            p.to_csv(raw_p, index=False)
    if full and not cached_v.empty:
        return p, cached_v
    if full:
        v = fetch_values(symbol)
        if not v.empty:
            v.to_csv(DATA / f"raw_{symbol}_values.csv", index=False)
        return p, v
    v = fetch_values(symbol, (pd.Timestamp.today() - pd.Timedelta(days=90)).strftime("%Y-%m-%d"))
    return p, v


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true")
    args = ap.parse_args()
    cfg = json.loads((ROOT / "config/universe.json").read_text(encoding="utf-8"))
    symbols = []
    for group in cfg.values():
        symbols.append(group["benchmark"]["symbol"])
        symbols.append(group["etf"]["symbol"])
        symbols.extend(x[0] for x in group["members"])
    symbols = list(dict.fromkeys(symbols))
    start = "2018-01-01" if args.full else "2025-01-01"
    with ThreadPoolExecutor(max_workers=1) as pool:
        futures = {pool.submit(fetch_one, s, start, args.full): s for s in symbols}
        results = []
        for future in futures:
            try:
                results.append(future.result())
            except Exception as exc:
                print("FAILED", futures[future], exc, flush=True)
                results.append((pd.DataFrame(), pd.DataFrame()))
            results[-1][0]["symbol"] = futures[future]
            results[-1][1]["symbol"] = futures[future]
    all_p = pd.concat([x[0] for x in results if not x[0].empty], ignore_index=True)
    path = DATA / "prices.csv"
    if path.exists() and not args.full:
        old = pd.read_csv(path)
        all_p = pd.concat([old, all_p], ignore_index=True)
    invalid_prices = int((all_p.close <= 0).sum())
    all_p = all_p[all_p.close.gt(0)].drop_duplicates(["symbol", "date"], keep="last").sort_values(["symbol", "date"])
    all_p.to_csv(path, index=False)
    vals = []
    val_path = DATA / "valuations.csv"
    for _, v in results:
        if not v.empty:
            vals.append(v)
    all_v = pd.concat(vals, ignore_index=True) if vals else pd.DataFrame(columns=["symbol", "date", "raw_close", "market_cap", "pe_ttm", "pb", "ps_ttm"])
    if val_path.exists() and not args.full:
        all_v = pd.concat([pd.read_csv(val_path), all_v], ignore_index=True)
    all_v = all_v[all_v.raw_close.gt(0)].drop_duplicates(["symbol", "date"], keep="last").sort_values(["symbol", "date"])
    all_v.to_csv(val_path, index=False)
    (DATA / "fetch_meta.json").write_text(json.dumps({
        "fetched_at": pd.Timestamp.now(tz="Asia/Shanghai").isoformat(),
        "source": "Eastmoney public quote endpoints", "symbols": len(symbols),
        "price_rows": len(all_p), "valuation_rows": len(all_v),
        "invalid_nonpositive_price_rows_removed": invalid_prices,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(all_p.groupby("symbol").agg(n=("date", "size"), first=("date", "min"), last=("date", "max")).to_string())


if __name__ == "__main__":
    main()
