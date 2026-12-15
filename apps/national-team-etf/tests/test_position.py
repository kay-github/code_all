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
                                 vol_hand=180 if j in [21,22] and c in self.members[:5] else 100,
                                 share_source='vendor_turnover_estimate') for j,d in enumerate(self.days)]
            self.exchange['instruments'][c]=dict(series=[
                dict(date=d,shares=5e10-(j-22)*1e7,previous_date=self.days[j-1],
                     share_change=-1e7 if j>22 else None) for j,d in enumerate(self.days) if j>=22])

    def compute(self, end=None):
        end=end or self.days[-1]
        self.exchange['latest']['date']=end
        return summarize(self.source,self.days,end,self.actions,self.inv,self.exchange,self.cfg)

    def test_intrabar_union_deducts_redemptions_once(self):
        c=self.members[0]
        hits={c:[{},{}]}
        p=dict(days={d:hits for d in self.days[-4:]},gaps=[],complete=True)
        r=summarize(self.source,self.days,self.days[-1],self.actions,self.inv,self.exchange,self.cfg,p)
        self.assertEqual(r['retained_units'],self.compute()['retained_units'])
        for suffix in ('','_15','_20'):
            self.assertEqual(r['series'][-3]['extra_codes'+suffix],c if suffix=='_20' else '')
            self.assertEqual(r['series'][-1]['extra_codes'+suffix],c)
            self.assertAlmostEqual(r['series'][-1]['extra_yi'+suffix],-self.inv['items'][c]['fixed_price']*.1)
        self.assertLessEqual(r['augmented_units'],r['retained_units'])

    def test_mark_sales_cost_and_identity(self):
        from v2_position import CostBook
        b=CostBook({'a':'x','b':'x'},{'a':2,'b':1})
        row=b.mark({'x':6},{'a':4,'b':2},{'a':(2,2.1),'b':(1,1.2)})
        self.assertAlmostEqual(row['cost'],6)
        self.assertAlmostEqual(row['floating'],.6)
        row=b.mark({'x':3},{'a':-3,'b':0},{'a':(3,3),'b':(1,1)})
        self.assertAlmostEqual(row['cost'],3)
        self.assertAlmostEqual(row['realized'],1)
        self.assertAlmostEqual(row['pnl'],2)
        row=b.mark({'x':-1},{'a':-5,'b':0},{'a':(2,2),'b':(1,1)})
        self.assertAlmostEqual(row['pnl'],1)
        self.assertIsNone(row['rate'])

    def test_intrabar_thresholds_and_missing_bars(self):
        from v2_pulse5 import CORE, detect, valid, baseline
        rule=self.cfg['pulse5']
        base={c:[1.]*48 for c in CORE}
        bars={c:[1.]*48 for c in CORE}
        bars['510300'][0:3]=[6.,5.99,7.]
        base['510300'][2]=2.
        self.assertEqual([x['time'] for x in detect(bars,base,rule)['510300']],['09:35'])
        self.assertTrue(valid(bars['510300'],sum(bars['510300'])))
        self.assertFalse(valid(bars['510300'],95))
        bars['588000'].pop()
        self.assertIsNone(detect(bars,base,rule))
        self.assertIsNone(baseline({i:base for i in range(7)},list(range(10)),rule))

    def test_frozen_history_no_future_baseline_or_synthetic_zero(self):
        from v2_pulse5 import CORE,scan
        dates=self.days[-11:]
        cfg=dict(self.cfg['pulse5'],start=dates[-1])
        bars={d:{c:[1.]*48 for c in CORE} for d in dates}
        bars[dates[-1]]['588000'][0]=6.
        series={c:[dict(date=d,amount=sum(bars[d][c])) for d in dates] for c in CORE}
        p=scan(dict(bars=bars),series,dates,dates[-1],cfg)
        self.assertTrue(p['complete'])
        self.assertEqual(p['days'][dates[-1]]['588000'][0]['ratio'],6.)
        bars[dates[-1]]['588000'].pop()
        bad=scan(dict(bars=bars,prior=p),series,dates,dates[-1],cfg)
        self.assertFalse(bad['complete'])
        self.assertNotIn(dates[-1],bad['days'])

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
            if r[bucket+'_yi']>0:
                self.assertAlmostEqual(sum(x['ratio'] for x in rows),1)
            else:
                self.assertTrue(all(x['ratio'] is None for x in rows))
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

    def test_individual_event_signed_overlapping_and_capped(self):
        c='588000'
        self.source[c][22]['vol_hand']=200
        self.source[c][24]['vol_hand']=200
        r=self.compute()
        self.assertTrue(r['complete'])
        self.assertEqual(15,len(r['series'][2]['window_codes'].split('|')))
        self.assertEqual(2,r['single_days'])
        self.assertEqual(c,r['series'][-1]['window_codes'])
        delta=self.inv['items'][c]['fixed_price']*.1
        self.assertAlmostEqual(r['window_yi'],r['expanded_pulse_yi']-2*delta)
        self.assertLess(r['series'][-1]['single_change_yi'],0)
        for row in r['groups']['retained']:
            flow=next(x for x in r['groups']['window'] if x['name']==row['name'])
            self.assertLessEqual(row['value_yi'],max(0,flow['value_yi'])+1e-8)
        self.assertEqual(r['series'][:-1],self.compute(self.days[-2])['series'])

    def test_quiet_redemption_then_rebound_cannot_restore_balance(self):
        c='159949'
        self.inv['items'][c]['cycle_start_shares']=1e10
        def amount():
            return next(x['value_yi'] for x in self.compute()['groups']['retained'] if x['name']=='创业板50')
        rows=self.exchange['instruments'][c]['series']
        rows[2]['shares']=rows[1]['shares']
        rows[3]['shares']=rows[2]['shares']+1e8
        before=amount()
        self.assertGreater(before,0)
        rows[2]['shares']-=1e8
        self.assertEqual(0,amount())

    def test_comparisons_independent_and_aligned(self):
        r=self.compute()
        self.assertEqual(1.8,r['rule']['multiple'])
        self.assertEqual({'1.5','2.0'},set(r['comparisons']))
        self.assertEqual(2,r['comparisons']['1.5']['trigger_days'])
        self.assertEqual(0,r['comparisons']['2.0']['trigger_days'])
        for k,label in [('1.5','15'),('2.0','20')]:
            alt=r['comparisons'][k]
            self.assertEqual(alt['date'],r['date'])
            self.assertEqual(alt['retained_units'],r['series'][-1]['retained_units_'+label])
            self.assertEqual(alt['window_units'],r['series'][-1]['window_units_'+label])
            self.assertNotIn('series',alt)
        self.assertIsNone(r['series'][0]['retained_units_15'])
        record=dict(business_date='2026-07-23',freshness='fresh',out_of_session=False,
                    rows=[dict(code=c,vol_hand=150,data_status='ok',family=self.cfg['groups'][c])
                          for c in self.inv['items']])
        signal=intraday_signal(r,record)
        self.assertFalse(signal['triggered'])
        self.assertTrue(signal['comparisons']['1.5']['triggered'])
        self.assertEqual([],signal['comparisons']['2.0']['all_hits'])
        self.assertEqual(15,len(signal['comparisons']['1.5']['all_hits']))
        self.assertEqual(r['comparisons'],provisional_position({'position':r,'end':r['date']},True)['comparisons'])

    def test_changed_reference_rejected(self):
        self.inv['version']='new'
        with self.assertRaises(ValueError):
            self.compute()
