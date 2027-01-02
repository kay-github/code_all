"""Industry ETF trend discovery. Daily observations are separate from push confirmations."""
import json
import math
import os
import statistics
import tempfile
from concurrent.futures import ThreadPoolExecutor

from wave_universe import (ALL_ETFS, ALL_LEADERS, HISTORY_START, MARKET,
                           MARKET_NAME, NAME_BY_CODE, SOURCE_BY_CODE, START_FETCH,
                           THEME_BY_CODE, THEMES)

START = HISTORY_START
WATCH_METHODS = ("range10", "ma", "reclaim")
CONFIRM_METHODS = ("thrust",)
COOLDOWN = 12
REARM = 5
LEADER_WINDOW = 5
WARMUP = 252

MODEL = "trend-v5"
LABELS = {"launch": "启动预警", "early": "趋势观察", "confirmed": "放量确认", "accel": "加速确认",
          "running": "趋势延续", "leaders": "龙头先动", "extended": "涨幅已扩大",
          "cooldown": "条件成立·冷却中", "watch": "继续观察", "missing": "数据待齐"}


def finite(value):
    return isinstance(value, (int, float)) and math.isfinite(value)


def daily_features(rows, market, start=WARMUP):
    """Return date -> feature dict. Rows must be unique, ascending daily bars."""
    closes = [row["close"] for row in rows]
    amounts = [row["amount"] for row in rows]
    volumes = [row.get("volume", 0) for row in rows]
    market_index = {d: i for i, d in enumerate(sorted(market))}
    out = {}
    for i in range(start, len(rows)):
        date = rows[i]["date"]
        if date not in market or rows[i - 3]["date"] not in market or rows[i - 5]["date"] not in market or rows[i - 10]["date"] not in market or rows[i - 20]["date"] not in market:
            continue
        c = closes[i]
        r5, r10, r20, r63, r252 = (c / closes[i - n] - 1 for n in (5, 10, 20, 63, 252))
        r3 = c / closes[i - 3] - 1
        relative3 = r3 - (market[date] / market[rows[i - 3]["date"]] - 1)
        relative5 = r5 - (market[date] / market[rows[i - 5]["date"]] - 1)
        relative20 = r20 - (market[date] / market[rows[i - 20]["date"]] - 1)
        previous_relative5 = closes[i - 5] / closes[i - 10] - market[rows[i - 5]["date"]] / market[rows[i - 10]["date"]]
        ma10 = statistics.fmean(closes[i - 9:i + 1])
        ma20 = statistics.fmean(closes[i - 19:i + 1])
        ma60 = statistics.fmean(closes[i - 59:i + 1])
        old_ma20 = statistics.fmean(closes[i - 24:i - 4])
        high5 = max(closes[i - 5:i])
        high10 = max(closes[i - 10:i])
        high15 = max(closes[i - 15:i])
        high20 = max(closes[i - 20:i])
        high55 = max(closes[i - 55:i])
        high252 = max(closes[i - 252:i])
        low20 = min(closes[i - 20:i])
        prev10 = closes[i - 10:i]
        range10 = max(prev10) / min(prev10) - 1
        avg_amount = statistics.fmean(amounts[i - 20:i])
        if avg_amount <= 0 or amounts[i] <= 0:
            continue
        amount_ratio = amounts[i] / avg_amount
        avg_volume = statistics.fmean(volumes[i - 20:i])
        volume_ratio = volumes[i] / avg_volume if avg_volume > 0 and min(volumes[i - 20:i + 1]) > 0 else 0
        complete = market_index[date] - market_index.get(rows[i - 59]["date"], -999) == 59
        flags = dict(
            complete=complete, volume_ratio=volume_ratio,
            trend=ma10 > ma20 > ma60 and ma20 > old_ma20 and r20 > 0 and relative20 > 0.02,
            slope20=ma20 / old_ma20 - 1,
            range10=c > high10,
            range20=c > high20,
            range55=c > high55,
            ma=ma20 > ma60 and c > ma20 and ma20 > old_ma20,
            ts63=r63 > 0 and r20 > 0 and c > ma20,
            ts252=r252 > 0 and c > ma20,
            relative=relative20 >= 0.03 and c > ma20 and r20 > 0,
            relative_turn=relative5 >= 0.02 and previous_relative5 <= 0 and c > ma20 and c > high5,
            year_high=c >= 0.95 * high252 and c > ma20 and r20 > 0,
            volume=c > high10 and amount_ratio >= 1.30 and c > ma20,
            coil=c > high10 and range10 <= 0.08 and range10 <= 0.8 * (high20 / low20 - 1) and amount_ratio >= 1.10,
            reclaim=c > high5 and low20 <= high20 * 0.92 and 1.05 * low20 <= c <= 1.12 * low20
                    and relative5 >= 0.01 and c > ma10,
            thrust=c > high5 and r5 >= 0.045 and relative5 >= 0.01 and ma20 >= old_ma20 and c > ma10,
            not_stretched=c <= 1.12 * ma20 and r10 <= 0.18,
            leader_breakout=c > high15 and amount_ratio >= 1.30 and relative5 >= 0.02 and c > ma20,
        )
        out[date] = dict(
            close=c, chg=c / closes[i - 1] - 1, ma10=ma10, ma20=ma20, ma60=ma60,
            r3=r3, relative3=relative3, r5=r5, r10=r10, r20=r20, r63=r63, r252=r252,
            relative5=relative5, relative20=relative20, previous_relative5=previous_relative5,
            amount_ratio=amount_ratio, high10=high10, high20=high20, high55=high55, high252=high252,
            low20=low20, range10_pct=range10,
            to_high20=c / high20 - 1, to_ma20=c / ma20 - 1,
            **flags,
        )
    return out


