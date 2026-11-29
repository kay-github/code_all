import importlib.util
import unittest
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("monitor", ROOT / "monitor.py")
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)
spec = importlib.util.spec_from_file_location("analyze", ROOT / "analyze.py")
analyze = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analyze)


class MonitorRulesTest(unittest.TestCase):
    def test_double_kill_needs_both_profit_and_price(self):
        self.assertEqual(monitor.classify(20, -0.2, -0.15), "double_kill")
        self.assertNotEqual(monitor.classify(20, -0.2, 0.1), "double_kill")
        self.assertNotEqual(monitor.classify(20, -0.05, -0.15), "double_kill")

    def test_overheat_precedes_deep_pullback(self):
        self.assertEqual(monitor.classify(61, -0.3, 0.2), "overheat")
        self.assertEqual(monitor.classify(59, -0.3, 0.2), "deep_pullback")

    def test_cooling_is_not_buy_signal(self):
        self.assertEqual(monitor.classify(10, -0.3, -0.3), "double_kill")
        self.assertEqual(monitor.classify(10, -0.1, 0.1), "cooling")
    def test_decomposition_is_multiplicative(self):
        pe = pd.DataFrame([[20.0, 50.0]], index=["2024-01-02", "2025-01-02"], columns=["a", "b"])
        p = pd.DataFrame([[100.0, 100.0], [150.0, 80.0]], index=pe.index, columns=pe.columns)
        row = analyze.decompose(pe, p, pe.index[0], pe.index[-1])[0]
        self.assertAlmostEqual((1 + row["eps_return"]) * (1 + row["multiple_return"]), 1 + row["price_return"])


if __name__ == "__main__":
    unittest.main()
