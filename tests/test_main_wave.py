import datetime as dt
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "trend-signals"))
import main_wave_v2 as wave
import update
import validate_wave


class WaveTest(unittest.TestCase):
    def setUp(self):
        self.rows = []
        for i in range(310):
            date = (dt.date(2025, 1, 1) + dt.timedelta(days=i)).isoformat()
            p = 100 + .2 * i + (5 if i == 309 else 0)
            self.rows.append(dict(date=date, open=p, close=p, high=p, low=p, amount=500,
                                  volume=125 if i == 309 else 100))
        self.market = {x["date"]: 100 for x in self.rows}
        self.day = self.rows[-1]["date"]
        self.now = dt.datetime.fromisoformat(self.day + "T15:05")

    def test_no_future_bars(self):
        end = wave.daily_features(self.rows, self.market)[self.day]
        self.assertTrue(wave.confirmed(end))
        self.assertTrue(wave.emerging(end))
        tomorrow = dict(self.rows[-1], close=1, date="2026-01-01")
        self.assertEqual(end, wave.daily_features(self.rows+[tomorrow], self.market)[self.day])
        for change in [dict(volume_ratio=1.249), dict(trend=False), dict(not_stretched=False),
                       dict(range20=False), dict(complete=False)]:
            self.assertFalse(wave.confirmed(dict(end, **change)))

    def test_missing_bar_and_volume(self):
        for bars in [self.rows[:-3] + self.rows[-2:], self.rows[:-1]+[dict(self.rows[-1], volume=0)]]:
            f = wave.daily_features(bars, self.market)[self.day]
            self.assertFalse(wave.confirmed(f))
            self.assertFalse(wave.emerging(f))

    def test_episodes(self):
        self.assertEqual(wave.event_indices([True]*20 + [False]*5 + [True]), [0, 25])
        self.assertEqual(wave.event_indices([True] + [False]*7 + [True]*5), [0, 12])

    def test_push(self):
        send = Mock(return_value=True)
        event = dict(date=self.day, name="ETF", code="123456", stage="confirmed", description="test")
        snap = dict(data_date=self.day, history=[dict(event, stage="early")])
        with tempfile.TemporaryDirectory() as tmp:
            wave.send_alerts(snap, tmp, self.now, send)
            snap["history"] += [event, event, dict(event, code="654321")]
            wave.send_alerts(snap, tmp, self.now.replace(minute=4), send)
            wave.send_alerts(snap, tmp, self.now+dt.timedelta(days=1), send)
            send.assert_not_called()
            for _ in range(2):
                wave.send_alerts(snap, tmp, self.now, send)
            send.assert_called_once()
            self.assertEqual(send.call_args.args[1].count("ETF"), 2)

    def test_session(self):
        for stamp, expected in [("2027-01-04T15:04", "2026-12-31"), ("2027-01-04T15:05", "2027-01-04"),
                                ("2027-02-14T19:00", "2027-02-04")]:
            self.assertEqual(update.expected_wave_day(dt.datetime.fromisoformat(stamp)), expected)

    def test_incomplete_snapshot_never_overwrites(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(wave, "ALL_ETFS", ("1.123456",)), \
                patch.object(wave, "ALL_LEADERS", ()):
            path = Path(tmp) / "main-wave.json"
            path.write_text("{}")
            for rows in [self.rows[:-1], self.rows[:-5]+self.rows[-4:],
                         self.rows[:-1]+[dict(self.rows[-1], volume=0)]]:
                with self.assertRaises(RuntimeError):
                    wave.refresh(self.rows, tmp, self.now, Mock(return_value=rows))
            self.assertEqual(json.loads(path.read_text()), {})

    def test_forward_score_requires_all_40_days(self):
        bars = {x["date"]: x for x in self.rows}
        days = list(bars)
        self.assertIsNone(validate_wave.score(days, len(days)-40, bars, bars))
        self.assertIsNotNone(validate_wave.score(days, len(days)-41, bars, bars))
        bars.pop(days[-2])
        self.assertIsNone(validate_wave.score(days, len(days)-41, bars, bars))
