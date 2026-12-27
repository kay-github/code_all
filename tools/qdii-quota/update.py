#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""美股 QDII 额度监测 · 每日采集与变化检测。

数据源（天天基金公开页面）：
  - 每只份额：https://fund.eastmoney.com/{code}.html 的「交易状态」区块
    （申购状态、单日累计购买上限、赎回状态、是否代销）
  - 每个基金系列：https://api.fund.eastmoney.com/f10/JJGG 公告列表，筛出「申购/大额」相关公告

输出（tools/qdii-quota/data/）：
  - latest.json   页面直接读取的最新快照（含系列、份额状态、事件、公告、摘要）
  - events.json   全部额度变化事件（追加写入，幂等去重）
  - history.json  每日全池状态压缩历史（用于趋势/回溯）

用法：
  python update.py                     # 正常采集（每天由 GitHub Actions 触发）
  python update.py --no-announcements  # 跳过公告抓取（调试）
"""
import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parent
POOL_PATH = BASE / "config" / "pool.json"
DATA_DIR = BASE / "data"
LATEST_PATH = DATA_DIR / "latest.json"
EVENTS_PATH = DATA_DIR / "events.json"
HISTORY_PATH = DATA_DIR / "history.json"

CN_TZ = timezone(timedelta(hours=8))
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Referer": "https://fund.eastmoney.com/",
}
MAX_EVENTS_IN_LATEST = 120
MAX_DAYS_HISTORY = 730
MAX_FAILURES = 4  # 超过则整轮失败、不写文件（避免坏数据覆盖线上）

STATE_LABEL = {
    "open": "开放申购",
    "limited": "限大额",
    "suspended": "暂停申购",
    "closed": "封闭期",
    "unknown": "暂无状态",
}
STATE_CHAR = {"open": "o", "limited": "l", "suspended": "s", "closed": "c", "unknown": "u"}

EVENT_META = {
    # type: (展示名, 方向 loosen/tighten/neutral)
    "resume": ("恢复申购", "loosen"),
    "suspend": ("暂停申购", "tighten"),
    "open_up": ("取消限购", "loosen"),
    "limit_added": ("新增限购", "tighten"),
    "limit_raise": ("放宽额度", "loosen"),
    "limit_cut": ("收紧额度", "tighten"),
    "limit_revealed": ("披露额度", "loosen"),
    "limit_hidden": ("额度未披露", "neutral"),
    "state_shift": ("状态变化", "neutral"),
    "first_seen": ("首次披露状态", "neutral"),
    "status_lost": ("状态暂缺", "neutral"),
}

ANNOUNCE_EXCLUDE = [
    "节假日", "境外主要市场", "非港股通", "销售", "代销", "费率", "投顾", "系统",
    "估值", "分红", "风险等级", "停牌", "招募说明书", "上市交易", "基金合同",
    "托管协议", "认购", "募集", "份额发售", "直销", "网上交易", "季度报告",
    "年度报告", "中期报告", "清算", "终止", "基金经理", "持有人大会", "收益分配",
    "暂停申购、赎回", "暂停申购及赎回", "暂停申购和赎回", "恢复申购、赎回",
    "申购赎回安排", "美元",
]


def log(msg):
    print(msg, flush=True)


def now_bj():
    return datetime.now(CN_TZ)


def fetch(url, timeout=20, retries=3, encoding="utf-8"):
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read().decode(encoding, "ignore")
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"fetch failed: {url}: {last}")


def load_json(path, default):
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            log(f"[warn] 读取 {path.name} 失败：{exc}")
    return default


def fmt_limit(value):
    if value is None:
        return "未披露"
    if value >= 10000:
        text = f"{value / 10000:.4f}".rstrip("0").rstrip(".")
        return f"{text}万元"
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return f"{text}元"


def state_desc(entry):
    state = entry.get("state")
    if state == "open":
        return "开放申购（不限额度）"
    if state == "limited":
        limit = entry.get("limit")
        return f"限大额 {fmt_limit(limit)}/日" if limit is not None else "限大额（额度未披露）"
    return STATE_LABEL.get(state, "未知")


# ---------------------------------------------------------------------------
# 解析：基金页交易状态
# ---------------------------------------------------------------------------
def parse_status_block(text):
    """把「交易状态」文本解析成结构化状态。

    样例：
      '暂停申购 ( 单日累计购买上限5.00元 ) 开放赎回'
      '限大额 ( 单日累计购买上限10.00元 ) 开放赎回'
      '限大额 开放赎回'
      '开放申购 开放赎回'
      '暂停申购 暂停赎回'
      '封闭期'
      ''（新份额暂无状态）
    """
    t = re.sub(r"\s+", " ", text or "").strip()
    t = t.replace("交易状态：", "").replace("交易状态:", "").strip()
    compact = t.replace(" ", "")

    limit = None
    m = re.search(r"单日累计购买上限\s*([\d,]+(?:\.\d+)?)\s*(万元|元)", t)
    if m:
        raw_num = float(m.group(1).replace(",", ""))
        limit = round(raw_num * (10000 if m.group(2) == "万元" else 1), 2)

    if "限大额" in compact:
        state = "limited"
    elif "暂停申购" in compact:
        state = "suspended"
    elif "封闭期" in compact:
        state = "closed"
    elif "开放申购" in compact:
        state = "open"
    else:
        state = "unknown"

    if "开放赎回" in compact:
        redeem = "开放赎回"
    elif "暂停赎回" in compact:
        redeem = "暂停赎回"
    elif state == "closed":
        redeem = "封闭期"
    else:
        redeem = ""

    return {"state": state, "limit": limit if state == "limited" else None, "redeem": redeem, "raw": t}


def parse_fund_page(html):
    """从基金页 HTML 解析交易状态块；结构缺失返回 None。"""
    marker = '<div class="buyWayStatic">'
    i = html.find(marker)
    if i < 0 or "交易状态" not in html[i:i + 1200]:
        return None
    block = html[i:i + 3000]
    m = re.search(r'<div class="buyWayStatic">\s*<div class="staticItem">(.*?)</div>', block, re.S)
    if not m:
        return None
    inner = m.group(1)
    text = re.sub(r"<[^>]+>", " ", inner)
    text = re.sub(r"\s+", " ", text).strip()
    if "交易状态" not in text:
        return None
    parsed = parse_status_block(text)
    head = block.split("inputMoney")[0]
    parsed["on_sale"] = "暂不开放购买" not in head
    return parsed


def fetch_fund_status(code):
    url = f"https://fund.eastmoney.com/{code}.html"
    last_err = None
    for attempt in range(3):
        try:
            html = fetch(url, timeout=20, retries=1)
            parsed = parse_fund_page(html)
            if parsed is None:
                raise RuntimeError("未找到交易状态区块（页面结构可能变化或返回了反爬页）")
            return code, parsed, None
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            time.sleep(0.8 * (attempt + 1))
    return code, None, str(last_err)


# ---------------------------------------------------------------------------
# 解析：系列公告（只保留与申购额度相关的公告）
# ---------------------------------------------------------------------------
def filter_announcements(items, code, keep=8):
    out = []
    for it in items or []:
        title = (it.get("TITLE") or "").strip()
        if not title or not re.search(r"申购|大额", title):
            continue
        if any(token in title for token in ANNOUNCE_EXCLUDE):
            continue
        out.append({
            "d": it.get("PUBLISHDATEDesc") or (it.get("PUBLISHDATE") or "")[:10],
            "t": title,
            "id": it.get("ID") or "",
            "url": f"https://fund.eastmoney.com/gonggao/{code},{it.get('ID', '')}.html",
        })
        if len(out) >= keep:
            break
    return out


def fetch_announcements(code):
    # type=5 为「基金销售」公告分类，额度/申购限制类公告都在其中，可避开公司级噪音
    url = f"https://api.fund.eastmoney.com/f10/JJGG?fundcode={code}&pageIndex=1&pageSize=50&type=5"
    text = fetch(url, timeout=20, retries=2)
    data = json.loads(text)
    return filter_announcements(data.get("Data") or [], code)


# ---------------------------------------------------------------------------
# 变化检测
# ---------------------------------------------------------------------------
def classify_change(prev, cur):
    """比较前后两次状态，返回 (type, level, ratio) 或 None。"""
    ps, cs = prev.get("state"), cur.get("state")
    pl, cl = prev.get("limit"), cur.get("limit")
    if ps == cs:
        if ps != "limited":
            return None
        if pl == cl:
            return None
        if pl is None and cl is not None:
            return "limit_revealed", "minor", None
        if pl is not None and cl is None:
            return "limit_hidden", "info", None
        if cl > pl:
            ratio = round(cl / pl, 2) if pl else None
            major = (ratio is not None and ratio >= 10) or (ratio is not None and ratio >= 5 and cl >= 100)
            return "limit_raise", "major" if major else "minor", ratio
        ratio = round(cl / pl, 2) if pl else None
        major = (ratio is not None and ratio <= 0.1) or (ratio is not None and ratio <= 0.2 and pl >= 100)
        return "limit_cut", "major" if major else "minor", ratio

    if ps == "unknown" and cs != "unknown":
        return "first_seen", "info", None
    if ps != "unknown" and cs == "unknown":
        return "status_lost", "info", None

    no_buy = ("suspended", "closed")
    buyable = ("open", "limited")
    if ps in no_buy and cs in buyable:
        return "resume", "major", None
    if ps in buyable and cs in no_buy:
        return "suspend", "major", None
    if ps == "limited" and cs == "open":
        return "open_up", "major", None
    if ps == "open" and cs == "limited":
        return "limit_added", "major", None
    return "state_shift", "info", None


def make_event(date, fund, index_name, prev, cur, change, event_id):
    etype, level, ratio = change
    label, direction = EVENT_META[etype]
    return {
        "id": event_id,
        "date": date,
        "code": fund["code"],
        "name": fund["name"],
        "family_id": fund["family_id"],
        "family": fund["family"],
        "share": fund["share"],
        "company": fund["company"],
        "index_id": fund["index_id"],
        "index": index_name,
        "type": etype,
        "label": label,
        "level": level,
        "direction": direction,
        "ratio": ratio,
        "from": {"state": prev.get("state"), "limit": prev.get("limit")},
        "to": {"state": cur.get("state"), "limit": cur.get("limit")},
        "text": f"{state_desc(prev)} → {state_desc(cur)}",
    }


def compact_state(entry):
    ch = STATE_CHAR.get(entry.get("state"), "u")
    if ch == "l":
        limit = entry.get("limit")
        return "l:?" if limit is None else f"l:{limit}"
    return ch


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def publication_content(latest, events, history):
    """Compare the complete publication except same-day generation timestamps."""
    meta = dict(latest.get("meta", {}))
    meta.pop("generated_at", None)
    # Preserve the first successful announcement check on a new date.
    if meta.get("announcements_updated_at"):
        meta["announcements_updated_at"] = meta["announcements_updated_at"][:10]
    return (dict(latest, meta=meta),
            {k: v for k, v in events.items() if k != "updated_at"},
            {k: v for k, v in history.items() if k != "updated_at"})


def run(no_announcements=False):
    now = now_bj()
    today = now.strftime("%Y-%m-%d")
    stamp = now.isoformat(timespec="seconds")

    pool = load_json(POOL_PATH, None)
    if not pool or not pool.get("funds"):
        raise SystemExit("缺少 config/pool.json，请先运行 build_pool.py")
    funds = pool["funds"]
    fund_by_code = {f["code"]: f for f in funds}
    index_by_id = {i["id"]: i for i in pool["indices"]}
    families_meta = {f["id"]: f for f in pool["families"]}

    prev_latest = load_json(LATEST_PATH, {})
    events_doc = load_json(EVENTS_PATH, {"schema": 1, "events": []})
    history_doc = load_json(HISTORY_PATH, {"schema": 1, "days": []})
    prev_events = events_doc.get("events") or []
    prev_map = {}
    if prev_latest and prev_latest.get("families"):
        for fam in prev_latest["families"]:
            for cls in fam.get("classes") or []:
                prev_map[cls["code"]] = cls
    prev_ann = {}
    if prev_latest and prev_latest.get("families"):
        for fam in prev_latest["families"]:
            prev_ann[fam["id"]] = fam.get("announcements") or []

    log(f"[run] {stamp} 开始采集 {len(funds)} 只份额 / {len(families_meta)} 个系列")

    # 1) 抓取全部份额的交易状态
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=6) as ex:
        results = list(ex.map(fetch_fund_status, [f["code"] for f in funds]))
    current = {}
    failed = []
    for code, parsed, err in results:
        if parsed is None:
            failed.append(code)
            log(f"[fail] {code} {fund_by_code[code]['name']}: {err}")
            continue
        current[code] = parsed
    log(f"[fetch] 状态 {len(current)}/{len(funds)} 成功，耗时 {time.time() - t0:.1f}s，失败 {len(failed)}")

    if len(failed) > MAX_FAILURES:
        log(f"[abort] 失败 {len(failed)} 只超过阈值 {MAX_FAILURES}，本轮不写入（保留上一版数据）")
        return 1

    # 失败份额沿用上一版快照；没有上一版则标 unknown
    stale_codes = []
    for code in failed:
        prev_cls = prev_map.get(code)
        if prev_cls and prev_cls.get("state"):
            current[code] = {
                "state": prev_cls["state"],
                "limit": prev_cls.get("limit"),
                "redeem": prev_cls.get("redeem", ""),
                "raw": prev_cls.get("raw", ""),
                "on_sale": bool(prev_cls.get("on_sale")),
                "stale": True,
            }
            stale_codes.append(code)
        else:
            current[code] = {"state": "unknown", "limit": None, "redeem": "", "raw": "", "on_sale": False, "stale": True}
            stale_codes.append(code)

    # 2) 变化检测（与上一版快照比对）
    events = list(prev_events)
    seen_ids = {e.get("id") for e in events}
    new_events = []
    for fund in funds:
        code = fund["code"]
        cur = current[code]
        prev_cls = prev_map.get(code)
        if not prev_cls:
            continue  # 首次建立基线
        prev_min = {"state": prev_cls.get("state"), "limit": prev_cls.get("limit")}
        cur_min = {"state": cur["state"], "limit": cur.get("limit")}
        change = classify_change(prev_min, cur_min)
        if not change:
            continue
        eid = f"{today}-{code}-{prev_min['state']}:{prev_min['limit']}-{cur_min['state']}:{cur_min['limit']}"
        if eid in seen_ids:
            continue
        event = make_event(today, fund, index_by_id[fund["index_id"]]["name"], prev_min, cur_min, change, eid)
        events.append(event)
        new_events.append(event)
        seen_ids.add(eid)
    log(f"[diff] 新增变化事件 {len(new_events)} 条" + (f"：{', '.join(e['code'] + ' ' + e['label'] for e in new_events)}" if new_events else ""))

    # 3) 公告（每个系列取代表代码）
    ann_by_family = dict(prev_ann)
    primary_code = {}
    for fam in pool["families"]:
        members = [f for f in funds if f["family_id"] == fam["id"]]
        if not members:
            continue
        # 优先选在售且状态正常的份额（A 类优先）
        def rank(f):
            c = current.get(f["code"], {})
            return (0 if c.get("on_sale") else 1, 0 if f["share"] in ("A", "主") else 1, f["code"])
        primary_code[fam["id"]] = sorted(members, key=rank)[0]["code"]
    ann_ok, ann_fail = 0, 0
    if not no_announcements:
        t1 = time.time()
        def task(fam):
            try:
                return fam["id"], fetch_announcements(primary_code[fam["id"]]), None
            except Exception as exc:  # noqa: BLE001
                return fam["id"], None, str(exc)
        with ThreadPoolExecutor(max_workers=4) as ex:
            for fid, items, err in ex.map(task, pool["families"]):
                if items is None:
                    ann_fail += 1
                    log(f"[warn] 公告抓取失败 {fid}: {err}")
                    continue
                ann_by_family[fid] = items
                ann_ok += 1
        log(f"[ann] 公告抓取 {ann_ok}/{len(pool['families'])} 个系列，失败 {ann_fail}，耗时 {time.time() - t1:.1f}s")

    # 4) 构建 families / summary
    events_sorted = sorted(events, key=lambda e: (e["date"], e["level"] == "major", e["id"]), reverse=True)
    today_changed_codes = {e["code"] for e in events if e["date"] == today and e.get("level") in ("major", "minor")}
    families_out = []
    for fam in pool["families"]:
        members = [f for f in funds if f["family_id"] == fam["id"]]
        if not members:
            continue
        classes = []
        for f in members:
            cur = current[f["code"]]
            classes.append({
                "code": f["code"],
                "name": f["name"],
                "share": f["share"],
                "state": cur["state"],
                "limit": cur.get("limit"),
                "redeem": cur.get("redeem", ""),
                "on_sale": bool(cur.get("on_sale")),
                "raw": cur.get("raw", ""),
                "stale": bool(cur.get("stale")),
                "changed_today": f["code"] in today_changed_codes,
                "url": f["url"],
            })

        # 系列最宽可用通道（在售份额优先；开放 > 有额度限大额 > 额度未披露 > 其他）
        def openness(cls):
            st = cls["state"]
            if st == "open":
                return (4, float("inf"))
            if st == "limited" and cls["limit"] is not None:
                return (3, cls["limit"])
            if st == "limited":
                return (2, 0)
            if st == "unknown":
                return (1, 0)
            return (0, 0)
        sold = [c for c in classes if c["on_sale"]]
        best_pool = sold or classes
        best = sorted(best_pool, key=openness, reverse=True)[0]
        class_short = best["name"]
        fam_events = [e for e in events_sorted if e.get("family_id") == fam["id"] and e.get("level") in ("major", "minor")]
        sample = classes[0]
        all_meta = [f for f in members if f.get("aum_yi") is not None]
        aum_total = round(sum(f["aum_yi"] for f in all_meta), 2) if all_meta else None
        families_out.append({
            "id": fam["id"],
            "name": fam["name"],
            "company": sample_company(members),
            "index_id": fam["index_id"],
            "index": index_by_id[fam["index_id"]]["name"],
            "index_short": index_by_id[fam["index_id"]]["short"],
            "group": index_by_id[fam["index_id"]]["group"],
            "passive": sorted({f["passive"] for f in members}),
            "track_target": members[0].get("track_target", ""),
            "benchmark": members[0].get("benchmark", ""),
            "inception": min([f["inception"] for f in members if f.get("inception")] or [""]) or None,
            "aum_yi": aum_total,
            "aum_date": max([f["aum_date"] for f in members if f.get("aum_date")] or [""]) or None,
            "managers": sorted({f.get("manager", "") for f in members if f.get("manager")}),
            "best_state": best["state"],
            "best_limit": best["limit"] if best["state"] == "limited" else None,
            "best_code": best["code"],
            "best_share": best["share"],
            "best_on_sale": bool(best["on_sale"]),
            "on_sale_classes": len(sold),
            "total_classes": len(classes),
            "class_count_open": sum(1 for c in classes if c["state"] == "open"),
            "class_count_limited": sum(1 for c in classes if c["state"] == "limited"),
            "class_count_suspended": sum(1 for c in classes if c["state"] == "suspended"),
            "changed_today": any(c["changed_today"] for c in classes),
            "last_change": fam_events[0]["date"] if fam_events else None,
            "changes_30d": sum(1 for e in fam_events if e["date"] >= (now - timedelta(days=30)).strftime("%Y-%m-%d")),
            "announcements": ann_by_family.get(fam["id"], []),
            "classes": classes,
        })

    # 统计
    all_cls = current
    counts = {k: 0 for k in STATE_LABEL}
    for c in all_cls.values():
        counts[c["state"]] = counts.get(c["state"], 0) + 1
    sold_cls = [c for c in current.values() if c.get("on_sale")]
    sold_counts = {k: 0 for k in STATE_LABEL}
    for c in sold_cls:
        sold_counts[c["state"]] = sold_counts.get(c["state"], 0) + 1

    cutoff_7 = (now - timedelta(days=6)).strftime("%Y-%m-%d")
    cutoff_30 = (now - timedelta(days=29)).strftime("%Y-%m-%d")
    quota_events = [e for e in events if e.get("level") in ("major", "minor")]
    today_events = [e for e in quota_events if e["date"] == today]
    events_7d = [e for e in quota_events if e["date"] >= cutoff_7]
    events_30d = [e for e in quota_events if e["date"] >= cutoff_30]
    majors_30d = [e for e in events if e["level"] == "major" and e["date"] >= cutoff_30]

    widest = []
    for fund in funds:
        cur = current[fund["code"]]
        if not cur.get("on_sale"):
            continue
        if cur["state"] == "open":
            rank = (2, 0)
        elif cur["state"] == "limited" and cur["limit"] is not None:
            rank = (1, cur["limit"])
        else:
            continue
        widest.append((rank, fund, cur))
    widest.sort(key=lambda x: x[0], reverse=True)
    widest_out = [{
        "code": f["code"],
        "family": f["family"],
        "share": f["share"],
        "index": index_by_id[f["index_id"]]["short"],
        "state": c["state"],
        "limit": c["limit"],
        "name": f["name"],
    } for _, f, c in widest[:6]]

    # 历史（同一天重跑则覆盖当天）
    day_summary = {
        "open": counts.get("open", 0),
        "limited": counts.get("limited", 0),
        "suspended": counts.get("suspended", 0),
        "closed": counts.get("closed", 0),
        "unknown": counts.get("unknown", 0),
        "on_sale": len(sold_cls),
        "major": sum(1 for e in events if e["level"] == "major" and e["date"] == today),
        "minor": sum(1 for e in events if e["level"] == "minor" and e["date"] == today),
    }
    day_entry = {
        "d": today,
        "s": day_summary,
        "f": {code: compact_state(current[code]) for code in sorted(current)},
    }
    days = [d for d in (history_doc.get("days") or []) if d.get("d") != today]
    days.append(day_entry)
    days.sort(key=lambda d: d["d"])
    days = days[-MAX_DAYS_HISTORY:]
    history_out = {
        "schema": 1,
        "updated_at": stamp,
        "states": {"o": "open", "l": "limited", "s": "suspended", "c": "closed", "u": "unknown"},
        "days": days,
    }

    # 汇总公告
    ann_flat = []
    for fam in families_out:
        for a in fam["announcements"]:
            ann_flat.append({
                "d": a["d"], "t": a["t"], "url": a["url"],
                "family": fam["name"], "index": fam["index_short"], "company": fam["company"],
            })
    ann_flat.sort(key=lambda x: x["d"], reverse=True)

    pool_version = pool.get("version")
    status = "partial" if stale_codes else "ok"
    latest = {
        "schema": 1,
        "meta": {
            "date": today,
            "generated_at": stamp,
            "status": status,
            "failed_codes": failed,
            "stale_codes": stale_codes,
            "pool_version": pool_version,
            "pool_size": len(funds),
            "family_count": len(families_out),
            "index_count": len(pool["indices"]),
            "days_tracked": len(days),
            "first_date": days[0]["d"] if days else today,
            "announcements_updated_at": stamp if (not no_announcements and ann_ok) else prev_latest.get("meta", {}).get("announcements_updated_at"),
            "source": "天天基金（fund.eastmoney.com）基金页交易状态 + 基金公告",
            "method": "限购额度口径为天天基金展示的「单日累计购买上限」；主动/风格漂移基金不纳入监测池",
            "schedule": "每日 08:15 / 16:15 / 20:15（北京时间）",
        },
        "criteria": pool.get("criteria", {}),
        "summary": {
            "classes": len(funds),
            "families": len(families_out),
            "on_sale_classes": len(sold_cls),
            "states": counts,
            "on_sale_states": sold_counts,
            "changed_today": len(today_events),
            "major_today": sum(1 for e in today_events if e["level"] == "major"),
            "events_7d": len(events_7d),
            "events_30d": len(events_30d),
            "major_30d": len(majors_30d),
            "widest": widest_out,
        },
        "indices": [{
            "id": idx["id"], "name": idx["name"], "short": idx["short"], "group": idx["group"],
            "classes": sum(1 for f in funds if f["index_id"] == idx["id"]),
            "families": sum(1 for fam in families_out if fam["index_id"] == idx["id"]),
            "suspended": sum(1 for f in funds if f["index_id"] == idx["id"] and current[f["code"]]["state"] in ("suspended", "closed")),
            "open": sum(1 for f in funds if f["index_id"] == idx["id"] and current[f["code"]]["state"] == "open"),
        } for idx in pool["indices"]],
        "families": families_out,
        "events": events_sorted[:MAX_EVENTS_IN_LATEST],
        "announcements": ann_flat[:30],
    }

    events_out = {"schema": 1, "updated_at": stamp, "events": events_sorted}
    if (publication_content(latest, events_out, history_out) ==
            publication_content(prev_latest, events_doc, history_doc)):
        log(f"[ok] {stamp} 同日检查完成，额度、公告和历史无变化，跳过重复发布")
        return 0
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    EVENTS_PATH.write_text(json.dumps(events_out, ensure_ascii=False, indent=1), encoding="utf-8")
    HISTORY_PATH.write_text(json.dumps(history_out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    LATEST_PATH.write_text(json.dumps(latest, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"[ok] 写入 latest.json / events.json / history.json（状态 {status}，在售 {len(sold_cls)}/{len(funds)}，"
        f"开放 {counts['open']} / 限大额 {counts['limited']} / 暂停 {counts['suspended'] + counts['closed']} / 暂无 {counts['unknown']}）")
    if stale_codes:
        log(f"[warn] 沿用上一版状态的份额：{stale_codes}")
    return 0


def sample_company(members):
    for f in members:
        if f.get("company"):
            return f["company"]
    return ""


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-announcements", action="store_true", help="跳过公告抓取")
    args = ap.parse_args()
    sys.exit(run(no_announcements=args.no_announcements))
