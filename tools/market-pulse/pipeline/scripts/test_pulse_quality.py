import unittest
import pandas as pd
from pulse_quality import check_morning_quotes, stock_breadth, unique_sina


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