def event_indices(flags, cooldown=COOLDOWN, rearm=REARM):
    """Same episode logic as the frozen research protocol."""
    alerts = []
    previous_candidate = -rearm - 1
    previous_alert = -cooldown
    eligible_episode = True
    for i, flag in enumerate(flags):
        if not flag:
            continue
        eligible_episode = eligible_episode or i - previous_candidate > rearm
        if eligible_episode and i - previous_alert >= cooldown:
            alerts.append(i)
            previous_alert = i
            eligible_episode = False
        previous_candidate = i
    return alerts


def _candidate(feature, methods):
    return bool(feature) and any(feature[name] for name in methods) and feature["not_stretched"]


def emerging(f):
    return bool(f and f["complete"] and f["volume_ratio"] > 0 and f["not_stretched"]
                and f["range10"] and f["close"] > f["ma20"]
                and f["r5"] > .03 and f["relative5"] > .01)


def confirmed(f):
    return bool(f and f["complete"] and f["trend"] and f["range20"]
                and f["volume_ratio"] >= 1.25 and f["not_stretched"])


def breadth_by_date(universe):
    """Daily counts from eligible ETFs only. Never count an unavailable ETF as flat."""
    result = {}
    for features in universe.values():
        for day, f in features.items():
            if not f["complete"] or f["volume_ratio"] <= 0:
                continue
            b = result.setdefault(day, dict(n=0, up3=0, up5=0))
            b["n"] += 1
            b["up3"] += f["r3"] > 0
            b["up5"] += f["r5"] > 0
    return result


def broad_rally(b):
    return bool(b and b["n"] >= 4 and b["up3"] * 2 > b["n"] and b["up5"] * 4 >= 3 * b["n"])


def acceleration(f, gain=.04, excess=.02):
    return bool(f and f["complete"] and f["volume_ratio"] > 0 and f["not_stretched"]
                and round(f["r3"], 10) > gain and round(f["relative3"], 10) > excess)


def launch_indices(days, features, breadth, gain=.04, excess=.02):
    return event_indices([broad_rally(breadth.get(day)) and acceleration(features.get(day), gain, excess)
                          for day in days])


