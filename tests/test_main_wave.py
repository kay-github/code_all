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
        event = dict(date=self.day, name="ETF", code="123456", stage="launch", description="test")
        snap = dict(data_date=self.day, breadth=dict(n=17, up3=11, up5=14),
                    history=[dict(event, stage="early"), dict(event, stage="confirmed")])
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

    def test_breadth_and_acceleration_boundaries(self):
        f = dict(complete=True, volume_ratio=.8, not_stretched=True, r3=.041, relative3=.021, r5=.02)
        self.assertTrue(wave.acceleration(f))
        for change in [dict(r3=.04), dict(relative3=.02), dict(not_stretched=False),
                       dict(volume_ratio=0), dict(complete=False)]:
            self.assertFalse(wave.acceleration(dict(f, **change)))
        b = dict(n=4, up3=3, up5=3)
        self.assertTrue(wave.broad_rally(b))
        for change in [dict(n=3), dict(up3=2), dict(up5=2)]:
            self.assertFalse(wave.broad_rally(dict(b, **change)))
        pool = {i: {"a": f, "b": dict(f, r5=-.01 if i < 2 else .01)} for i in range(4)}
        pool[4] = {"a": dict(f, complete=False)}
        breadth = wave.breadth_by_date(pool)
        self.assertEqual(breadth["a"]["n"], 4)
        self.assertEqual(wave.launch_indices(["b", "a"], {"a": f, "b": f}, breadth), [1])

    def test_first_alert_matches_snapshot_without_future_or_volume_breakout(self):
        codes = ["1.%06d" % i for i in range(4)]
        themes = [("group", [], [(code, code, "") for code in codes])]
        data = {code: self.rows[:-1]+[dict(self.rows[-1], close=169, high=169, volume=100)]
                for code in codes}
        index = [dict(row, close=100) for row in self.rows]
        first = wave.build_snapshot(index, data, themes)
        self.assertEqual(first["status_counts"], {"launch": 4})
        self.assertIsNone(first["etfs"][0]["last_confirmation"])
        next_bar = dict(self.rows[-1], date="2025-11-07", close=130, low=130)
        later = wave.build_snapshot(index+[dict(next_bar, close=100)],
                                    {k: v+[next_bar] for k, v in data.items()}, themes)
        self.assertEqual(later["history"], first["history"])
        self.assertEqual(later["status_counts"], {"broken": 4})

    def test_failed_push_retries_once_and_preserves_prior_model_receipts(self):
        event = dict(date=self.day, name="ETF", code="123456", stage="launch", description="test")
        snap = dict(data_date=self.day, breadth=dict(n=17, up3=11, up5=14),
                    history=[event, dict(event, code="654321")])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "main-wave-push-state.json"
            path.write_text(json.dumps(dict(date=self.day, keys=["654321:confirmed"])))
            send = Mock(side_effect=[False, True])
            with self.assertRaises(RuntimeError):
                wave.send_alerts(snap, tmp, self.now, send)
            for _ in range(2):
                wave.send_alerts(snap, tmp, self.now, send)
            self.assertEqual(send.call_count, 2)
            self.assertNotIn("654321", send.call_args.args[1])
            self.assertEqual(json.loads(path.read_text())["keys"], ["123456:launch", "654321:confirmed"])

    def test_screened_alert_is_visible_but_not_pushed(self):
        codes = ["1.%06d" % i for i in range(4)]
        themes = [("group", [], [(code, code, "") for code in codes])]
        # ETF +5%, CSI300 +2.5%. V4 sees acceleration, V5 sees weak relative strength.
        data = {code: [dict(row, close=100, high=100, low=100, open=100) for row in self.rows]
                for code in codes}
        for rows in data.values():
            rows[-1].update(close=105, high=105)
        index = [dict(row, close=self.market[row["date"]]) for row in self.rows]
        index[-1]["close"] = 102.5
        snap = wave.build_snapshot(index, data, themes)
        self.assertEqual(snap["status_counts"], {"screened": 4})
        self.assertEqual(snap["new_today"], 0)
        self.assertEqual(len(snap["screened"]), 4)
        self.assertAlmostEqual(snap["screened"][0]["quality"]["best5"], .025)
        send = Mock()
        with tempfile.TemporaryDirectory() as tmp:
            wave.send_alerts(snap, tmp, self.now, send)
            send.assert_not_called()

    def test_screening_ignores_future_rows_and_never_restarts_cooldown(self):
        days = list(self.market)
        index = dict(self.market)
        rows = [dict(row, close=100, high=101, low=99) for row in self.rows]
        rows[-1].update(close=105, high=106)
        index[self.day] = 102.5
        breadth = {day: dict(up3=4, up5=4, n=4) for day in days}
        def check():
            return wave.launch_quality(days, wave.daily_features(rows, index), breadth, rows, index)
        first = check()
        self.assertFalse(first[309]["notify"])
        for i in range(1, 8):
            day = (self.now + dt.timedelta(days=i)).date().isoformat()
            days.append(day)
            index[day] = 102.5
            breadth[day] = breadth[self.day]
            rows.append(dict(rows[-1], date=day, close=111 if i == 7 else 105))
        self.assertEqual(first, check())
        # Only 7 days from the old raw event, even though the second move is strong.
        self.assertTrue(wave.acceleration(wave.daily_features(rows, index)[days[-1]]))

    def test_outcome_categories(self):
        days = list(self.market)[:41]
        index = {d: dict(close=100, open=100) for d in days}
        for n, price, expected in [(2, 91, "loss10"), (11, 91, "loss40"),
                                   (10, 114, "below15"), (10, 116, "hit")]:
            bars = {**index, days[n]: dict(close=price, open=100)}
            self.assertEqual(validate_wave.score(days, 0, bars, index)[-1], expected)
        self.assertEqual(validate_wave.score(days, 0, bars, {**index, days[10]: dict(close=110)})[-1],
                         "relative")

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
