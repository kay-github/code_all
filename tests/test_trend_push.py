import importlib.util
import json
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


class TrendPushTest(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / "tools/trend-signals/update.py"
        spec = importlib.util.spec_from_file_location("trend_update", path)
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)

    @patch.dict(os.environ, PUSHPLUS_TOKEN="dummy", MONITOR_SECRET="dummy")
    @patch("urllib.request.urlopen")
    def test_no_relay_or_next_message_on_account_restriction(self, send):
        send.return_value.read.return_value = b'{"code":900}'
        self.assertFalse(self.module.push_plus("A", "text"))
        self.assertFalse(self.module.push_plus("B", "text"))
        self.assertEqual(send.call_count, 1)

    @patch.dict(os.environ, PUSHPLUS_TOKEN="dummy", MONITOR_SECRET="dummy")
    @patch("urllib.request.urlopen")
    def test_transport_failure_still_uses_relay(self, send):
        response = Mock()
        response.read.return_value = json.dumps({"ok": True}).encode()
        send.side_effect = [ConnectionError(), response]
        self.assertTrue(self.module.push_plus("A", "text"))
        self.assertEqual(send.call_count, 2)


if __name__ == "__main__":
    unittest.main()