def launch_quality(days, features, breadth, rows, market, *, dispersion=.015, short=.03, medium=.04):
    """Qualify V4 events after cooldown. Discarding an event never resets the episode.
    Only trailing data through each event is used. Gaps cannot enter as one-day returns.
    """
    ids = launch_indices(days, features, breadth)
    dates = [row["date"] for row in rows]
    by_date = {d: i for i, d in enumerate(dates)}
    calendar = {d: i for i, d in enumerate(sorted(market))}
    result = {}
    for i in ids:
        j = by_date[days[i]]
        spread, ranges = [], []
        for k in range(max(1, j-249), j+1):
            a, b = dates[k-1], dates[k]
            if a not in calendar or b not in calendar or calendar[b] != calendar[a]+1:
                continue
            prev = rows[k-1]["close"]
            spread.append(rows[k]["close"]/prev - market[b]/market[a])
            ranges.append((rows[k]["high"]-rows[k]["low"])/prev)
        # Do not suppress the first alert on uncertain history.
        if (len(spread) < 240 or any(calendar.get(d) != calendar[days[i]] - n
                                     for n, d in enumerate(reversed(dates[j-19:j+1])))):
            result[i] = dict(notify=True, known=False, wide=False)
            continue
        leads = [rows[j]["close"]/rows[k]["close"] - market[dates[j]]/market[dates[k]]
                 for k in range(j-19, j+1)]
        sd = statistics.stdev(spread)
        best5, best20 = max(leads[-5:]), max(leads)
        weak = sd < dispersion and (best5 < short or best20 < medium)
        avg = statistics.fmean(ranges)
        ratio = statistics.fmean(ranges[-20:])/avg if avg else 0
        result[i] = dict(notify=not weak, known=True, wide=ratio >= 1.4,
                         spread=round(sd, 6), best5=round(best5, 6), best20=round(best20, 6),
                         range_ratio=round(ratio, 3))
    return result


def _event_reasons(f):
    return [label for flag, label in (
        (round(f["r3"], 10) > .04, "3 日涨超 4%"),
        (round(f["relative3"], 10) > .02, "3 日领先超 2 个百分点"),
        (f["ma10"] > f["ma20"] > f["ma60"], "均线多头"),
        (f["slope20"] > 0, "20 日线上行"),
        (f["relative20"] > .02 and f["r20"] > 0, "跑赢沪深300"),
        (f["range20"], "20 日新高"),
        (f["volume_ratio"] >= 1.25, "放量"),
    ) if flag]


def leader_counts(dates, leader_features):
    last_breakout = [None] * len(leader_features)
    out = {}
    for i, day in enumerate(dates):
        active = available = 0
        for j, feature_map in enumerate(leader_features):
            feature = feature_map.get(day)
            if not feature or not feature["complete"] or feature["volume_ratio"] <= 0:
                last_breakout[j] = None
                continue
            available += 1
            if feature["close"] <= feature["ma20"]:
                last_breakout[j] = None
            elif feature["leader_breakout"]:
                last_breakout[j] = i
            last = last_breakout[j]
            active += last is not None and i - last < LEADER_WINDOW
        out[day] = (active, available)
    return out


def _status(feature, today_event, last_event, last_index, observation, rally, confirmation):
    if not feature or not feature["complete"] or feature["volume_ratio"] <= 0:
        return "missing", "近期日线不连续或缺成交量，暂不判断。"
    if today_event:
        return today_event["stage"], today_event["description"]
    if not feature["not_stretched"]:
        return "extended", "偏离 20 日线超过 12% 或 10 日涨幅超过 18%，暂停提醒。"
    if acceleration(feature) and not rally:
        return "isolated", "3 日涨幅和超额达标，跟踪池同步上涨的 ETF 数量不足。"
    if confirmation:
        return "confirmed", "均线、相对强度和放量突破同时达标，作为趋势确认展示。"
    if last_event and last_index - last_event["index"] <= 20:
        if feature["close"] < last_event["base"]:
            return "broken", "跌破启动前的 3 日涨幅起算价，启动动能已经回吐。"
        if feature["trend"]:
            return "running", "启动后均线多头且相对强度仍在。"
        if last_index - last_event["index"] < 5:
            return "tracking", f"{last_event['date']} 触发启动预警，跟踪能否放量突破。"
    if acceleration(feature):
        return "cooldown", "启动条件仍满足，冷却期间不重复提醒。"
    if observation:
        return "emerging", f"{observation['date']} 突破前 10 日收盘高点，5 日涨超 3% 且领先基准超 1 个百分点。"
    if feature["trend"]:
        return "early", ("突破后量能不足，等待放量。" if feature["range20"]
                         else "均线与相对强度达标，等待放量突破前 20 日收盘高点。")
    if feature["range20"]:
        return "watch", "已创新高，均线或相对强度尚未确认。"
    return "watch", "等待均线多头、20 日线上行且持续强于基准。"


