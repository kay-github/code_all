import copy
import unittest
from datetime import datetime
import pandas as pd

from live import build, Ledger
from market import CN, read_market, tables


def state(cash=1_000_000, source="sz399006", target="basket", holdings=None, date="2024-09-24"):
    return {"revision":1,"portfolioVersion":1,"records":[],
            "config":{"enabled":True,"started":date,"source":source,"target":target,
                      "cash":cash,"holdings":holdings or {},"annualVol":.20,"maxWeight":1.,
                      "commission":.0003,"minCommission":5.,"slip":.0005,
                      "mainNotify":True,"shadowNotify":False}}


def cropped(end):
    m=read_market()
    m["calendar"]=[d for d in m["calendar"] if d<=end]
    for c in m["indices"]: m["indices"][c]=[r for r in m["indices"][c] if r[0]<=end]
    for f in m["funds"].values(): f["bars"]=[r for r in f["bars"] if r[0]<=end]
    return m


class TestLive(unittest.TestCase):
    def test_opening_versus_signal(self):
        m=cropped("2024-09-24")
        cfg=state()
        r=build(m,cfg,"current",datetime(2024,9,24,16,tzinfo=CN))
        self.assertEqual(r["actual"]["last"]["date"],"2024-09-24")
        self.assertEqual(r["actual"]["last"]["due"],"2024-09-25")
        self.assertEqual(r["actual"]["last"]["action"],"买入")
        self.assertEqual(len(r["actual"]["last"]["orders"]),7)
        self.assertFalse(r["main"]["log"])
        full=read_market()
        m["opens"]["2024-09-25"]={c:next(r[1] for r in f["bars"] if r[0]=="2024-09-25") for c,f in full["funds"].items()}
        r=build(m,cfg,"current",datetime(2024,9,25,10,tzinfo=CN))
        self.assertEqual(len(r["main"]["log"]),7)
        self.assertEqual(len(r["shadow"]["log"]),7)
        self.assertFalse(r["actual"]["positions"])
        self.assertTrue(all(x["date"]=="2024-09-25" and x["signal"]=="2024-09-24" for x in r["main"]["log"]))

    def test_enabled_with_actual_holdings(self):
        m=cropped("2024-11-15")
        r=build(m,state(target="anchor",holdings={"159915":1000},date="2024-11-14"),"current",
                datetime(2024,11,15,16,tzinfo=CN))
        self.assertEqual(r["actual"]["positions"],{"159915":1000})
        self.assertEqual(r["actual"]["last"]["action"],"清仓")
        self.assertEqual(r["actual"]["last"]["orders"][0]["qty"],1000)
        self.assertEqual(r["shadow"]["last"]["action"],"减仓")
        self.assertEqual(r["actual"]["last"]["due"],"2024-11-18")

    def test_stale_public_suppresses_events(self):
        m=cropped("2024-09-24")
        r=build(m,state(),"source_pending",datetime(2024,9,24,16,tzinfo=CN))
        self.assertFalse(r["events"])
        self.assertEqual(r["public"]["state"],"source_pending")

    def test_real_record_updates_cash(self):
        m=cropped("2024-09-25")
        cfg=state(target="anchor")
        cfg["records"]=[dict(id="sample-1",date="2024-09-25",code="159915",side="buy",price=1.621,qty=100,fee=5)]
        r=build(m,cfg,"current",datetime(2024,9,25,16,tzinfo=CN))
        self.assertEqual(r["actual"]["recordIds"],["sample-1"])
        self.assertEqual(r["actual"]["positions"],{"159915":100})
        self.assertAlmostEqual(r["actual"]["cash"],999832.9)


if __name__=="__main__":
    unittest.main()
