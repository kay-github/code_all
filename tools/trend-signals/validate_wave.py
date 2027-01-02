"""Offline review. validate_wave.py CACHE --extra EXTRA --check-pool CHECK [--download]"""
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
    reason = ("hit" if hit else "loss10" if min(returns[:10]) <= -.08 else
              "loss40" if min(returns) <= -.08 else "below15" if max(returns) < .15 else "relative")
    return (ds[i], hit, returns[19], excess[19], min(returns) <= -.08, reason)


def summarize(rows):
    n = len(rows)
    if not n:
        return dict(n=0)
    hits = sum(x[1] for x in rows)
    misses = {reason: sum(row[5] == reason for row in rows)
              for reason in ("loss10", "loss40", "below15", "relative")}
    return dict(n=n, hits=hits, rate=round(hits/n, 5), misses=misses,
                median20=round(statistics.median(x[2] for x in rows), 5),
                excess20=round(statistics.mean(x[3] for x in rows), 5),
                loss8=round(statistics.mean(x[4] for x in rows), 5))


def evaluate(inputs, base, breadth, start, end, detailed=False):
    index = {d: b["close"] for d, b in base.items()}
    ds = sorted(d for d in index if start <= d <= end)
    samples, signals, delays = defaultdict(list), defaultdict(list), defaultdict(list)
    ledger = []
    for code, (_, rows, features) in inputs.items():
        bars = {b["date"]: b for b in rows}

        def events(predicate):
            return wave.event_indices([bool(d in features and predicate(features[d])) for d in ds])

        checks = wave.launch_quality(ds, features, breadth, rows, index)
        methods = {
            "qualified": [i for i, item in checks.items() if item["notify"]],
            "screened": [i for i, item in checks.items() if not item["notify"]],
            "wide": [i for i, item in checks.items() if item["notify"] and item["wide"]],
            "normal": [i for i, item in checks.items() if item["notify"] and not item["wide"]],
            "volume_gate": [i for i in checks if features[ds[i]]["volume_ratio"] >= 1.25],
            "breakout_gate": [i for i in checks if features[ds[i]]["range20"]],
            "emerging": events(wave.emerging),
            "confirmed": events(wave.confirmed),
            "speed": events(wave.acceleration),
            "launch": wave.launch_indices(ds, features, breadth),
        }
        if detailed:
            methods.update(
                previous=sorted(set(events(lambda f: wave._candidate(f, wave.WATCH_METHODS))) |
                                set(events(lambda f: wave._candidate(f, wave.CONFIRM_METHODS)))),
                breakout=events(lambda f: f["range20"] and f["not_stretched"]),
                trend=events(lambda f: f["complete"] and f["trend"] and f["range20"] and f["not_stretched"]),
            )
            for gain, excess in [(.035, .02), (.045, .02), (.04, .015), (.04, .025)]:
                methods[f"gain{gain}_excess{excess}"] = wave.launch_indices(ds, features, breadth, gain, excess)
        for strategy, ids in methods.items():
            for i in ids:
                signals[strategy].append(ds[i])
                outcome = score(ds, i, bars, base)
                if outcome:
                    samples[strategy].append(outcome)
        for a, b in swings(ds, bars, index):
            if ds[a] not in features:
                continue
            low = bars[ds[a]]["close"]
            leg = dict(code=code.split(".")[-1], name=wave.NAME_BY_CODE.get(code, code), low=ds[a], high=ds[b],
                       duration=b-a, gain=round(bars[ds[b]]["close"]/low-1, 5))
            for strategy, ids in methods.items():
                i = next((j for j in ids if a <= j < b), None)
                if i is not None:
                    elapsed = i-a
                    rise = bars[ds[i]]["close"]/low-1
                    delays[strategy].append((elapsed, elapsed*3 <= b-a, rise))
                    if strategy in ("launch", "confirmed", "qualified"):
                        leg[strategy] = dict(date=ds[i], delay=elapsed, rise=round(rise, 5),
                                             early=elapsed*3 <= b-a)
            if "launch" in leg and "qualified" not in leg:
                leg["reason"] = "相对强度未通过"
            if "launch" not in leg:
                candidates = [d for d in ds[a:b] if wave.acceleration(features.get(d))]
                leg["reason"] = ("启动条件处于冷却期" if any(wave.broad_rally(breadth.get(d)) for d in candidates)
                                 else "跟踪池未同步走强" if candidates else "涨幅、相对强度或过热过滤未通过")
            ledger.append(leg)
    summary = {}
    for key, values in samples.items():
        timing = delays[key]
        summary[key] = dict(**summarize(values), waves=len(ledger), detected=len(timing),
                            early=sum(t[1] for t in timing), first5=sum(t[0] <= 5 for t in timing),
                            median_delay=statistics.median(t[0] for t in timing) if timing else None,
                            median_rise=round(statistics.median(t[2] for t in timing), 5) if timing else None,
                            signals=len(signals[key]), days=len(set(signals[key])),
                            annual={str(y): summarize([r for r in values if r[0][:4] == str(y)])
                                    for y in range(int(start), int(end[:4])+1)})
    captured = [leg for leg in ledger if "launch" in leg]
    summary["comparison"] = dict(
        same=sum(leg.get("qualified") == leg["launch"] for leg in captured),
        later=sum("qualified" in leg and leg["qualified"]["delay"] > leg["launch"]["delay"] for leg in captured),
        lost=sum("qualified" not in leg for leg in captured),
        changes=[leg for leg in captured if leg.get("qualified") != leg["launch"]])
    return summary, sorted(ledger, key=lambda leg: leg["low"], reverse=True)


