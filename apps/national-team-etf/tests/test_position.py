import sys
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from v2_common import CONFIG, read_json
from v2_position import summarize, intraday_signal
from v2_stages import provisional_position


class PositionTests(unittest.TestCase):
    def setUp(self):
        self.cfg = read_json(CONFIG/'position.json')
        self.inv = read_json(CONFIG/'inventory.json')
        self.actions = read_json(CONFIG/'actions.json')
        self.members = self.cfg['sample']
        self.days = [f'2026-06-{i:02d}' for i in range(1,21)] + [
            '2026-07-15','2026-07-16','2026-07-17','2026-07-20','2026-07-21','2026-07-22']
        self.cfg['price_date']=self.inv['price_date']='2026-07-15'
        self.cfg['source_start']={'sse':'2026-07-17','szse':'2026-07-17'}
        self.source={}
        self.exchange={'instruments':{},'latest':dict(date=self.days[-1],complete=True)}
        for i,c in enumerate(self.inv['items']):
            self.source[c]=[dict(date=d,shares=1e10+(j-20)*1e7,
                                 vol_hand=150 if j in [21,22] and c in self.members[:5] else 100,
                                 share_source='vendor_turnover_estimate') for j,d in enumerate(self.days)]
            self.exchange['instruments'][c]=dict(series=[
                dict(date=d,shares=5e10-(j-22)*1e7,previous_date=self.days[j-1],
                     share_change=-1e7 if j>22 else None) for j,d in enumerate(self.days) if j>=22])

    def compute(self, end=None):
        end=end or self.days[-1]
        self.exchange['latest']['date']=end
        return summarize(self.source,self.days,end,self.actions,self.inv,self.exchange,self.cfg)

    def test_two_triggers_overlap_next_day_signed_no_source_splice(self):
        r=self.compute()
        self.assertTrue(r['complete'])
        self.assertEqual((2,3,2),(r['trigger_days'],r['window_days'],r['estimated_days']))
        daily=sum(self.inv['items'][c]['fixed_price']*.1 for c in self.members)
        self.assertAlmostEqual(daily,r['pulse_yi'])
        self.assertAlmostEqual(2*daily,r['direct_units']*r['reference_yi']/10)
        self.assertAlmostEqual(r['reference_yi'],12490.770207927)
        self.assertAlmostEqual(r['background_yi'],3903.66311147)
        for bucket,rows in r['groups'].items():
            self.assertAlmostEqual(sum(x['ratio'] for x in rows),1)
            self.assertAlmostEqual(sum(x['value_yi'] for x in rows),r[bucket+'_yi'])
        self.assertIsNone(r['series'][0]['neutral_units'])
        self.assertEqual(len(r['groups']['neutral']),6)
        self.assertEqual(len(r['groups']['channel']),8)
        self.assertEqual(r['series'][:3],self.compute(self.days[23])['series'])

    def test_gap_does_not_create_a_zero_or_a_vendor_substitute(self):
        self.exchange['instruments'][self.members[0]]['series'].pop(1)
        self.assertFalse(self.compute()['complete'])

    def test_missing_volume_suppresses_cumulative(self):
        self.source[self.members[-1]][4]['vol_hand']=None
        self.assertFalse(self.compute()['complete'])

    def test_zero_signal_has_no_denominator(self):
        for rows in self.source.values():
            for row in rows:row['vol_hand']=100
        r=self.compute()
        self.assertEqual(0,r['pulse_yi'])
        self.assertTrue(all(x['ratio'] is None for x in r['groups']['pulse']))

    def test_missing_exchange_suppresses_provisional(self):
        x=self.compute()
        a={'position':x,'end':x['date']}
        self.assertNotIn('neutral_units',provisional_position(a,False))
        self.assertTrue(provisional_position(a,True)['provisional'])
        a['end']='2026-12-11'
        self.assertIsNone(provisional_position(a,True))

    def test_intraday_only_uses_prior_complete_baseline(self):
        p=self.compute()
        record=dict(business_date='2026-07-23',freshness='fresh',out_of_session=False,
                    rows=[dict(code=c,vol_hand=200,data_status='ok',family=self.cfg['groups'][c])
                          for c in self.members])
        hit=intraday_signal(p,record)
        self.assertTrue(hit['triggered'])
        self.assertNotIn('neutral_units',hit)
        record['rows'].pop()
        self.assertFalse(intraday_signal(p,record)['complete'])
        record['business_date']='2026-07-28'
        self.assertFalse(intraday_signal(p,record)['complete'])

    def test_changed_reference_rejected(self):
        self.inv['version']='new'
        with self.assertRaises(ValueError):
            self.compute()
