# -*- coding: utf-8 -*-
"""新易盛做T降本助手 · 数据更新管线

数据源：腾讯前复权日线（800根）+ 腾讯5日分时（1分钟，聚合成5分钟，含当日VWAP/BBz）
运行模式：
  --auto              云端定时：盘中每10分钟检查触发信号/推送；收盘后定稿日线状态，已是最新则跳过
  --force             强制用最新完整数据重算日线状态与盘中区间（本地补跑/周末验证）
  --no-push           不发送 PushPlus（测试用）

输出：data/latest.json / data/history.json / data/push_state.json / data/status.json
"""
import argparse
import json
import math
import os
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

BASE = Path(__file__).resolve().parent.parent
DATA = BASE / "data"
TZ = ZoneInfo("Asia/Shanghai")
SYMBOL = "sz300502"
NAME = "新易盛"
CODE = "300502"

DEAD_ZONE = {"深跌·弱势", "深跌·修复"}
STRAT = {"bbz": 1.8, "dev": 0.01, "target": 0.01, "stop": 0.01, "timeExitBar": 46, "sigStartBar": 5, "sigEndBar": 40}

HDR = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36", "Referer": "https://gu.qq.com/"}


# ------------------------------------------------------------------ HTTP
def http_get(url, timeout=15, retries=3):
    last = None
    for i in range(retries):
        try:
            r = requests.get(url, headers=HDR, timeout=timeout)
            r.raise_for_status()
            return r
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(1.2 * (i + 1))
    raise RuntimeError(f"请求失败 {url}: {last}")


def fetch_quote():
    r = http_get(f"https://qt.gtimg.cn/q={SYMBOL}")
    r.encoding = "gbk"
    txt = r.text
    payload = txt.split('"')[1] if '"' in txt else ""
    f = payload.split("~")
    if len(f) < 38:
        raise RuntimeError("腾讯报价字段异常")
    ts = f[30]
    return {
        "name": f[1], "code": f[2], "price": float(f[3]), "prevClose": float(f[4]), "open": float(f[5]),
        "high": float(f[33]), "low": float(f[34]), "pct": float(f[32]), "volume": float(f[6]),
        "amountWan": float(f[37]) if f[37] else None,
        "time": f"{ts[0:4]}-{ts[4:6]}-{ts[6:8]} {ts[8:10]}:{ts[10:12]}:{ts[12:14]}" if len(ts) >= 14 else ts,
        "date": f"{ts[0:4]}-{ts[4:6]}-{ts[6:8]}", "hm": ts[8:12],
    }


def fetch_daily():
    u = f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={SYMBOL},day,,,800,qfq"
    js = http_get(u).json()
    node = js["data"][SYMBOL]
    k = node.get("qfqday") or node.get("day")
    rows = []
    for x in k:
        rows.append({"date": x[0], "open": float(x[1]), "close": float(x[2]), "high": float(x[3]),
                     "low": float(x[4]), "volume": float(x[5])})
    rows.sort(key=lambda r: r["date"])
    return rows


def fetch_5day():
    u = f"https://web.ifzq.gtimg.cn/appstock/app/day/query?code={SYMBOL}"
    js = http_get(u).json()
    days = js["data"][SYMBOL]["data"]
    out = []
    for d in days:
        out.append({"date": f"{d['date'][0:4]}-{d['date'][4:6]}-{d['date'][6:8]}", "prec": float(d.get("prec") or 0), "raw": d["data"]})
    out.sort(key=lambda x: x["date"])
    return out


# ------------------------------------------------------------------ 指标
def sma(vals, n, i):
    if i + 1 < n:
        return None
    return sum(vals[i - n + 1:i + 1]) / n


def stdev(vals):
    n = len(vals)
    if n < 2:
        return None
    m = sum(vals) / n
    return math.sqrt(sum((x - m) ** 2 for x in vals) / (n - 1))


def ema_series(vals, n):
    k = 2 / (n + 1)
    out = []
    prev = None
    for v in vals:
        prev = v if prev is None else v * k + prev * (1 - k)
        out.append(prev)
    return out


