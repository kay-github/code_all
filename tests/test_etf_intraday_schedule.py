import copy
from datetime import datetime
from pathlib import Path
import runpy
import shutil
import json
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'apps/national-team-etf'
sys.path.insert(0, str(APP))
import intraday
from v2_common import write_json

pipeline = runpy.run_path(str(ROOT / 'scripts/market-cloud-update.py'))
collect = pipeline['etf_intraday']
ready = pipeline['intraday_ready']


class IntradayTest(unittest.TestCase):
    def setUp(self):
        self.day = '2026-12-28'
        self.baseline = pipeline['read'](ROOT / 'tools/national-team-etf/data/latest.json')['position']
        self.record = dict(business_date=self.day, freshness='fresh', out_of_session=False,
                           coverage=dict(core_received=15), level='L0')
        self.signal = dict(complete=True, date=self.day, base_date=self.baseline['date'],
                           position_version=self.baseline['version'], note='test', multiple=1.8,
                           comparisons={k:dict(multiple=float(k), all_hits=[]) for k in ('1.5','2.0')},
                           all_hits=[], pulse5=dict(date=self.day,through='14:15',complete=True,
                           coverage=15,base_date=self.baseline['date'],hits={}))
        self.saved = dict(self.record, position_signal=self.signal)

    def test_second_window_and_retries(self):
        self.assertTrue(ready(self.saved, self.baseline, self.day, '14:15'))
        self.assertFalse(ready(self.saved, self.baseline, self.day, '14:35'))
        self.signal['pulse5']['through'] = '14:40'
        self.assertTrue(ready(self.saved, self.baseline, self.day, '14:35'))
        self.assertFalse(ready(self.saved, self.baseline, '2026-12-29', '14:35'))
        self.signal['pulse5']['coverage'] = 14
        self.assertFalse(ready(self.saved, self.baseline, self.day, '14:35'))

    def test_collect_once_preserve_on_failure_and_resolve_race(self):
        class Clock:
            time = '14:16'
            @classmethod
            def now(cls, tz):
                return datetime.fromisoformat('2026-12-28T'+cls.time).replace(tzinfo=tz)

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            for rel in ('apps/national-team-etf/config/position.json',
                        'tools/national-team-etf/data/release.json','tools/national-team-etf/data/latest.json'):
                (state / rel).parent.mkdir(parents=True,exist_ok=True)
                shutil.copyfile(ROOT / rel, state / rel)
            output = state / 'intraday-latest.json'
            write_json(output,self.saved)
            old = output.read_bytes()
            raw = state / 'latest.json'
            def tick(*args):
                write_json(raw,self.record)
            later = dict(self.signal['pulse5'],through='14:35')
            with patch.dict(collect.__globals__, datetime=Clock, REPO=state), \
                 patch.object(intraday,'LATEST_FILE',raw), \
                 patch.dict(collect.__globals__, run=tick), \
                 patch('v2_position.intraday_signal',side_effect=lambda *_:copy.deepcopy(self.signal)), \
                 patch('v2_pulse5.live',return_value=dict(later,complete=False)) as live:
                publish = Mock()
                competitor = dict(self.record,position_signal=dict(self.signal,pulse5=later))
                with patch.dict(collect.__globals__,publish=publish,git=lambda *_:json.dumps(competitor)):
                    collect(state,self.day)
                    live.assert_not_called()
                    Clock.time = '14:36'
                    with self.assertRaisesRegex(RuntimeError,'保留上次'):
                        collect(state,self.day)
                    self.assertEqual(output.read_bytes(),old)
                    publish.assert_not_called()
                    live.return_value = later
                    publish.side_effect = RuntimeError('concurrent publication')
                    collect(state,self.day)
                    publish.assert_called_once()
                    self.assertTrue(ready(pipeline['read'](output),self.baseline,self.day,'14:35'))
                    collect(state,self.day)
                    publish.assert_called_once()
