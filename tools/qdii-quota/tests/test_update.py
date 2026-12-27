#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""update.py 解析与变化检测的单元测试 + 模拟两日运行。

运行：python -m unittest discover -s tools/qdii-quota/tests -v
"""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import update  # noqa: E402


class PublicationTests(unittest.TestCase):
    def test_skip_only_same_day_timestamp_changes(self):
        def content(stamp, day="2026-12-25", limit=10, events=None, days=None):
            return update.publication_content(
                {"meta": {"date": day, "generated_at": stamp, "announcements_updated_at": stamp},
                 "limit": limit},
                {"updated_at": stamp, "events": events or []},
                {"updated_at": stamp, "days": days or []})
        first = content("2026-12-25T08:15")
        later = "2026-12-25T16:15"
        self.assertEqual(first, content(later))
        for change in (dict(day="2026-12-26"), dict(limit=20), dict(events=[1]), dict(days=[1])):
            self.assertNotEqual(first, content(later, **change))
        self.assertNotEqual(first, content("2026-12-24T16:15"))


class ParseStatusTests(unittest.TestCase):
    def test_limited_with_amount(self):
        r = update.parse_status_block("交易状态： 限大额 ( 单日累计购买上限10.00元 ) 开放赎回")
        self.assertEqual(r["state"], "limited")
        self.assertEqual(r["limit"], 10.0)
        self.assertEqual(r["redeem"], "开放赎回")

    def test_suspended_keeps_limit_out_of_quota(self):
        r = update.parse_status_block("暂停申购 ( 单日累计购买上限5.00元 ) 开放赎回")
        self.assertEqual(r["state"], "suspended")
        self.assertIsNone(r["limit"])

    def test_limited_without_amount(self):
        r = update.parse_status_block("限大额 开放赎回")
        self.assertEqual(r["state"], "limited")
        self.assertIsNone(r["limit"])

    def test_open(self):
        r = update.parse_status_block("开放申购 开放赎回")
        self.assertEqual(r["state"], "open")
        self.assertIsNone(r["limit"])

    def test_closed_and_blank(self):
        self.assertEqual(update.parse_status_block("封闭期")["state"], "closed")
        self.assertEqual(update.parse_status_block("")["state"], "unknown")

    def test_wan_yuan_unit(self):
        r = update.parse_status_block("暂停申购 ( 单日累计购买上限1.00万元 ) 暂停赎回")
        self.assertEqual(r["state"], "suspended")
        self.assertEqual(r["redeem"], "暂停赎回")

    def test_parse_fund_page_and_on_sale(self):
        sold = '<div class="buyWayStatic"><div class="staticItem"><span class="itemTit">交易状态：</span><span class="staticCell">限大额  (<span>单日累计购买上限10.00元</span>)</span><span class="staticCell">开放赎回</span></div><div class="staticItem inputMoney"></div>'
        not_sold = '<div class="buyWayStatic"><div class="staticItem"> <span class="itemTit">交易状态：</span><span class="staticCell">限大额  </span><span class="staticCell">开放赎回</span></div><div class="staticItem"><span class="staticCell">该基金暂不开放购买，你可</span></div><div class="staticItem inputMoney"></div>'
        a = update.parse_fund_page(sold)
        b = update.parse_fund_page(not_sold)
        self.assertEqual(a["limit"], 10.0)
        self.assertTrue(a["on_sale"])
        self.assertEqual(b["state"], "limited")
        self.assertFalse(b["on_sale"])
        self.assertIsNone(update.parse_fund_page("<html>antibot</html>"))


class ClassifyTests(unittest.TestCase):
    def cls(self, state, limit=None):
        return {"state": state, "limit": limit}

    def test_no_change(self):
        self.assertIsNone(update.classify_change(self.cls("limited", 10), self.cls("limited", 10)))
        self.assertIsNone(update.classify_change(self.cls("open"), self.cls("open")))

    def test_resume_and_suspend_are_major(self):
        self.assertEqual(update.classify_change(self.cls("suspended"), self.cls("limited", 100))[:2], ("resume", "major"))
        self.assertEqual(update.classify_change(self.cls("limited", 10), self.cls("suspended"))[:2], ("suspend", "major"))

    def test_open_up_and_limit_added(self):
        self.assertEqual(update.classify_change(self.cls("limited", 100), self.cls("open"))[:2], ("open_up", "major"))
        self.assertEqual(update.classify_change(self.cls("open"), self.cls("limited", 100))[:2], ("limit_added", "major"))

    def test_limit_raise_levels(self):
        self.assertEqual(update.classify_change(self.cls("limited", 10), self.cls("limited", 1000))[:2], ("limit_raise", "major"))
        self.assertEqual(update.classify_change(self.cls("limited", 20), self.cls("limited", 100))[:2], ("limit_raise", "major"))  # 5倍且新额度>=100
        self.assertEqual(update.classify_change(self.cls("limited", 10), self.cls("limited", 20))[:2], ("limit_raise", "minor"))

    def test_limit_cut_levels(self):
        self.assertEqual(update.classify_change(self.cls("limited", 1000), self.cls("limited", 10))[:2], ("limit_cut", "major"))
        self.assertEqual(update.classify_change(self.cls("limited", 500), self.cls("limited", 200))[:2], ("limit_cut", "minor"))
        self.assertEqual(update.classify_change(self.cls("limited", 50), self.cls("limited", 5))[:2], ("limit_cut", "major"))  # -90%

    def test_unknown_transitions_are_info(self):
        self.assertEqual(update.classify_change(self.cls("unknown"), self.cls("limited", 10))[:2], ("first_seen", "info"))
        self.assertEqual(update.classify_change(self.cls("open"), self.cls("unknown"))[:2], ("status_lost", "info"))


class AnnouncementFilterTests(unittest.TestCase):
    def test_filters_quota_announcements(self):
        items = [
            {"TITLE": "关于国泰纳斯达克100指数证券投资基金恢复申购及定期定额投资业务(限制大额)的公告", "PUBLISHDATEDesc": "2026-12-12", "ID": "A1"},
            {"TITLE": "关于旗下部分基金2026年11月26日暂停申购、赎回、转换、定期定额投资业务的提示性公告", "PUBLISHDATEDesc": "2026-11-23", "ID": "A2"},
            {"TITLE": "关于华安纳斯达克100ETF联接(QDII)暂停申购及定期定额投资的公告", "PUBLISHDATEDesc": "2026-10-20", "ID": "A3"},
            {"TITLE": "关于暂停部分基金销售机构办理旗下基金相关销售业务的公告", "PUBLISHDATEDesc": "2026-10-01", "ID": "A4"},
            {"TITLE": "关于广发纳斯达克100ETF联接(QDII)美元份额暂停申购的公告", "PUBLISHDATEDesc": "2026-09-10", "ID": "A5"},
        ]
        out = update.filter_announcements(items, "015299")
        self.assertEqual([x["id"] for x in out], ["A1", "A3"])
        self.assertTrue(out[0]["url"].startswith("https://fund.eastmoney.com/gonggao/015299,A1"))


class EndToEndSimulationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="qdii_test_"))
        shutil.copytree(BASE / "config", self.tmp / "config")
        self._orig = (update.POOL_PATH, update.DATA_DIR, update.LATEST_PATH, update.EVENTS_PATH, update.HISTORY_PATH, update.now_bj, update.fetch_fund_status)
        update.POOL_PATH = self.tmp / "config" / "pool.json"
        update.DATA_DIR = self.tmp / "data"
        update.LATEST_PATH = update.DATA_DIR / "latest.json"
        update.EVENTS_PATH = update.DATA_DIR / "events.json"
        update.HISTORY_PATH = update.DATA_DIR / "history.json"

    def tearDown(self):
        (update.POOL_PATH, update.DATA_DIR, update.LATEST_PATH, update.EVENTS_PATH, update.HISTORY_PATH, update.now_bj, update.fetch_fund_status) = self._orig
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_two_day_change_detection_and_idempotency(self):
        pool = json.loads((BASE / "config" / "pool.json").read_text(encoding="utf-8"))
        # 只保留 5 只份额（同时验证失败阈值：全部失败 5 > 4）
        keep = {"016452", "040046", "270042", "161130", "050025"}
        pool["funds"] = [f for f in pool["funds"] if f["code"] in keep]
        update.POOL_PATH.write_text(json.dumps(pool, ensure_ascii=False), encoding="utf-8")

        statuses = {
            "016452": {"state": "limited", "limit": 10.0, "redeem": "开放赎回", "raw": "限大额 (单日累计购买上限10.00元) 开放赎回", "on_sale": True},
            "040046": {"state": "suspended", "limit": None, "redeem": "开放赎回", "raw": "暂停申购 (单日累计购买上限5.00元) 开放赎回", "on_sale": True},
            "270042": {"state": "limited", "limit": 5.0, "redeem": "开放赎回", "raw": "限大额 (单日累计购买上限5.00元) 开放赎回", "on_sale": True},
            "161130": {"state": "suspended", "limit": None, "redeem": "开放赎回", "raw": "暂停申购 (单日累计购买上限10.00元) 开放赎回", "on_sale": True},
            "050025": {"state": "suspended", "limit": None, "redeem": "开放赎回", "raw": "暂停申购 (单日累计购买上限100.00元) 开放赎回", "on_sale": True},
        }
        import datetime as dt
        update.now_bj = lambda: dt.datetime(2026, 12, 16, 8, 15, tzinfo=update.CN_TZ)
        update.fetch_fund_status = lambda code: (code, dict(statuses[code]), None)
        self.assertEqual(update.run(no_announcements=True), 0)
        d1 = json.loads(update.LATEST_PATH.read_text(encoding="utf-8"))
        self.assertEqual(d1["meta"]["date"], "2026-12-16")
        self.assertEqual(len(d1["events"]), 0)
        self.assertEqual(len(json.loads(update.HISTORY_PATH.read_text(encoding="utf-8"))["days"]), 1)

        # 次日：016452 取消限购（open_up 重大）；040046 恢复申购 100元/日（resume 重大）；270042 5→20（minor）
        statuses["016452"].update({"state": "open", "limit": None})
        statuses["040046"].update({"state": "limited", "limit": 100.0})
        statuses["270042"].update({"limit": 20.0})
        update.now_bj = lambda: dt.datetime(2026, 12, 17, 8, 15, tzinfo=update.CN_TZ)
        self.assertEqual(update.run(no_announcements=True), 0)
        ev = json.loads(update.EVENTS_PATH.read_text(encoding="utf-8"))["events"]
        by_code = {e["code"]: e for e in ev}
        self.assertEqual(by_code["016452"]["type"], "open_up")
        self.assertEqual(by_code["016452"]["level"], "major")
        self.assertEqual(by_code["040046"]["type"], "resume")
        self.assertEqual(by_code["270042"]["type"], "limit_raise")
        self.assertEqual(by_code["270042"]["level"], "minor")
        d2 = json.loads(update.LATEST_PATH.read_text(encoding="utf-8"))
        self.assertEqual(d2["summary"]["changed_today"], 3)
        self.assertEqual(d2["summary"]["major_today"], 2)
        self.assertEqual(d2["meta"]["days_tracked"], 2)
        self.assertTrue(any(c["changed_today"] for f in d2["families"] for c in f["classes"] if c["code"] == "016452"))

        # 同一天重跑：不重复记事件、不重复加历史
        update.now_bj = lambda: dt.datetime(2026, 12, 17, 16, 15, tzinfo=update.CN_TZ)
        self.assertEqual(update.run(no_announcements=True), 0)
        ev2 = json.loads(update.EVENTS_PATH.read_text(encoding="utf-8"))["events"]
        self.assertEqual(len(ev2), 3)
        self.assertEqual(len(json.loads(update.HISTORY_PATH.read_text(encoding="utf-8"))["days"]), 2)

        # 抓取失败阈值：超过 4 只才中止
        update.fetch_fund_status = lambda code: (code, None, "boom")
        self.assertEqual(update.run(no_announcements=True), 1)


if __name__ == "__main__":
    unittest.main()