def rsi_series(vals, n=14):
    out = [None] * len(vals)
    up = dn = None
    for i in range(1, len(vals)):
        ch = vals[i] - vals[i - 1]
        u = max(ch, 0.0); d = max(-ch, 0.0)
        if up is None:
            up, dn = u, d
        else:
            up = (up * (n - 1) + u) / n
            dn = (dn * (n - 1) + d) / n
        out[i] = 100.0 if dn == 0 else 100 - 100 / (1 + up / dn)
    return out


def compute_daily(rows):
    n = len(rows)
    closes = [r["close"] for r in rows]
    ma20_vals = [sma(closes, 20, i) for i in range(n)]
    # 重新实现带 ma20_vals 的 daily_features
    e12 = ema_series(closes, 12); e26 = ema_series(closes, 26)
    dif = [a - b for a, b in zip(e12, e26)]
    dea = ema_series(dif, 9)
    hist = [2 * (a - b) for a, b in zip(dif, dea)]
    rsi = rsi_series(closes, 14)
    feats = []; trs = []; rets = []
    for i, r in enumerate(rows):
        prev_close = closes[i - 1] if i > 0 else r["open"]
        tr = max(r["high"] - r["low"], abs(r["high"] - prev_close), abs(r["low"] - prev_close))
        trs.append(tr)
        ret = (closes[i] / closes[i - 1] - 1) if i > 0 else 0.0
        rets.append(ret)
        ma5 = sma(closes, 5, i); ma10 = sma(closes, 10, i); ma20 = ma20_vals[i]; ma60 = sma(closes, 60, i); ma120 = sma(closes, 120, i)
        win250 = rows[max(0, i - 249):i + 1]
        h250 = max(x["high"] for x in win250)
        h250_date = max(win250, key=lambda x: x["high"])["date"]
        dd250 = closes[i] / h250 - 1 if h250 > 0 else None
        ret5 = closes[i] / closes[i - 5] - 1 if i >= 5 else None
        ret20 = closes[i] / closes[i - 20] - 1 if i >= 20 else None
        atr14 = sum(trs[-14:]) / 14 if len(trs) >= 14 else None
        vol20 = None
        if i >= 20:
            r20 = rets[i - 19:i + 1]
            m = sum(r20) / len(r20)
            vol20 = math.sqrt(sum((x - m) ** 2 for x in r20) / (len(r20) - 1)) * math.sqrt(250)
        ma20_prev5 = ma20_vals[i - 5] if i >= 5 else None
        ma20_slope = (ma20 / ma20_prev5 - 1) if (ma20 and ma20_prev5) else None
        feats.append({
            "date": r["date"], "open": r["open"], "high": r["high"], "low": r["low"], "close": r["close"], "volume": r["volume"],
            "ret": ret, "ma5": ma5, "ma10": ma10, "ma20": ma20, "ma60": ma60, "ma120": ma120,
            "high250": h250, "high250Date": h250_date, "dd250": dd250, "ret5": ret5, "ret20": ret20, "atr14": atr14,
            "atrPct": (atr14 / closes[i]) if (atr14 and closes[i]) else None, "vol20": vol20,
            "ma20Slope": ma20_slope, "rsi14": rsi[i], "macdHist": hist[i],
            "low10": min(x["low"] for x in rows[max(0, i - 9):i + 1]),
            "low20": min(x["low"] for x in rows[max(0, i - 19):i + 1]),
            "v5": sum(x["volume"] for x in rows[max(0, i - 4):i + 1]) / max(1, min(5, i + 1)),
            "v20": sum(x["volume"] for x in rows[max(0, i - 19):i + 1]) / max(1, min(20, i + 1)),
        })
    return feats


def classify(feat):
    if not feat or feat.get("ma20") is None or feat.get("dd250") is None:
        return "未知"
    deep = feat["dd250"] <= -0.45
    if deep and feat["close"] < feat["ma20"]:
        return "深跌·弱势"
    if deep and feat["close"] >= feat["ma20"]:
        return "深跌·修复"
    if feat["close"] < feat["ma20"] and feat["ma60"] is not None and feat["close"] < feat["ma60"]:
        return "下行·MA20下"
    if feat["close"] >= feat["ma20"]:
        return "MA20上"
    return "其他"