def build_snapshot(benchmark, series, themes=THEMES):
    market = {row["date"]: row["close"] for row in benchmark}
    dates = sorted(market)
    if len(dates) < WARMUP + 20:
        raise ValueError("沪深300日线不足，无法生成主升浪信号")
    start_index = next((i for i, day in enumerate(dates) if day >= START), None)
    if start_index is None:
        raise ValueError("沪深300缺少研究起点之后的日线")
    day_list = dates[start_index:]
    pool = {code: daily_features(series.get(code, []), market)
            for _, _, members in themes for code, _, _ in members}
    breadth = breadth_by_date(pool)
    out_etfs, history, observations_only = [], [], []
    for theme, leaders, members in themes:
        leader_features = []
        for code in leaders:
            rows = series.get(code, [])
            leader_features.append(daily_features(rows, market) if len(rows) > WARMUP + 20 else {})
        counts = leader_counts(dates, leader_features)
        for code, name, source in members:
            rows = series.get(code, [])
            if len(rows) < WARMUP + 20:
                current = dict(code=code.split(".")[-1], name=name, theme=theme, source=source,
                               status="missing", reason="ETF 日线不足。", leaders_active=0, leaders_total=len(leaders),
                               leaders_available=0, values=None, conditions={}, last_alert=None, last_stage=None)
                out_etfs.append(current)
                continue
            features = pool[code]
            checked = launch_quality(day_list, features, breadth, rows, market)
            indices = [i for i, q in checked.items() if q["notify"]]
            for i, q in checked.items():
                if q["notify"]:
                    continue
                note = (f"日超额波动 {q['spread']:.2%}，近 5 / 20 日最大领先 "
                        f"{q['best5']*100:.1f} / {q['best20']*100:.1f} 个百分点。仅网页观察。")
                observations_only.append(dict(date=day_list[i], name=name, code=code.split(".")[-1],
                                              stage="screened", description=note, quality=q))
            confirmations = event_indices([confirmed(features.get(day)) for day in day_list])
            events = []
            for i in indices:
                day = day_list[i]
                f = features[day]
                base = f["close"] / (1 + f["r3"])
                description = (f"3 日涨 {f['r3']:.1%}，领先沪深300 {f['relative3']*100:.1f} 个百分点。"
                               f"收盘 {f['close']:.3f}，3 日起算价 {base:.3f}。")
                if f["r3"] > .12:
                    description += "短线涨幅已超 12%，注意回落。"
                if checked[i]["wide"]:
                    description += "近 20 日平均振幅明显放大，留意回落。"
                if not checked[i]["known"]:
                    description += "可用历史不足，未做强度筛选。"
                events.append(dict(index=i, date=day, stage="launch", base=base, description=description))
            last_index = len(day_list) - 1
            last_day = day_list[last_index]
            today_events = [event for event in events if event["date"] == last_day]
            last_event = events[-1] if events else None
            feature = features.get(last_day)
            active, available = counts.get(last_day, (0, 0))
            observations = event_indices([emerging(features.get(d)) for d in day_list])
            observation = None
            if observations and last_index - observations[-1] < 5 and all(
                    features.get(d) and features[d]["close"] > features[d]["ma20"]
                    for d in day_list[observations[-1]:]):
                observation = dict(index=observations[-1], date=day_list[observations[-1]])
            status, reason = _status(feature, today_events[-1] if today_events else None,
                                     last_event, last_index, observation,
                                     broad_rally(breadth.get(last_day)), last_index in confirmations)
            if last_index in checked and not checked[last_index]["notify"]:
                status, reason = "screened", observations_only[-1]["description"]
            values = None
            conditions = {}
            if feature:
                values = {key: (round(feature[key], 6) if finite(feature[key]) else None)
                          for key in ("close", "chg", "r3", "relative3", "r5", "r10", "r20", "relative5", "relative20", "volume_ratio", "ma10", "ma60", "slope20",
                                      "amount_ratio", "to_high20", "to_ma20", "ma20", "high20")}
                conditions = {key: bool(feature[key]) for key in
                              ("range10", "range20", "ma", "trend", "complete", "not_stretched")}
            out_etfs.append(dict(
                code=code.split(".")[-1], name=name, theme=theme, source=source, status=status,
                chart=[round(x["close"], 4) for x in rows[-139:]],
                quality_today=checked.get(last_index),
                last_confirmation=day_list[confirmations[-1]] if confirmations else None,
                launch_offsets=[i-last_index for i in indices if i-last_index > -80],
                reason=reason, leaders_active=active, leaders_total=len(leaders), leaders_available=available,
                values=values, conditions=conditions, conditions_text=_event_reasons(feature) if feature else [],
                last_alert=last_event["date"] if last_event else None,
                last_stage=last_event["stage"] if last_event else None,
                last_alert_index=last_event["index"] if last_event else None,
            ))
            history.extend(dict(date=event["date"], code=code.split(".")[-1], name=name, theme=theme,
                                stage=event["stage"], leaders_active=counts.get(event["date"], (0, 0))[0],
                                description=event["description"], quality=checked[event["index"]]) for event in events)
    history.sort(key=lambda event: event["date"], reverse=True)
    observations_only.sort(key=lambda e: e["date"], reverse=True)
    current_dates = [event["date"] for event in history]
    data_date = dates[-1]
    etf_coverage = sum(1 for etf in out_etfs if etf["values"] is not None) / max(len(out_etfs), 1)
    status_counts = {}
    for etf in out_etfs:
        status_counts[etf["status"]] = status_counts.get(etf["status"], 0) + 1
    return dict(
        model=MODEL, breadth=breadth.get(data_date), data_date=data_date, history_start=max(dates[start_index], START), fetch_start=min((r[0]["date"] for r in series.values() if r), default=None),
        market=MARKET_NAME, universe=dict(themes=len(themes), etfs=len(out_etfs)),
        coverage=round(etf_coverage, 3), status_counts=status_counts,
        new_today=sum(1 for event in history if event["date"] == data_date),
        etfs=out_etfs, history=history[:80], screened=observations_only[:40],
        latest_event_date=current_dates[0] if current_dates else None,
    )


