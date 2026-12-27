import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps/top-radar/engine"))
import push


class RadarPushTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)
        for context in (patch("builtins.print"),
                        patch.object(push, "DATA", self.data),
                        patch.object(push, "REGISTRY", self.data / "registry.json"),
                        patch.object(sys, "argv", ["push.py"]),
                        patch.dict(push.os.environ, {"MONITOR_SECRET": "mock"})):
            context.start()
            self.addCleanup(context.stop)
        self.row = dict(id="sample", name="测试板块", enabled=True, status="ok", tier=3,
                        as_of="2026-12-25", idx=1, R=80, action="测试")
        self.save("registry", {})
        self.save("_prev_summary", {"sectors": [dict(self.row, tier=0)]})
        self.save("summary", {"sectors": [self.row]})
        self.save("escape_shadow", {"sectors": [dict(self.row, state="warn", escape_push=True)]})

    def save(self, name, obj):
        (self.data / (name + ".json")).write_text(json.dumps(obj), encoding="utf-8")

    @patch("push.requests.post")
    def test_retry_only_unconfirmed_notification(self, post):
        success = Mock(status_code=200, **{"json.return_value": {"ok": True}})
        post.side_effect = [Mock(status_code=503), success, success]
        push.main()
        self.save("_prev_summary", {"sectors": [self.row]})
        push.main()
        push.main()
        titles = [c.kwargs["json"]["title"].split(" · ")[0] for c in post.call_args_list]
        self.assertEqual(titles, ["逃顶雷达", "逃命顶", "逃顶雷达"])

    @patch("push.requests.post")
    def test_escape_retry_and_opt_out(self, post):
        post.return_value = Mock(status_code=200, **{"json.return_value": {"ok": False}})
        push.push_escape()
        self.assertFalse((self.data / "escape_push_state.json").exists())
        post.return_value.json.return_value = {"ok": True}
        push.push_escape()
        push.push_escape()
        self.save("escape_shadow", {"sectors": [dict(self.row, state="confirm", escape_push=False)]})
        push.push_escape()
        self.assertEqual(post.call_count, 2)