def bottoming_score(feats):
    if len(feats) < 30:
        return {"score": None, "label": "数据不足", "components": []}
    f = feats[-1]; prev = feats[-6] if len(feats) >= 6 else feats[0]
    comps = []
    # 1 深度超跌 25
    dd = -(f["dd250"] or 0)
    s1 = max(0.0, min(1.0, (dd - 0.30) / 0.45)) * 25
    comps.append({"name": "深度超跌", "score": round(s1, 1), "max": 25, "detail": f"距250日高 {f['dd250']*100:+.0f}%" if f["dd250"] is not None else "—"})
    # 2 均线修复 25
    s2 = 0.0; det2 = []
    for cond, label, pts in [
        (f["ma5"] is not None and f["close"] >= f["ma5"], "站上MA5", 5),
        (f["ma10"] is not None and f["close"] >= f["ma10"], "站上MA10", 5),
        (f["ma5"] is not None and f["ma10"] is not None and f["ma5"] >= f["ma10"], "MA5≥MA10", 5),
        (f["ma20Slope"] is not None and f["ma20Slope"] > 0, "MA20走平上翘", 5),
        (f["ma20"] is not None and f["close"] >= f["ma20"], "站上MA20", 5),
    ]:
        if cond: s2 += pts; det2.append(label)
    comps.append({"name": "均线修复", "score": round(s2, 1), "max": 25, "detail": "、".join(det2) if det2 else "仍受均线压制"})
    # 3 低点抬高 20
    low10_prev = min(x["low"] for x in feats[-20:-10]) if len(feats) >= 20 else None
    low20_prev = min(x["low"] for x in feats[-40:-20]) if len(feats) >= 40 else None
    s3 = (10 if (low10_prev and f["low10"] >= low10_prev) else 0) + (10 if (low20_prev and f["low20"] >= low20_prev) else 0)
    comps.append({"name": "低点结构", "score": round(s3, 1), "max": 20, "detail": ("10日低点抬高 " if low10_prev and f['low10'] >= low10_prev else "10日低点仍下移 ") + ("/ 20日抬高" if low20_prev and f['low20'] >= low20_prev else "/ 20日下移")})
    # 4 量能收敛 15
    ratio = (f["v5"] / f["v20"]) if f["v20"] else None
    s4 = max(0.0, min(1.0, (1.2 - ratio) / 0.6)) * 15 if ratio is not None else 0
    comps.append({"name": "量能收敛", "score": round(s4, 1), "max": 15, "detail": f"5日均量/20日均量 = {ratio:.2f}" if ratio else "—"})
    # 5 动能修复 15
    s5 = 0.0; det5 = []
    if f["ret5"] is not None and f["ret5"] > 0: s5 += 5; det5.append("5日收益转正")
    if f["rsi14"] is not None and prev["rsi14"] is not None and f["rsi14"] > 30 and f["rsi14"] > prev["rsi14"]: s5 += 5; det5.append("RSI脱离超卖")
    if f["macdHist"] is not None and prev["macdHist"] is not None and f["macdHist"] > prev["macdHist"]: s5 += 5; det5.append("MACD柱走强")
    comps.append({"name": "动能修复", "score": round(s5, 1), "max": 15, "detail": "、".join(det5) if det5 else "动能仍弱"})
    total = round(sum(c["score"] for c in comps), 0)
    label = "筑底确认信号较多" if total >= 70 else ("止跌迹象增多" if total >= 50 else ("仍在寻底" if total >= 30 else "下跌未止"))
    return {"score": int(total), "label": label, "components": comps}


