import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps/top-radar/engine"))
from fetch import fetch_one


class TencentCutoffTest(unittest.TestCase):
    @patch("fetch._save", return_value=("sh688012", 1, ""))
    @patch("fetch.requests.get")
    def test_gets_the_requested_session_and_clips_any_later_bar(self, get, save):
        def respond(url, **kwargs):
            rows = []
            if "param=sh688012,day,2025-01-01," in url:
                self.assertIn(",2026-12-05,800,qfq", url)
                rows = [
                    [day, "10", "11", "12", "9", "20"]
                    for day in ("2026-12-04", "2026-12-07")
                ]
            return Mock(json=Mock(return_value={"data": {"sh688012": {"qfqday": rows}}}))

        get.side_effect = respond
        self.assertEqual(fetch_one("sh688012", "2026-12-04"), ("sh688012", 1, "", "tencent"))
        self.assertEqual(save.call_args.args[1]["date"].dt.strftime("%Y-%m-%d").tolist(), ["2026-12-04"])


if __name__ == "__main__":
    unittest.main()
