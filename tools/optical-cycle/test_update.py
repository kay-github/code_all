from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from sources import prices, quarter_before
from update import common_basket, current_evidence, financial_flags, load_json, market_data, signal


def financial(name, profit=50, margin=0, inventory=0, cash=80):
    return {"name": name, "profitYoY": profit, "priorProfitYoY": 25, "marginYoY": margin,
            "priorMarginYoY": 0, "profitQoQ": -15, "inventoryDaysYoY": inventory, "receivableDaysYoY": 0,
            "cashConversion": cash, "cashConversionYoY": -10}


class MonitorTests(unittest.TestCase):
    def setUp(self):
        self.market = {"marketWeak": True, "persistentWeak": True}

    def test_equal_weight_basket_and_quarter_boundaries(self):
        self.assertEqual(common_basket([{"a": 10, "b": 20}, {"a": 30, "b": 30}]), {"a": 100, "b": 150})
        self.assertEqual(quarter_before("2026-03-31"), "2025-12-31")

    def test_market_drop_cannot_confirm_industry_turn(self):
        level, _ = signal(self.market, [], [], [])
        self.assertEqual(level, 1)

    def test_inventory_alone_does_not_count(self):
        self.assertEqual(financial_flags(financial("A", inventory=75)), (False, False))
        self.assertEqual(financial_flags(financial("A", inventory=75, cash=20)), (False, True))

    def test_two_suppliers_outrank_same_issuer_duplication(self):
        weak = [financial("A", profit=-28, margin=-4), financial("B", profit=-31, margin=-5)]
        evidence = [{"issuer": "A", "kind": "order_cut"}, {"issuer": "A", "kind": "same_spec_price_cut"}]
        self.assertEqual(signal(self.market, weak, [], evidence)[0], 2)
        evidence[1]["issuer"] = "B"
        self.assertEqual(signal(self.market, weak, [], evidence)[0], 3)

    def test_two_buyer_cuts_can_confirm_only_with_supplier_earnings(self):
        buyers = [{"name": name, "capexYoY": -11, "priorCapexYoY": -13} for name in ("X", "Y")]
        self.assertEqual(signal(self.market, [], buyers, [])[0], 2)
        weak = [financial("A", profit=-28, margin=-4), financial("B", profit=-31, margin=-5)]
        self.assertEqual(signal(self.market, weak, buyers, [])[0], 3)

    def test_stale_or_future_evidence_cannot_enter_signal(self):
        events = [{"date": x} for x in ("2026-11-27", "2026-11-30", "2025-11-27")]
        self.assertEqual(current_evidence(events, "2026-11-29"), events[:1])

    def test_bad_market_alignment_is_rejected(self):
        stale = {"2026-11-25": 10}
        current = {"2026-11-26": 10}
        rows = {s: (stale if s == "sz300308" else current, "feed")
                for s in ("sz300308", "sz300502", "sz300394", "sz399006")}
        with self.assertRaises(ValueError):
            market_data(rows, "2026-11-26")

    def test_price_request_includes_the_cutoff_without_using_later_bars(self):
        rows = [["2026-12-03", "10", "10"], ["2026-12-04", "11", "12"], ["2026-12-05", "13", "14"]]
        payload = {"data": {"sz300308": {"hfqday": rows}}}
        with patch("sources.public_json", return_value=payload) as fetch:
            bars, source = prices("sz300308", "2026-12-03", "2026-12-04", 2)
        self.assertEqual(fetch.call_args.kwargs["params"]["param"], "sz300308,day,2026-12-03,2026-12-05,780,hfq")
        self.assertEqual(bars, {"2026-12-03": 10, "2026-12-04": 12})
        self.assertEqual(source, "腾讯证券")

    def test_price_coverage_is_checked_after_filtering_and_preserves_fallback_cutoff(self):
        payload = {"data": {"sz300502": {"hfqday": [["2026-12-05", "10", "10"]]}}}
        fallback = {"2026-12-04": 11}
        with patch("sources.public_json", return_value=payload), patch("sources.em_prices", return_value=fallback) as fetch:
            bars, source = prices("sz300502", "2026-12-03", "2026-12-04", 1)
        fetch.assert_called_once_with("0.300502", "2026-12-03", "2026-12-04", adjusted=True)
        self.assertEqual((bars, source), (fallback, "东方财富"))

    def test_wechat_entry_removed(self):
        import update
        self.assertFalse(hasattr(update, 'send_alert'))


if __name__ == "__main__":
    unittest.main()