# ------------------------------------------------------------------ 5分钟聚合 / 信号
def build_5m(raw_points):
    """把腾讯分时 1 分钟点聚合成 48 根 5 分钟 bar（bar 标签为结束时间）"""
    out = []
    cur = None
    for s in raw_points:
        p = s.split()
        if len(p) < 4:
            continue
        t = p[0].strip()
        if len(t) != 4 or not t.isdigit():
            continue
        mins = int(t[:2]) * 60 + int(t[2:])
        if mins > 900 or (690 < mins < 780):
            continue
        if mins <= 690:
            idx = max(1, math.ceil((mins - 570) / 5)); idx = min(idx, 24); end = 570 + 5 * idx
        else:
            idx = max(1, math.ceil((mins - 780) / 5)); idx = min(idx, 24); end = 780 + 5 * idx
        price = float(p[1]); cum_vol = float(p[2]); cum_amt = float(p[3])
        if cur is None or cur["end"] != end:
            cur = {"end": end, "hm": f"{end//60:02d}:{end%60:02d}", "o": price, "h": price, "l": price, "c": price,
                   "lastVol": cum_vol, "lastAmt": cum_amt}
            out.append(cur)
        cur["h"] = max(cur["h"], price); cur["l"] = min(cur["l"], price); cur["c"] = price
        cur["lastVol"] = cum_vol; cur["lastAmt"] = cum_amt
    last_vols = [b["lastVol"] for b in out]
    last_amts = [b["lastAmt"] for b in out]
    for i, b in enumerate(out):
        pv = last_vols[i - 1] if i > 0 else 0.0
        pa = last_amts[i - 1] if i > 0 else 0.0
        b["v"] = last_vols[i] - pv
        b["amt"] = last_amts[i] - pa
        b["cumVol"] = last_vols[i]
        b["cumAmt"] = last_amts[i]
        b["vwap"] = last_amts[i] / (last_vols[i] * 100.0) if last_vols[i] > 0 else b["c"]
        b["dev"] = b["c"] / b["vwap"] - 1 if b["vwap"] > 0 else 0.0
        del b["lastVol"]; del b["lastAmt"]
    closes = [b["c"] for b in out]
    for i, b in enumerate(out):
        if i >= 19:
            w = closes[i - 19:i + 1]
            m = sum(w) / 20
            sd = stdev(w)
            b["ma20"] = m; b["sd20"] = sd
            b["bbz"] = (b["c"] - m) / sd if sd and sd > 0 else None
            b["bbUp"] = m + 2 * sd if sd else None
            b["bbLow"] = m - 2 * sd if sd else None
        else:
            b["ma20"] = None; b["sd20"] = None; b["bbz"] = None; b["bbUp"] = None; b["bbLow"] = None
        b["bar"] = i
    return out


def fee(price, shares, side):
    notional = price * shares
    return max(5.0, 0.00025 * notional) + 0.00001 * notional + (0.0005 * notional if side == "sell" else 0.0)


def evaluate_signals(bars, regime, complete_hm=None, shares=1000):
    """在给定日线状态下评估某日 5m 信号与第一笔交易状态。complete_hm: 仅统计 <= 该时间的已完成 bar。"""
    deep = regime in DEAD_ZONE
    signals = []
    for b in bars:
        if complete_hm and b["hm"] > complete_hm:
            continue
        if not deep:
            continue
        if not (STRAT["sigStartBar"] <= b["bar"] <= STRAT["sigEndBar"]):
            continue
        if b["bbz"] is None:
            continue
        if b["bbz"] > STRAT["bbz"] and b["dev"] > STRAT["dev"]:
            signals.append({"bar": b["bar"], "hm": b["hm"], "price": round(b["c"], 2), "bbz": round(b["bbz"], 2), "dev": round(b["dev"] * 100, 2)})
    live = {"status": "none", "deep": deep, "signals": signals}
    if not signals:
        return signals, live
    sig = signals[0]
    i = sig["bar"]; eb = i + 1
    # 是否下一根 bar 已出现且已开始（complete_hm 允许判断）
    if eb >= len(bars):
        live.update({"status": "triggered", "sig": sig, "entryHm": None})
        return signals, live
    entry_bar = bars[eb]
    entry_complete = (complete_hm is None) or (entry_bar["hm"] <= complete_hm)
    if not entry_complete:
        # 下一根 bar 还在形成/尚未开始
        live.update({"status": "triggered", "sig": sig, "entryHm": entry_bar["hm"],
                     "refTarget": round(sig["price"] * (1 + STRAT["target"]), 2),
                     "refStop": round(sig["price"] * (1 - STRAT["stop"]), 2)})
        return signals, live
    entry_px = entry_bar["o"]
    target = entry_px * (1 + STRAT["target"]); stop = entry_px * (1 - STRAT["stop"])
    status = "active"; exit_hm = None; exit_px = None; reason = None; exit_bar = None
    for j in range(eb, len(bars)):
        b = bars[j]
        if complete_hm and b["hm"] > complete_hm:
            break
        if b["l"] <= stop:
            status = "stop"; exit_px = stop; exit_hm = b["hm"]; reason = "stop"; exit_bar = j; break
        if b["h"] >= target:
            status = "target"; exit_px = target; exit_hm = b["hm"]; reason = "target"; exit_bar = j; break
        if j >= STRAT["timeExitBar"]:
            status = "time"; exit_px = b["c"]; exit_hm = b["hm"]; reason = "time"; exit_bar = j; break
    # 若当日已到 14:55 之后且上面未触发（complete_hm 判断后仍走完 bar 46）
    if status == "active" and complete_hm and complete_hm >= "14:55" and len(bars) > STRAT["timeExitBar"]:
        b = bars[STRAT["timeExitBar"]]
        status = "time"; exit_px = b["c"]; exit_hm = b["hm"]; reason = "time"; exit_bar = STRAT["timeExitBar"]
    live.update({"status": status, "sig": sig, "entryHm": entry_bar["hm"], "entryPx": round(entry_px, 2),
                 "target": round(target, 2), "stop": round(stop, 2), "exitHm": exit_hm,
                 "exitPx": round(exit_px, 2) if exit_px else None})
    if exit_px is not None:
        fees = fee(entry_px, shares, "buy") + fee(exit_px, shares, "sell")
        pnl = (exit_px - entry_px) * shares - fees
        live["retNet"] = round(pnl / (entry_px * shares) * 100, 2)
        live["pnl"] = round(pnl, 0)
        live["reason"] = reason
    return signals, live