def write_json(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=os.path.dirname(path), encoding="utf-8", delete=False) as dest:
        try:
            json.dump(data, dest, ensure_ascii=False, indent=1, allow_nan=False)
            dest.write("\n")
            dest.close()
            os.replace(dest.name, path)
        finally:
            if os.path.exists(dest.name):
                os.unlink(dest.name)


def _normalize_rows(rows, through):
    rows = sorted((row for row in rows if START_FETCH <= row["date"] <= through), key=lambda row: row["date"])
    dates = [row["date"] for row in rows]
    if (len(rows) < WARMUP + 20 or len(dates) != len(set(dates)) or
            any(not all(finite(row[k]) and row[k] > 0 for k in ("open", "close", "high", "low", "amount"))
                or not row["low"] <= min(row["open"], row["close"]) <= max(row["open"], row["close"]) <= row["high"]
                for row in rows)):
        raise ValueError("日线数量、日期或价格/成交额异常")
    return rows


def refresh(benchmark, data_dir, now, fetch, fallback_fetch=None):
    today = now.date().isoformat()
    benchmark = [bar for bar in benchmark if bar["date"] < today or
                 (bar["date"] == today and (now.hour, now.minute) >= (15, 5))]
    if not benchmark:
        raise RuntimeError("缺少沪深300已收盘日线")
    through = benchmark[-1]["date"]
    codes = sorted(set(ALL_ETFS) | set(ALL_LEADERS))

    def accept(code, rows, source):
        rows = _normalize_rows(rows, through)
        if rows[-1]["date"] != through:
            raise ValueError("行情尚未更新")
        if code in ALL_ETFS:
            if [b["date"] for b in rows[-60:]] != [b["date"] for b in benchmark[-60:]]:
                raise ValueError("ETF 最近 60 日有缺口")
            if any(not finite(b.get("volume")) or b["volume"] <= 0 for b in rows[-60:]):
                raise ValueError("ETF 成交量缺失")
            if any(abs(y["close"]/x["close"] - 1) > .22 for x,y in zip(rows[-61:-1], rows[-60:])):
                raise ValueError("价格跳变，检查复权")
        return code, rows, source

    def load(code):
        last_error = None
        for host in ("push2his.eastmoney.com", "33.push2his.eastmoney.com"):
            try:
                rows = fetch(code, START_FETCH.replace("-", ""), adjustment=1,
                             end=through.replace("-", ""), host=host, timeout=15)
                return accept(code, rows, "eastmoney")
            except (OSError, ValueError, RuntimeError) as error:
                last_error = error
        if fallback_fetch is not None:
            try:
                rows = fallback_fetch(code, START_FETCH.replace("-", ""), adjustment=1,
                                      end=through.replace("-", ""), timeout=20)
                return accept(code, rows, "tencent")
            except (OSError, ValueError, RuntimeError) as error:
                last_error = error
        if code not in ALL_ETFS:
            return code, [], "missing"
        raise RuntimeError(f"主升浪行情读取失败（{code}）") from last_error

    with ThreadPoolExecutor(max_workers=5) as pool:
        loaded = list(pool.map(load, codes))
    series = {code: rows for code, rows, _ in loaded}
    sources = {}
    for _, _, source in loaded:
        sources[source] = sources.get(source, 0) + 1
    snapshot = build_snapshot(benchmark, series)
    feed = {code.split(".")[-1]: src for code, _, src in loaded if code in ALL_ETFS}
    for etf in snapshot["etfs"]:
        etf["feed"] = feed[etf["code"]]
    if (snapshot["coverage"] < 1 or snapshot["status_counts"].get("missing")
            or (snapshot["breadth"] or {}).get("n", 0) != len(ALL_ETFS)):
        raise RuntimeError(f"主升浪 ETF 日线覆盖不足：{snapshot['coverage']:.0%}，保留上次快照")
    snapshot["data_sources"] = sources
    write_json(os.path.join(data_dir, "main-wave.json"), snapshot)
    return snapshot


