import datetime
import os
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "tools/market-pulse/pipeline/scripts/run_daily.py"


class SkippedMarketPulseTest(unittest.TestCase):
    def test_automatic_runs_outside_the_window_leave_published_files_unchanged(self):
        for session, timestamp in (
            ("am", "2026-12-04T21:30:00+08:00"),
            ("pm", "2026-12-04T14:00:00+08:00"),
            ("pm", "2026-12-05T16:30:00+08:00"),
        ):
            with self.subTest(session=session, timestamp=timestamp), tempfile.TemporaryDirectory() as temp:
                current = datetime.datetime.fromisoformat(timestamp)

                class FixedTime(datetime.datetime):
                    @classmethod
                    def now(cls, tz=None):
                        return current.astimezone(tz)

                status = Path(temp) / ("run_status_am.json" if session == "am" else "run_status.json")
                status.write_text('{"ok": true}', encoding="utf-8")
                with patch.object(datetime, "datetime", FixedTime), \
                     patch.object(sys, "argv", [str(SCRIPT)]), \
                     patch.dict(os.environ, {"MP_ROOT": temp, "MP_SESSION": session, "MP_DATE": ""}):
                    with self.assertRaises(SystemExit) as error:
                        runpy.run_path(str(SCRIPT))
                self.assertEqual(error.exception.code, 0)
                self.assertEqual(status.read_text(encoding="utf-8"), '{"ok": true}')