EXTRA = ["1.512170","1.512010","1.512760","1.512000","0.159995","1.515000","1.512580","1.512720","0.159869","0.159928","1.516160","1.515700","1.515170","1.512070","1.515230","1.515400","1.515980","1.515210","1.512710","1.515750","1.516510"]


CHECK = ["1.512100","1.512290","1.512560","1.515990","1.516010","1.516110","1.516150","1.516220","1.516290","1.516520","1.516800","1.516970","0.159611","0.159755","0.159766","0.159790","0.159801","0.159819","0.159851","0.159865","0.159870","0.159875","0.159883","0.159901","0.159915","0.159949","0.159967","0.159998"]


def run(cache, download, extra=None, check=None):
    base = {b["date"]: b for b in update.read_csv(update.HIST+"/sh000300.csv") if b["date"] <= END}
    index = {d: b["close"] for d, b in base.items()}

    def load(folder, codes):
        result = {}
        for code in codes:
            source, rows = series(folder, code, download)
            result[code] = (source, rows, wave.daily_features(rows, index))
        return result

    inputs = load(cache, wave.ALL_ETFS)
    breadth = wave.breadth_by_date({code: data[2] for code, data in inputs.items()})
    dev, _ = evaluate(inputs, base, breadth, "2018", "2023-12-31")
    review, ledger = evaluate(inputs, base, breadth, "2024", END, detailed=True)
    report = dict(model=wave.MODEL, development=dev, review=review, legs=ledger)
    if extra:
        # Keep the original reference pool even when testing other funds.
        other = load(extra, EXTRA)
        report["external"], _ = evaluate(other, base, breadth, "2024", END)
        inputs.update(other)
    if check:
        fresh = load(check, CHECK)
        report["check"], _ = evaluate(fresh, base, breadth, "2024", END)
        inputs.update(fresh)
    report["inputs"] = {k: [src, rows[0]["date"], rows[-1]["date"], len(rows)]
                        for k, (src, rows, _) in inputs.items()}
    wave.write_json(update.DATA+"/main-wave-audit.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--extra", type=Path)
    parser.add_argument("--check-pool", type=Path)
    args = parser.parse_args()
    run(args.cache, args.download, args.extra, args.check_pool)
