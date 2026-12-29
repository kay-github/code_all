import json
import unittest
from unittest.mock import patch

import requests

from etf_flow_premarket import download_sse_shares, fetch_sse_shares


def response(code="510300", date="2026-12-28", volume="123.45", page=1, total=1):
    result = requests.Response()
    result.status_code = 200
    result._content = json.dumps({
        "pageHelp": {"pageNo": page, "total": total},
        "result": [{"SEC_CODE": code, "SEC_NAME": "ETF", "STAT_DATE": date, "TOT_VOL": volume}],
    }).encode()
    return result


class ShanghaiShareTests(unittest.TestCase):
    @patch("etf_flow_premarket.time.sleep")
    @patch("etf_flow_premarket.requests.get")
    def test_non_json_then_success_preserves_wan_units(self, get, sleep):
        invalid = response()
        invalid._content = b"<html></html>"
        get.side_effect = [invalid, response()]
        health = []
        shares = fetch_sse_shares("20261228", health)
        self.assertEqual(shares.share_wan.tolist(), [123.45])
        self.assertEqual([entry["status"] for entry in health], ["error", "ok"])
        self.assertEqual(get.call_args.kwargs["params"]["pageHelp.pageSize"], 500)
        sleep.assert_called_once()

    @patch("etf_flow_premarket.requests.get")
    def test_page_order_and_completeness(self, get):
        get.side_effect = [response(total=2), response("510500", page=2, total=2)]
        self.assertEqual(download_sse_shares("20261228", 1).ts_code.tolist(),
                         ["510300.SH", "510500.SH"])
        self.assertEqual(get.call_args.kwargs["params"]["pageHelp.pageNo"], 2)
        for bad in (response(total=2), response(page=2, total=3), response(page=2, total=2)):
            get.side_effect = [response(total=2), bad]
            with self.assertRaises(RuntimeError):
                download_sse_shares("20261228", 1)

    @patch("etf_flow_premarket.time.sleep")
    @patch("etf_flow_premarket.requests.get")
    def test_rejects_stale_partial_or_invalid_data_after_bounded_retries(self, get, sleep):
        get.side_effect = [response(date="2026-12-25"), response(total=2), response(volume="-1")]
        with self.assertRaisesRegex(RuntimeError, "unavailable for 20261228"):
            fetch_sse_shares("20261228", [])
        self.assertEqual(get.call_count, 3)
