#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""构建「美股 QDII 额度监测」的不漂移基金池（config/pool.json）。

纳入标准（口径见页面「监测口径」）：
  1. 类型为 指数型-海外股票 / QDII-FOF，且为人民币份额（剔除美元现汇/现钞）；
  2. 跟踪标的明确为美股指数：纳斯达克100 / 标普500 / 纳斯达克科技 /
     标普500信息科技 / 标普500等权重 / 标普100等权重；
  3. 剔除场内 ETF（159xxx/513xxx，无场外申购限额概念）；
  4. 剔除主动管理 QDII（无跟踪标的，存在风格漂移可能，例如景顺长城全球半导体芯片）。

用法：
  python build_pool.py            # 抓取天天基金列表 + 每只基金基本概况，生成 config/pool.json
  python build_pool.py --check    # 只检查现有 pool.json 是否与候选全集一致（发现新增份额）
"""
import argparse
import json
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from pathlib import Path

BASE = Path(__file__).resolve().parent
POOL_PATH = BASE / "config" / "pool.json"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Referer": "https://fund.eastmoney.com/",
}
CN_TZ = timezone(timedelta(hours=8))

INDEX_PATTERNS = [
    # (id, 展示名, 简称, 分组, 顺序, 跟踪标的/基准匹配)
    ("ndx100", "纳斯达克100", "纳指100", "核心宽基", 1),
    ("sp500", "标普500", "标普500", "核心宽基", 2),
    ("ndx_tech", "纳斯达克科技", "纳指科技", "科技主题", 3),
    ("sp_info_tech", "标普500信息科技", "标普信息科技", "科技主题", 4),
    ("sp500_ew", "标普500等权重", "标普500等权", "扩展观察", 5),
    ("sp100_ew", "标普100等权重", "标普100等权", "扩展观察", 6),
]

# 27 个基金系列的展示名与稳定 id（按基金全称唯一匹配）。
FAMILIES = [
    ("大成纳斯达克100交易型开放式指数证券投资基金联接基金(QDII)", "dacheng-ndx100", "大成纳斯达克100ETF联接(QDII)", "ndx100"),
    ("博时标普500交易型开放式指数证券投资基金联接基金", "boshi-sp500", "博时标普500ETF联接", "sp500"),
    ("广发纳斯达克100交易型开放式指数证券投资基金联接基金(QDII)", "guangfa-ndx100", "广发纳斯达克100ETF联接(QDII)", "ndx100"),
    ("天弘标普500发起式证券投资基金(QDII-FOF)", "tianhong-sp500", "天弘标普500发起(QDII-FOF)", "sp500"),
    ("大成标普500等权重指数证券投资基金", "dacheng-sp500ew", "大成标普500等权重指数(QDII)", "sp500_ew"),
    ("建信纳斯达克100指数型证券投资基金(QDII)", "jianxin-ndx100", "建信纳斯达克100指数(QDII)", "ndx100"),
    ("易方达标普500指数证券投资基金(LOF)", "efangda-sp500", "易方达标普500指数(LOF)", "sp500"),
    ("易方达标普信息科技指数证券投资基金(LOF)", "efangda-spitech", "易方达标普信息科技指数(LOF)", "sp_info_tech"),
    ("易方达纳斯达克100交易型开放式指数证券投资基金联接基金(LOF)", "efangda-ndx100", "易方达纳斯达克100ETF联接(LOF)", "ndx100"),
    ("华安纳斯达克100交易型开放式指数证券投资基金联接基金(QDII)", "huaan-ndx100", "华安纳斯达克100ETF联接(QDII)", "ndx100"),
    ("华夏纳斯达克100交易型开放式指数证券投资基金发起式联接基金(QDII)", "huaxia-ndx100", "华夏纳斯达克100ETF发起式联接(QDII)", "ndx100"),
    ("博时纳斯达克100交易型开放式指数证券投资基金发起式联接基金(QDII)", "boshi-ndx100", "博时纳斯达克100ETF发起式联接(QDII)", "ndx100"),
    ("南方纳斯达克100指数发起式证券投资基金(QDII)", "nanfang-ndx100", "南方纳斯达克100指数发起(QDII)", "ndx100"),
    ("嘉实纳斯达克100交易型开放式指数证券投资基金发起式联接基金(QDII)", "jiashi-ndx100", "嘉实纳斯达克100ETF发起联接(QDII)", "ndx100"),
    ("国泰标普500交易型开放式指数证券投资基金发起式联接基金(QDII)", "guotai-sp500", "国泰标普500ETF发起联接(QDII)", "sp500"),
    ("景顺长城纳斯达克科技市值加权交易型开放式指数证券投资基金发起式联接基金(QDII)", "jingshun-ndxtech", "景顺长城纳斯达克科技ETF联接(QDII)", "ndx_tech"),
    ("摩根标普500指数型发起式证券投资基金(QDII)", "morgan-sp500", "摩根标普500指数(QDII)", "sp500"),
    ("天弘纳斯达克100指数型发起式证券投资基金(QDII)", "tianhong-ndx100", "天弘纳斯达克100指数发起(QDII)", "ndx100"),
    ("华夏标普500交易型开放式指数证券投资基金发起式联接基金(QDII)", "huaxia-sp500", "华夏标普500ETF发起式联接(QDII)", "sp500"),
    ("汇添富纳斯达克100交易型开放式指数证券投资基金发起式联接基金(QDII)", "huitianfu-ndx100", "汇添富纳斯达克100ETF发起式联接(QDII)", "ndx100"),
    ("摩根纳斯达克100指数型发起式证券投资基金(QDII)", "morgan-ndx100", "摩根纳斯达克100指数(QDII)", "ndx100"),
    ("万家纳斯达克100指数型发起式证券投资基金(QDII)", "wanjia-ndx100", "万家纳斯达克100指数发起式(QDII)", "ndx100"),
    ("华泰柏瑞纳斯达克100交易型开放式指数证券投资基金发起式联接基金(QDII)", "huataibairui-ndx100", "华泰柏瑞纳斯达克100ETF发起式联接(QDII)", "ndx100"),
    ("招商纳斯达克100交易型开放式指数证券投资基金发起式联接基金(QDII)", "zhaoshang-ndx100", "招商纳斯达克100ETF发起式联接(QDII)", "ndx100"),
    ("宝盈纳斯达克100指数型发起式证券投资基金(QDII)", "baoying-ndx100", "宝盈纳斯达克100指数发起(QDII)", "ndx100"),
    ("国泰纳斯达克100指数证券投资基金", "guotai-ndx100", "国泰纳斯达克100指数", "ndx100"),
    ("长信美国标准普尔100等权重指数增强型证券投资基金", "changxin-sp100ew", "长信标普100等权重指数", "sp100_ew"),
]

NAME_KEYWORDS = ["纳斯达克100", "纳指100", "标普500", "纳斯达克科技", "标普信息科技", "标普100等"]
EXCLUDE_NAME_TOKENS = ["美元", "美钞", "美汇", "现汇", "现钞"]
SHARE_STRIP_TOKENS = ["(QDII-LOF)", "(QDII-FOF)", "(QDII)", "(人民币)", "（人民币）", "人民币"]
SHARE_ORDER = {"A": 1, "C": 2, "E": 3, "D": 4, "F": 5, "I": 6, "T": 7, "主": 8}


def fetch(url, timeout=25, retries=3, encoding="utf-8"):
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            return urllib.request.urlopen(req, timeout=timeout).read().decode(encoding, "ignore")
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"fetch failed: {url}: {last}")


def load_fund_list():
    text = fetch("https://fund.eastmoney.com/js/fundcode_search.js", timeout=40)
    m = re.search(r"var\s+r\s*=\s*(\[.*\])\s*;?", text, re.S)
    if not m:
        raise RuntimeError("fundcode_search.js 结构变化，未能解析基金列表")
    return json.loads(m.group(1))


def is_listed_etf(code):
    return code.startswith(("159", "513", "512", "511", "560", "561", "562", "563", "588", "589"))


def candidates(fund_list):
    out = []
    for row in fund_list:
        code, name, ftype = row[0], row[2], row[3]
        if ftype not in ("指数型-海外股票", "QDII-FOF"):
            continue
        if not any(k in name for k in NAME_KEYWORDS):
            continue
        if any(k in name for k in EXCLUDE_NAME_TOKENS):
            continue
        if is_listed_etf(code):
            continue
        out.append({"code": code, "list_name": name, "list_type": ftype})
    return sorted(out, key=lambda x: x["code"])


def parse_jbgk(html):
    i = html.find('<table class="info')
    j = html.find("</table>", i) if i >= 0 else -1
    if i < 0 or j < 0:
        return {}
    table = html[i:j]
    out = {}
    for k, v in re.findall(r"<th>(.*?)</th>\s*<td[^>]*>(.*?)(?=<th>|</tr>)", table, re.S):
        key = re.sub(r"<[^>]+>", "", k).strip()
        val = re.sub(r"<[^>]+>", " ", v)
        val = re.sub(r"\s+", " ", val).replace("&nbsp;", " ").strip()
        out[key] = val
    return out


def parse_aum(text):
    m = re.search(r"([\d.]+)\s*亿元.*?截止至[：:]\s*(\d{4})年(\d{2})月(\d{2})日", text or "")
    if m:
        return float(m.group(1)), f"{m.group(2)}-{m.group(3)}-{m.group(4)}"
    m = re.search(r"([\d.]+)\s*万元", text or "")
    if m:
        return round(float(m.group(1)) / 10000, 4), None
    return None, None


def parse_inception(text):
    m = re.search(r"(\d{4})年(\d{2})月(\d{2})日", text or "")
    return f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else None


def share_label(short_name):
    t = short_name
    for token in SHARE_STRIP_TOKENS:
        t = t.replace(token, "")
    t = t.strip()
    m = re.search(r"([A-Z])$", t)
    return m.group(1) if m else "主"


def family_lookup(full_name):
    for key, fid, display, index_id in FAMILIES:
        if key == full_name:
            return fid, display, index_id
    # 兜底：按前缀包含匹配（防止基金全称年份后缀差异）
    for key, fid, display, index_id in FAMILIES:
        if full_name.startswith(key) or key.startswith(full_name):
            return fid, display, index_id
    raise KeyError(f"未登记的基金系列：{full_name}")


def build():
    fund_list = load_fund_list()
    cand = candidates(fund_list)
    print(f"[pool] 候选人民币份额 {len(cand)} 只（剔除美元份额与场内 ETF 后）")

    def fetch_one(item):
        code = item["code"]
        html = fetch(f"https://fundf10.eastmoney.com/jbgk_{code}.html")
        return item, parse_jbgk(html)

    with ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(fetch_one, cand))

    funds, missing = [], []
    seen_families = set()
    for item, info in results:
        code = item["code"]
        if not info.get("基金全称"):
            missing.append(code)
            continue
        fid, display, index_id = family_lookup(info["基金全称"])
        seen_families.add(fid)
        aum, aum_date = parse_aum(info.get("净资产规模", ""))
        share = share_label(info.get("基金简称") or item["list_name"])
        track = info.get("跟踪标的", "").strip()
        ftype = item["list_type"]
        passive = "指数"
        if "增强" in info["基金全称"]:
            passive = "指数增强"
        elif ftype == "QDII-FOF":
            passive = "指数FOF"
            if not track or track.startswith("该基金无跟踪标的"):
                track = "标普500指数（通过标普500指数基金/ETF跟踪）"
        funds.append({
            "code": code,
            "name": info.get("基金简称") or item["list_name"],
            "family_id": fid,
            "family": display,
            "share": share,
            "company": info.get("基金管理人", ""),
            "index_id": index_id,
            "type": ftype,
            "passive": passive,
            "track_target": track,
            "benchmark": info.get("业绩比较基准", ""),
            "inception": parse_inception(info.get("成立日期/规模", "")),
            "aum_yi": aum,
            "aum_date": aum_date,
            "manager": info.get("基金经理人", ""),
            "url": f"https://fund.eastmoney.com/{code}.html",
        })

    if missing:
        raise RuntimeError(f"基本概况抓取失败：{missing}")
    if len(funds) != len(cand):
        raise RuntimeError("基金数量与候选不一致")

    # 系列 id 必须在 FAMILIES 中登记
    known_ids = {f[1] for f in FAMILIES}
    unknown_fams = seen_families - known_ids
    if unknown_fams:
        raise RuntimeError(f"出现未登记基金系列：{unknown_fams}")

    family_order = {f[1]: i for i, f in enumerate(FAMILIES)}
    index_order = {row[0]: row[4] for row in INDEX_PATTERNS}
    funds.sort(key=lambda x: (index_order[x["index_id"]], family_order[x["family_id"]], SHARE_ORDER.get(x["share"], 99), x["code"]))

    now = datetime.now(CN_TZ)
    pool = {
        "schema": 1,
        "version": now.strftime("%Y-%m-%d"),
        "generated_at": now.isoformat(timespec="seconds"),
        "source": "天天基金（fund.eastmoney.com）基金列表 + 基金基本概况",
        "criteria": {
            "summary": "只监测跟踪明确美股指数、持仓不会因基金经理更换而漂移的场外 QDII 人民币份额",
            "include": [
                "类型为 指数型-海外股票 或 QDII-FOF 的人民币份额",
                "跟踪标的明确为：纳斯达克100、标普500、纳斯达克科技、标普500信息科技、标普500等权重、标普100等权重",
                "场外份额（含 LOF 场外代码），可直接按单日申购限额申赎",
            ],
            "exclude": [
                "主动管理 QDII：持仓由基金经理决定，可能随人员/策略变化而漂移",
                "美元现汇/现钞/美汇份额（与人民币份额同一基金，额度通常共用，且多数渠道不代销）",
                "场内 ETF（159xxx/513xxx 等，无场外单日申购限额概念）",
            ],
            "excluded_examples": [
                {"code": "501225", "name": "景顺长城全球半导体芯片股票A(QDII-LOF)", "type": "QDII-普通股票", "reason": "主动管理，跟踪标的为「无」，基准 70% 费城半导体 + 20% 中证芯片"},
                {"code": "017436", "name": "华宝纳斯达克精选股票发起式(QDII)A", "type": "QDII-普通股票", "reason": "名称含纳斯达克但为主动选股，持仓可偏离指数"},
                {"code": "005698", "name": "华夏全球科技先锋混合(QDII)A", "type": "QDII-混合偏股", "reason": "主动管理，全球科技选股，无固定跟踪指数"},
                {"code": "006373", "name": "国富全球科技互联混合(QDII)人民币A", "type": "QDII-混合偏股", "reason": "主动管理，全球科技选股，无固定跟踪指数"},
                {"code": "000043", "name": "嘉实美国成长股票人民币", "type": "QDII-普通股票", "reason": "主动管理，美国成长股选股，无固定跟踪指数"},
            ],
        },
        "indices": [
            {"id": row[0], "name": row[1], "short": row[2], "group": row[3], "order": row[4]}
            for row in INDEX_PATTERNS
        ],
        "families": [
            {"id": fid, "name": display, "index_id": index_id}
            for _, fid, display, index_id in FAMILIES
        ],
        "funds": funds,
    }
    POOL_PATH.parent.mkdir(parents=True, exist_ok=True)
    POOL_PATH.write_text(json.dumps(pool, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[pool] 写入 {POOL_PATH}：{len(funds)} 个份额 / {len(seen_families)} 个系列 / {len(INDEX_PATTERNS)} 个指数")
    return pool


def check():
    fund_list = load_fund_list()
    cand = {x["code"]: x for x in candidates(fund_list)}
    if not POOL_PATH.exists():
        print("[check] pool.json 不存在，请先运行 build_pool.py")
        return 1
    pool = json.loads(POOL_PATH.read_text(encoding="utf-8"))
    in_pool = {f["code"] for f in pool["funds"]}
    new = sorted(set(cand) - in_pool)
    gone = sorted(in_pool - set(cand))
    print(f"[check] 候选 {len(cand)} / 池内 {len(in_pool)} / 新增 {len(new)} / 消失 {len(gone)}")
    for c in new:
        print(f"  NEW  {c} {cand[c]['list_name']} ({cand[c]['list_type']})")
    for c in gone:
        print(f"  GONE {c}")
    return 0 if not new and not gone else 2


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="检查候选全集与 pool.json 的差异")
    args = ap.parse_args()
    if args.check:
        sys.exit(check())
    build()
