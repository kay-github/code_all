import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock
import pandas as pd
from pulse_quality import check_morning_quotes, morning_flow, merge_ths, stock_breadth, unique_sina


class MorningQualityTest(unittest.TestCase):
    def test_duplicate_page_boundary_does_not_inflate_total(self):
        rows = pd.DataFrame([
            ["sz000001", 1, 2, 3], ["sh600001", 3, 4, 5],
            ["sz000001", 2, 3, 4], ["sz000001", 2, None, 4],
            ["sh511880", 8, 9, 10],
        ], columns=["symbol", "amount", "r0_net", "r3_net"])
        stocks = unique_sina(rows).set_index("code6")
        self.assertTrue(stocks.index.is_unique)
        self.assertEqual(float(stocks.loc["000001"]["r0_net"]), 3)
        self.assertEqual(stocks.r0_net.sum(), 7)
        rows["r0_net"] = None
        with self.assertRaises(ValueError):
            unique_sina(rows)

    def test_morning_only(self):
        def validate(stamp):
            check_morning_quotes({key: {"quote_time": stamp} for key in
                                  ("sh000001", "sz399001")}, "2026-12-25")
        validate("20261225113000")
        for stamp in ("", "20261224113000", "20261225150000", "20261225101500"):
            with self.assertRaises(ValueError):
                validate(stamp)

    def test_sample_fallback_never_fabricates_market_totals(self):
        frame = pd.DataFrame({"涨跌幅": ["-2%", "1%", "0%", "1.5%", "--"] * 1300})
        pools = {"date": "20261225", "zt_count": 24, "dt_count": 66}
        b = stock_breadth(frame, pools, "2026-12-25")
        self.assertEqual((b["up"], b["down"], b["flat"]), (2600, 1300, 1300))
        self.assertIsNone(b["suspended"])
        with self.assertRaises(ValueError):
            stock_breadth(frame, pools, "2026-12-24")
        with self.assertRaises(ValueError):
            stock_breadth(frame.head(100), pools, "2026-12-25")

    def test_overlap_with_short_codes_and_missing_amounts(self):
        cols = ["股票代码", "涨跌幅", "净额", "成交额"]
        a = pd.DataFrame([["000001", "2%", "1万", "3亿"], ["600001", "-1%", "-2万", "4亿"]], columns=cols)
        b = pd.DataFrame([[1, "3%", "3万", "4亿"], ["600001", "1%", "--", "4亿"]], columns=cols)
        result = merge_ths([a, b]).set_index("股票代码")
        self.assertEqual(result["净额"].to_dict(), {"000001": "3万", "600001": "-2万"})

    def test_top_up_uses_unique_codes_only_at_lunch(self):
        day = "2026-12-28"
        noon = lambda: datetime.fromisoformat(day + "T12:10:00")
        rows = pd.DataFrame({"股票代码": list(range(1, 5201)), "涨跌幅": "1%", "净额": "3万", "成交额": "4亿"})
        with TemporaryDirectory() as temp:
            raw = Path(temp)
            rows.iloc[:4200].to_csv(raw / "stock_flow_ths.csv", index=False)
            rows.iloc[1200:4800].to_csv(raw / "stock_flow_ths_v2_partial.csv", index=False)
            fetch = Mock(return_value=rows.iloc[3900:])
            data = morning_flow(raw, day, False, fetch, noon)
            fetch.assert_called_once_with(symbol="即时")
            self.assertEqual(data["股票代码"].nunique(), 5200)
            fetch = Mock(return_value=rows.iloc[:4200])
            with self.assertRaises(ValueError):
                morning_flow(raw, day, False, fetch, noon)
            self.assertEqual(fetch.call_count, 3)
            with self.assertRaises(ValueError):
                morning_flow(raw, day, False, fetch, lambda: datetime.fromisoformat(day+"T13:00:00"))
            self.assertEqual(fetch.call_count, 3)
            rows["资金流入净额"] = "-1亿"
            rows.to_csv(raw / "stock_flow_ths_5d.csv", index=False)
            self.assertEqual(len(morning_flow(raw, day, True, fetch, noon)), 5200)
            self.assertEqual(fetch.call_count, 3)
