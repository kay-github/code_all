"""Offline review. python tools/trend-signals/validate_wave.py CACHE [--download]"""
import argparse
import json
import statistics
from collections import defaultdict
from pathlib import Path

import main_wave_v2 as wave
import update

END = "2026-12-31"


def series(cache, code, download):
    path = cache / (code + ".json")
    if not path.exists() and download:
        cache.mkdir(exist_ok=True, parents=True)
        for host in ("push2his.eastmoney.com", "33.push2his.eastmoney.com", "tencent"):
            try:
                if host == "tencent":
                    rows = update.fetch_tx_kline(code, "20150101", end="20261231")
                else:
                    rows = update.fetch_em(code, "20150101", adjustment=1, end="20261231", host=host)
                if rows[-1]["date"] == END:
                    path.write_text(json.dumps([host, rows]))
                    break
            except (OSError, ValueError, RuntimeError, IndexError):
                continue
    source, rows = json.loads(path.read_text())
    if rows[-1]["date"] != END or sorted(set(x["date"] for x in rows)) != [x["date"] for x in rows]:
        raise ValueError(code)
    return source, rows


def swings(ds, bars, index):
    # Retrospective labels only. Require an 8% reversal to establish the peak.
    low = high = None
    rising = False
    for i, d in enumerate(ds):
        if d not in bars:
            low = high = None
            rising = False
            continue
        c = bars[d]["close"]
        if not rising:
            if low is None or c <= low[1]:
                low = (i, c)
            elif c >= low[1] * 1.08:
                high, rising = (i, c), True
        elif c >= high[1]:
            high = (i, c)
        elif c <= high[1] * .92:
            a, b = low[0], high[0]
            gain = high[1] / low[1] - 1
            if (10 <= b-a <= 85 and gain >= .25 and
                    gain - (index[ds[b]] / index[ds[a]] - 1) >= .10):
                yield a, b
            rising, low = False, (i, c)


def score(ds, i, bars, base):
    future = ds[i+1:i+41]
    if len(future) != 40 or any(d not in bars for d in future):
        return None
    p, q = bars[future[0]]["open"], base[future[0]]["open"]
    returns = [bars[d]["close"]/p-1 for d in future]
    excess = [r-(base[d]["close"]/q-1) for d, r in zip(future, returns)]
    hit = any(r >= .15 and excess[j] >= .10 and min(returns[:j+1]) > -.08 for j, r in enumerate(returns))
    return (ds[i], hit, returns[19], excess[19], min(returns) <= -.08)


def summarize(rows):
    n = len(rows)
    if not n:
        return dict(n=0)
    hits = sum(x[1] for x in rows)
    return dict(n=n, hits=hits, rate=round(hits/n, 5),
                median20=round(statistics.median(x[2] for x in rows), 5),
                excess20=round(statistics.mean(x[3] for x in rows), 5),
                loss8=round(statistics.mean(x[4] for x in rows), 5))


def run(cache, download):
    base = {b["date"]: b for b in update.read_csv(update.HIST+"/sh000300.csv") if b["date"] <= END}
    index = {d: b["close"] for d, b in base.items()}
    inputs, report = {}, {}
    for code in wave.ALL_ETFS:
        source, rows = series(cache, code, download)
        inputs[code] = (source, rows, wave.daily_features(rows, index))
    for name, start, end in (("development", "2018", "2023-12-31"), ("review", "2024", END)):
        ds = sorted(d for d in index if start <= d <= end)
        samples, detected, early = defaultdict(list), defaultdict(int), defaultdict(int)
        total = 0
        for code, (_, rows, f) in inputs.items():
            bars = {b["date"]: b for b in rows}
            def events(predicate):
                return set(wave.event_indices([bool(d in f and predicate(f[d])) for d in ds]))
            methods = {
                "previous": events(lambda v: wave._candidate(v, wave.WATCH_METHODS)) |
                            events(lambda v: wave._candidate(v, wave.CONFIRM_METHODS)),
                "emerging": events(wave.emerging),
                "breakout": events(lambda v: v["range20"] and v["not_stretched"]),
                "trend": events(lambda v: v["complete"] and v["trend"] and v["range20"] and v["not_stretched"]),
                "confirmed": events(wave.confirmed)
            }
            legs = [(a, b) for a, b in swings(ds, bars, index) if ds[a] in f]
            total += len(legs)
            for strategy, ids in methods.items():
                for i in sorted(ids):
                    outcome = score(ds, i, bars, base)
                    if outcome:
                        samples[strategy].append(outcome)
                for a, b in legs:
                    detected[strategy] += any(a <= i < b for i in ids)
                    early[strategy] += any(a <= i and (i-a)*3 <= b-a for i in ids)
        report[name] = {key: dict(**summarize(v), waves=total, detected=detected[key], early=early[key],
                                  annual={str(y): summarize([x for x in v if x[0][:4] == str(y)])
                                          for y in range(int(start), int(end[:4])+1)})
                        for key, v in samples.items()}
    report["inputs"] = {k: [src, rows[0]["date"], rows[-1]["date"], len(rows)]
                        for k, (src, rows, _) in inputs.items()}
    wave.write_json(update.DATA+"/main-wave-audit.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    run(args.cache, args.download)
