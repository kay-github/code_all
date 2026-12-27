from io import BytesIO
import unittest
from unittest.mock import patch

import pandas as pd
import requests

from etf_flow_premarket import SZSE_EXPORT_HOSTS, fetch_szse_shares, normalize_szse


class ShareExportTests(unittest.TestCase):
    def test_padded_exchange_codes_and_duplicate_guard(self):
        raw = pd.DataFrame({"日期": ["2026-12-25"], "基金代码": ["158000  "],
                            "基金简称": ["ETF"], "基金份额": ["20,925,835.00"]})
        self.assertEqual(normalize_szse(raw, "20261225").ts_code.tolist(), ["158000.SZ"])
        both = pd.concat([raw, raw.assign(基金代码="158000")], ignore_index=True)
        with self.assertRaisesRegex(RuntimeError, "duplicate"):
            normalize_szse(both, "20261225")

    def workbook(self, dates, column="基金规模(份)"):
        with BytesIO() as target:
            pd.DataFrame({
                "日期": dates,
                "基金代码": ["159919"] * len(dates),
                "基金简称": ["沪深300ETF"] * len(dates),
                column: ["100,000"] * len(dates),
            }).to_excel(target, index=False, engine="openpyxl")
            response = requests.Response()
            response.status_code = 200
            response._content = target.getvalue()
            return response

    @patch("etf_flow_premarket.requests.get")
    def test_uses_second_official_host_after_connection_reset(self, get):
        get.side_effect = [requests.ConnectionError("reset"), self.workbook(["2026-11-26", "2026-11-27"])]
        health = []
        shares = fetch_szse_shares("20261126", "20261127", health)
        self.assertEqual(shares["trade_date"].tolist(), ["20261126", "20261127"])
        self.assertEqual(shares["share_wan"].tolist(), [10, 10])
        self.assertEqual([row["status"] for row in health], ["error", "ok"])
        self.assertIn(SZSE_EXPORT_HOSTS[1], get.call_args.args[0])

    @patch("etf_flow_premarket.requests.get")
    def test_refuses_missing_trading_day_or_unverified_units(self, get):
        get.side_effect = [
            self.workbook(["2026-11-26"]),
            self.workbook(["2026-11-26", "2026-11-27"], column="基金规模(万份)"),
        ]
        health = []
        with self.assertRaisesRegex(RuntimeError, "unavailable"):
            fetch_szse_shares("20261126", "20261127", health)
        self.assertEqual([row["status"] for row in health], ["error", "error"])