def build_days(minute_days, feats_by_date):
    """把腾讯 5 日分时转为页面用的 days 列表，并逐日评估信号"""
    out = []
    for d in minute_days:
        bars = build_5m(d["raw"])
        last_hm = None
        if d["raw"]:
            t = d["raw"][-1].split()[0]
            if len(t) == 4:
                last_hm = f"{t[:2]}:{t[2:]}"
        # 该交易日适用的日线状态（用前一交易日特征）
        prev = None
        for dt in sorted(feats_by_date.keys()):
            if dt < d["date"]:
                prev = feats_by_date[dt]
            else:
                break
        regime = classify(prev)
        complete_hm = last_hm if last_hm else "15:00"
        signals, live = evaluate_signals(bars, regime, complete_hm)
        for b in bars:
            b["complete"] = bool(last_hm and b["hm"] <= last_hm)
            b["signal"] = any(s["bar"] == b["bar"] for s in signals)
        out.append({"date": d["date"], "prec": d["prec"], "regime": regime, "bars": bars, "signals": signals,
                    "live": live, "lastHm": last_hm})
    return out


# ------------------------------------------------------------------ 推送
def pushplus_send(title, content, token):
    payload = {"token": token, "title": title, "content": content, "template": "txt"}
    r = requests.post("https://www.pushplus.plus/send", json=payload, timeout=20)
    js = r.json()
    if js.get("code") != 200:
        raise RuntimeError(f"PushPlus 返回异常 {js}")
    return True


def event_id(date, hm):
    return f"{date}-{hm.replace(':', '')}"


def push_entry(event, quote, token):
    sig = event["sig"]
    entry_txt = f"参考入场：{event.get('entryPx') or sig['price']} 元（{event.get('entryHm') or '下一根5分钟开盘'}）"
    tgt = event.get("target") or round(sig["price"] * 1.01, 2)
    stp = event.get("stop") or round(sig["price"] * 0.99, 2)
    status = event.get("status")
    if status in ("target", "stop", "time"):
        action = f"（管线运行较晚：信号后已按规则{'止盈' if status == 'target' else ('止损' if status == 'stop' else '14:55 平T')}，勿追单）"
    else:
        action = "下一根 5 分钟开盘附近买入同数量底仓股；目标 +1%，止损 -1%，14:55 未达标强制平T。"
    content = (
        f"新易盛 {CODE} · 做T提醒（右侧动量正T）\n"
        f"状态：{event['date']} 日线为「{event.get('regime','深跌')}」，策略开关：仅允许右侧确认正T\n"
        f"信号：{sig['hm']} 5分钟收盘 {sig['price']} 元，BBz={sig['bbz']}，偏离VWAP +{sig['dev']}%\n"
        f"{entry_txt}\n目标价：{tgt} 元（+1.0%）｜止损价：{stp} 元（-1.0%）｜14:55 强平\n"
        f"操作：{action}\n"
        f"仓位：单次 T 单位不超过底仓 10%–20%（或 1000 股，取小者）；每日最多 1 笔，不加隔夜仓。\n"
        f"提示：小样本规则（2024–2026回测 23 笔，费后均 +0.38%/笔），不构成投资建议。盘中实时提醒以页面打开时为准。"
    )
    return pushplus_send(f"做T提醒 · 新易盛 {sig['hm']} 正T信号", content, token)


