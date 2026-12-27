import unittest
from v2_pulse5 import CORE, SLOTS, minute_amounts, scan


class MinuteRecovery(unittest.TestCase):
    def setUp(self):
        self.day='2026-12-24'
        self.daily=dict(amount=53.,vol_hand=53000000)
        self.lines=[t.replace(':','')+f' 1.00 {(i+6)*1000000} {(i+6)*100000000}'
                    for i,t in enumerate(SLOTS)]
        self.records=[dict(date='20261224',data=self.lines+['1530 1 60000000 6000000000'])]

    def test_complete_through_close_only(self):
        self.assertEqual(minute_amounts(self.records,self.day,self.daily),[6.]+[1.]*47)

    def test_bad_session_never_substituted(self):
        for lines in (self.lines[:-1],self.lines[:4]+self.lines[3:],self.lines[::-1],
                      self.lines[:1]+['0940 1 10 10']+self.lines[2:],self.lines+['1500 1 0 0']):
            self.assertIsNone(minute_amounts([dict(date='20261224',data=lines)],self.day,self.daily))
        for daily in (dict(self.daily,amount=48),dict(self.daily,vol_hand=100)):
            self.assertIsNone(minute_amounts(self.records,self.day,daily))
        self.assertIsNone(minute_amounts(self.records*2,self.day,self.daily))
        self.assertIsNone(minute_amounts(self.records,'2026-12-25',self.daily))

    def test_old_gap_today_and_cached_baseline(self):
        dates=['2026-12-'+str(i) for i in range(14,26)]
        cfg=dict(start=self.day,days=10,min_days=8,multiple=5,excess_yi=5)
        code='588080'
        series={c:[dict(self.daily,date=d,amount=53. if d==self.day and c==code else 48.)
                   for d in dates] for c in CORE}
        bars={d:{c:[1.]*48 for c in CORE} for d in dates}
        self.assertEqual(scan(dict(bars=bars),series,dates,dates[-1],cfg)['gaps'],[self.day])
        batch=dict(bars=bars,minutes={code:dict(records=self.records)})
        p=scan(batch,series,dates,dates[-1],cfg)
        self.assertTrue(p['complete'])
        self.assertEqual(p['days'][self.day][code][0]['time'],'09:35')
        del bars[self.day][code]
        saved=dict(rule=cfg,days={},tencent5=p['tencent5'])
        self.assertTrue(scan(dict(bars=bars,prior=saved),series,dates,dates[-1],cfg)['complete'])
        series[code][-2]['amount']=50.
        self.assertFalse(scan(dict(bars=bars,prior=saved),series,dates,dates[-1],cfg)['complete'])
