import json
from pathlib import Path
import unittest

from build import HORIZONS, event_values, phase, surrounding, value_at


class PhaseResearchTests(unittest.TestCase):
    def test_saved_horizons_count_closes_instead_of_calendar_days(self):
        path = Path(__file__).resolve().parents[1] / "data" / "phase-research.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        for sample in data["phases"].values():
            closes = data["series"][sample["group"]]
            trough_position = next(i for i, row in enumerate(closes) if row[0] == sample["low"])
            for n in HORIZONS:
                row = sample["windows"][str(n)]
                if trough_position + n >= len(closes):
                    self.assertIsNone(row)
                else:
                    date, close = closes[trough_position + n]
                    self.assertEqual(row["date"], date)
                    self.assertAlmostEqual(row["return"], 100 * (close / sample["lowLevel"] - 1), delta=0.005)
        self.assertEqual(data["phases"]["optical"]["elapsed"], 5)
        self.assertEqual(data["phases"]["optical"]["windows"]["5"]["date"], data["comparisonDate"])

    def test_phase_uses_prespecified_peak_window(self):
        points = {"2026-01-05": 140, "2026-01-06": 120, "2026-01-07": 100, "2026-01-08": 80}
        result = phase(points, "test", "pv", "2026-01-06", "2026-01-07", "2026-01-08")
        self.assertEqual((result["peak"], result["low"]), ("2026-01-06", "2026-01-08"))
        self.assertIsNone(result["windows"]["5"])

    def test_disclosure_window_uses_same_strictly_surrounding_index_dates(self):
        series = {"pv": {"2026-11-25": 100, "2026-11-26": 104, "2026-11-27": 107}}
        values = {"601012": {"2026-11-25": {"pe": 22}, "2026-11-26": {"pe": 23}}}
        event = event_values({"group": "pv", "date": "2026-11-26"}, series, values)
        self.assertEqual((event["indexBefore"], event["indexAfter"]), ("2026-11-25", "2026-11-27"))
        self.assertEqual(event["indexReturn"], 7)
        self.assertEqual(event["before"], {"pe": 22})
        self.assertIsNone(event["after"])
        self.assertEqual(surrounding(sorted(series["pv"]), "2026-11-28"), ("2026-11-27", None))

    def test_valuation_uses_disclosed_earnings_and_synchronous_hong_kong_close(self):
        reports = {"300308": [
            {"date": "2026-08-27", "period": "2026Q1", "inputs": [100], "source": ""},
            {"date": "2026-08-31", "period": "2026H1", "inputs": [100, 70, 50], "source": ""},
        ]}
        shares = 1_062_675_000
        h_close = {"2026-08-31": 200}
        fx = {"2026-08-31": 0.9}
        valuation = value_at("300308", "2026-08-31", (100, shares), reports, h_close, fx)
        self.assertEqual(valuation["aShares"], 1_000_000_000)
        self.assertEqual(valuation["hShares"], 62_675_000)
        self.assertAlmostEqual(valuation["marketCap"], 1_112.82)
        self.assertEqual(valuation["ttm"], 100)
        self.assertEqual(valuation["pe"], 11.13)
        next_close = value_at("300308", "2026-09-01", (100, shares), reports, h_close, fx)
        self.assertEqual(next_close["ttm"], 120)
        self.assertIsNone(next_close["marketCap"])
        self.assertIsNone(next_close["pe"])

    def test_valuation_keeps_profit_and_cap_when_pe_is_undefined(self):
        reports = {"601012": [{"date": "2024-10-31", "period": "2024Q3", "inputs": [-5], "source": ""}]}
        valuation = value_at("601012", "2024-11-01", (20, 100_000_000), reports, {}, {})
        self.assertEqual(valuation["marketCap"], 20)
        self.assertEqual(valuation["ttm"], -5)
        self.assertIsNone(valuation["pe"])


if __name__ == "__main__":
    unittest.main()