def push_exit(event, token):
    sig = event["sig"]
    reason_cn = {"target": "止盈 +1%", "stop": "止损 -1%", "time": "14:55 时间止损"}.get(event.get("reason"), "平T")
    content = (f"新易盛 {CODE} · 平T提醒\n"
               f"{sig['hm']} 信号（入场 {event.get('entryPx')} 元）已触发离场：{event.get('exitHm')} {reason_cn}\n"
               f"离场价：{event.get('exitPx')} 元，费后单笔约 {event.get('retNet')}%（按1000股测算），盈亏约 {event.get('pnl')} 元。\n"
               f"当日最多 1 笔，不再开新仓。")
    return pushplus_send(f"平T提醒 · 新易盛 {event.get('exitHm')} {reason_cn}", content, token)


# ------------------------------------------------------------------ 主流程
def load_json(name, default=None):
    p = DATA / name
    if not p.exists():
        return default
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def write_json(name, obj, indent=1):
    p = DATA / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=indent), encoding="utf-8")
    tmp.replace(p)


def now_bj():
    return datetime.now(TZ)


def run(args):
    now = now_bj()
    today = now.strftime("%Y-%m-%d")
    hm = now.strftime("%H%M")
    token = os.environ.get("PUSHPLUS_TOKEN", "")

    quote = fetch_quote()
    daily_rows = fetch_daily()
    daily_rows = [r for r in daily_rows if r["date"] <= quote["date"]]
    in_live = (now.weekday() < 5 and "0925" <= hm <= "1505" and quote["date"] == today and not args.force)
    feats_by_date = {}
    if in_live:
        # 盘中：剔除当日未收盘日线，状态用上一交易日
        completed_rows = [r for r in daily_rows if r["date"] < today]
    else:
        completed_rows = [r for r in daily_rows if r["date"] <= quote["date"]]
    feats_all = compute_daily(completed_rows)
    for f in feats_all:
        feats_by_date[f["date"]] = f
    if not feats_all:
        raise RuntimeError("日线数据为空")
    last_feat = feats_all[-1]
    as_of = last_feat["date"]
    regime = classify(last_feat)
    bottom = bottoming_score(feats_all)
    P = (last_feat["high"] + last_feat["low"] + last_feat["close"]) / 3
    levels = {
        "pivot": round(P, 2), "r1": round(2 * P - last_feat["low"], 2), "s1": round(2 * P - last_feat["high"], 2),
        "r2": round(P + (last_feat["high"] - last_feat["low"]), 2), "s2": round(P - (last_feat["high"] - last_feat["low"]), 2),
        "dayHigh": round(last_feat["high"], 2), "dayLow": round(last_feat["low"], 2),
        "atrUp": round(last_feat["close"] + (last_feat["atr14"] or 0), 2), "atrDown": round(last_feat["close"] - (last_feat["atr14"] or 0), 2),
    }

    existing = load_json("latest.json", {})
    # 是否已经定稿
    expected_completed = quote["date"]
    if not in_live and not args.force and existing.get("meta", {}).get("asOf") == as_of and existing.get("meta", {}).get("quoteDate") == expected_completed:
        print(f"skip: already finalized asOf={as_of} quoteDate={expected_completed}")
        return 0

    # 5 日分时
    minute_days = fetch_5day()
    minute_days = [d for d in minute_days if d["date"] <= quote["date"]]
    days = build_days(minute_days, feats_by_date)
    latest_day = days[-1] if days else None
    if in_live:
        # 当日盘中：用 live 的 complete 规则；build_days 已用 last_hm，即当前已出现的最新分钟点
        pass

    intraday = {
        "date": latest_day["date"] if latest_day else None,
        "updatedAt": now.strftime("%Y-%m-%d %H:%M:%S"),
        "quote": {k: quote[k] for k in ("price", "prevClose", "open", "high", "low", "pct", "time", "volume", "amountWan", "date", "hm")},
        "liveSignal": latest_day["live"] if latest_day else {"status": "none"},
        "days": days,
    }
    recent_sessions = {}
    for d in days:
        recent_sessions[d["date"]] = {"regime": d["regime"], "enabled": d["regime"] in DEAD_ZONE,
                                       "hasSignal": bool(d["signals"]), "liveStatus": d["live"].get("status")}

    daily_series = []
    for f in feats_all[-180:]:
        daily_series.append({"d": f["date"][5:], "c": round(f["close"], 2),
                             "ma20": round(f["ma20"], 2) if f["ma20"] else None,
                             "ma60": round(f["ma60"], 2) if f["ma60"] else None,
                             "ma120": round(f["ma120"], 2) if f["ma120"] else None})

    state = {
        "asOf": as_of, "regime": regime, "deep": regime in DEAD_ZONE, "strategyEnabled": regime in DEAD_ZONE,
        "close": round(last_feat["close"], 2), "pct": round(last_feat["ret"] * 100, 2),
        "ma5": round(last_feat["ma5"], 2) if last_feat["ma5"] else None,
        "ma10": round(last_feat["ma10"], 2) if last_feat["ma10"] else None,
        "ma20": round(last_feat["ma20"], 2) if last_feat["ma20"] else None,
        "ma60": round(last_feat["ma60"], 2) if last_feat["ma60"] else None,
        "ma120": round(last_feat["ma120"], 2) if last_feat["ma120"] else None,
        "high250": round(last_feat["high250"], 2), "high250Date": last_feat["high250Date"],
        "dd250": round(last_feat["dd250"] * 100, 1) if last_feat["dd250"] is not None else None,
        "ret5": round(last_feat["ret5"] * 100, 2) if last_feat["ret5"] is not None else None,
        "ret20": round(last_feat["ret20"] * 100, 2) if last_feat["ret20"] is not None else None,
        "atr14": round(last_feat["atr14"], 2) if last_feat["atr14"] else None,
        "atrPct": round(last_feat["atrPct"] * 100, 2) if last_feat["atrPct"] is not None else None,
        "vol20": round(last_feat["vol20"] * 100, 1) if last_feat["vol20"] is not None else None,
        "ma20Slope": round(last_feat["ma20Slope"] * 100, 2) if last_feat["ma20Slope"] is not None else None,
        "rsi14": round(last_feat["rsi14"], 1) if last_feat["rsi14"] is not None else None,
        "volRatio": round(last_feat["v5"] / last_feat["v20"], 2) if last_feat["v20"] else None,
        "bottom": bottom, "levels": levels,
    }
    meta = {
        "symbol": SYMBOL, "name": NAME, "code": CODE,
        "generatedAt": now.strftime("%Y-%m-%d %H:%M:%S"),
        "asOf": as_of, "quoteDate": quote["date"], "mode": "intraday" if in_live else "final",
        "source": "腾讯前复权日线(800根) + 腾讯5日分时(1分钟聚合5分钟)",
    }
    latest = {
        "meta": meta, "state": state,
        "strategy": {
            "name": "右侧动量正T", "direction": "正T（先买后卖，T+1合规）",
            "params": {"bbz": STRAT["bbz"], "dev": STRAT["dev"] * 100, "target": STRAT["target"] * 100,
                       "stop": STRAT["stop"] * 100, "timeExit": "14:55", "maxPerDay": 1, "signalStart": "10:00", "signalEnd": "14:25"},
            "rule": "深跌区（距250日高回撤≥45%）+ 5分钟BBz(20,2)>1.8 且 收盘高于当日VWAP 1%以上 → 下一根5分钟开盘买入；目标+1%，止损-1%，14:55强制平T；每日最多1笔。",
            "blocked": "左侧挂单低吸、破位反T、非深跌区动量、几日波段（回测费后均为负或极不稳定，不启用）",
        },
        "intraday": intraday, "recentSessions": recent_sessions, "daily": daily_series,
    }

    # ---------------- 信号推送与历史（只处理最新交易日）
    push_state = load_json("push_state.json", {"events": {}})
    if not isinstance(push_state.get("events"), dict):
        push_state = {"events": {}}
    history = load_json("history.json", {"generatedAt": now.strftime("%Y-%m-%d %H:%M:%S"), "liveEvents": []})
    if isinstance(history, list):
        history = {"generatedAt": now.strftime("%Y-%m-%d %H:%M:%S"), "liveEvents": history}
    history.setdefault("liveEvents", [])
    live = intraday["liveSignal"]
    pushed_any = False
    if latest_day and live.get("sig") and latest_day["signals"]:
        sig = live["sig"]
        eid = event_id(latest_day["date"], sig["hm"])
        rec = push_state["events"].setdefault(eid, {"entryPushed": False, "exitPushed": False})
        # 更新 liveEvents 记录
        ev = {
            "id": eid, "date": latest_day["date"], "sigHm": sig["hm"], "sigPrice": sig["price"], "bbz": sig["bbz"], "dev": sig["dev"],
            "regime": latest_day["regime"], "status": live.get("status"), "entryHm": live.get("entryHm"), "entryPx": live.get("entryPx"),
            "target": live.get("target") or round(sig["price"] * 1.01, 2), "stop": live.get("stop") or round(sig["price"] * 0.99, 2),
            "exitHm": live.get("exitHm"), "exitPx": live.get("exitPx"), "reason": live.get("reason"), "retNet": live.get("retNet"), "pnl": live.get("pnl"),
            "source": "live",
        }
        # 仅记录监控上线后的真实交易日（>= 2027-01-01 或 asOf 之后）；历史回测由 backtest.json 展示
        if latest_day["date"] >= "2027-01-01" or in_live:
            idx = next((k for k, x in enumerate(history["liveEvents"]) if x.get("id") == eid), None)
            if idx is None:
                history["liveEvents"].append(ev)
            else:
                history["liveEvents"][idx] = ev
        push_ev = dict(live)
        push_ev["date"] = latest_day["date"]
        push_ev["regime"] = latest_day["regime"]
        # 入场推送（只在盘中；收盘后补跑不再打扰）
        if not rec.get("entryPushed") and token and not args.no_push and in_live:
            try:
                if push_entry(push_ev, quote, token):
                    rec["entryPushed"] = True; pushed_any = True
                    print("push entry ok", eid)
            except Exception as exc:  # noqa: BLE001
                print("::warning::entry push failed:", exc)
        # 离场推送
        if rec.get("entryPushed") and not rec.get("exitPushed") and live.get("status") in ("target", "stop", "time") and token and not args.no_push:
            try:
                if push_exit(push_ev, token):
                    rec["exitPushed"] = True; pushed_any = True
                    print("push exit ok", eid)
            except Exception as exc:  # noqa: BLE001
                print("::warning::exit push failed:", exc)

    # ---------------- 写文件
    history["generatedAt"] = now.strftime("%Y-%m-%d %H:%M:%S")
    if in_live:
        # 盘中仅当信号状态变化/新信号/首次运行时写 latest.json；避免每 10 分钟无意义提交
        old_sig = (existing.get("intraday", {}) or {}).get("liveSignal", {})
        def sig_key(s):
            s = s or {}
            sg = s.get("sig") or {}
            return (s.get("status"), sg.get("hm"), s.get("entryPx"), s.get("exitHm"))
        changed = (existing.get("intraday", {}).get("date") != intraday["date"]) or sig_key(old_sig) != sig_key(live) or existing.get("meta", {}).get("asOf") != as_of
        if changed or pushed_any:
            write_json("latest.json", latest)
            write_json("history.json", history)
            write_json("push_state.json", push_state)
            print("intraday write:", intraday["date"], live.get("status"), "sig=", (live.get("sig") or {}).get("hm"))
        else:
            print("intraday no change:", intraday["date"], live.get("status"))
    else:
        write_json("latest.json", latest)
        write_json("history.json", history)
        write_json("push_state.json", push_state)
        status = {"status": "current", "asOf": as_of, "expected": expected_completed,
                  "updatedAt": now.strftime("%Y-%m-%d %H:%M:%S"), "quoteDate": quote["date"]}
        write_json("status.json", status)
        print("final write: asOf", as_of, "regime", regime, "bottom", bottom.get("score"),
              "liveSignal", live.get("status"), "signal", (live.get("sig") or {}).get("hm"))
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--auto", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--no-push", action="store_true")
    args = ap.parse_args()
    DATA.mkdir(parents=True, exist_ok=True)
    raise SystemExit(run(args))


if __name__ == "__main__":
    main()