def send_alerts(snapshot, data_dir, now, send):
    day = now.date().isoformat()
    if snapshot["data_date"] != day or (now.hour, now.minute) < (15, 5):
        return
    path = os.path.join(data_dir, "main-wave-push-state.json")
    state = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as src:
            state = json.load(src)
    sent = set(state.get("keys", [])) if state.get("date") == day else set()
    fresh = {}
    for event in snapshot["history"]:
        if event["date"] != day or event["stage"] != "launch":
            continue
        key = f"{event['code']}:{event['stage']}"
        if key not in sent and f"{event['code']}:confirmed" not in sent:
            fresh.setdefault(event["code"], event)
    if not fresh:
        return
    b = snapshot["breadth"]
    lines = [f"{day} 收盘 · 跟踪池 3 日上涨 {b['up3']}/{b['n']}，5 日上涨 {b['up5']}/{b['n']}。",
             "早期信号可能回落，留意是否回吐 3 日涨幅。", ""]
    for event in fresh.values():
        lines.append(f"- **{event['name']}（{event['code']}）** · {LABELS.get(event['stage'], event['stage'])}，"
                     f"{event['description']}")
    lines.extend(["", "[查看趋势与放量确认](https://1.688680.xyz/wave)"])
    if send("主升浪发现器｜行业ETF启动预警", "\n".join(lines)):
        write_json(path, dict(date=day, keys=sorted(sent | {f"{e['code']}:{e['stage']}" for e in fresh.values()})))
    else:
        raise RuntimeError("主升浪微信提交未获受理，保留数据等待当天重试")
