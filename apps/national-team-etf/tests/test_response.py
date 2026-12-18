import unittest
from v2_common import CONFIG, read_json
from v2_response import calculate, response, TIERS
from v2_pulse5 import no_hit_bound, SLOTS

class TestResponse(unittest.TestCase):
    def test_denominator(self):
        self.assertIsNone(response(3,99.99))
        self.assertEqual(response(-2,200),-100)

    def test_replay(self):
        rows=read_json(CONFIG/'response-history.json')['rows']
        history=calculate(rows)
        old=[r for r in history if '2024-09-20'<=r['date']<'2024-12-01']
        for k in TIERS:
            for mode,d in [('fast','2024-09-24'),('drain','2024-10-22')]:
                self.assertEqual(next(r['date'] for r in old if r['tiers'][k][mode]),d)
        self.assertEqual(next(r['date'] for r in old if r['sustain']),'2024-11-11')
        t=next(r for r in old if r['date']=='2024-09-24')
        self.assertAlmostEqual(t['tiers']['1.8']['bp'],192.4278,places=3)
        self.assertAlmostEqual(t['exbest'],1.694,places=2)
        # Future sessions cannot change a historical signal.
        self.assertEqual(t,calculate([r for r in rows if r[0]<=t['date']])[-1])

    def test_volume_bounds(self):
        slots=[('20261217'+t.replace(':',''),1000.) for t in SLOTS]
        p=dict(high=3,vol_hand=48000)
        self.assertLess(no_hit_bound(slots,p,'2026-12-17',5),5)
        self.assertIsNone(no_hit_bound(slots[:-1],p,'2026-12-17',5))
        self.assertIsNone(no_hit_bound(slots,p,'2026-12-16',5))
        self.assertIsNone(no_hit_bound(slots,dict(p,vol_hand=50000),'2026-12-17',5))
        self.assertIsNone(no_hit_bound(slots,p,'2026-12-17',.001))
