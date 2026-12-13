import unittest
import pandas as pd
from agent_tools import reversal, statistics

class EventStudyTests(unittest.TestCase):
    def setUp(self):
        self.frame=pd.DataFrame({'date':['2026-01-05','2026-01-06','2026-01-07','2026-01-08'], 'open':[10,12,10,14], 'close':[11,11,12,13], 'volume':[100]*4})
        self.args={'start':'2026-01-05','end':'2026-01-08','condition':'bearish_candle'}
    def test_signal_and_endpoints(self):
        r=reversal(self.frame,self.args,[])
        self.assertEqual(r['groups']['signal']['n'],1)
        self.assertEqual(r['groups']['signal']['winPct'],100)
        self.assertAlmostEqual(r['nextOpenDay2Close']['meanPct'],30)
        self.assertEqual(r['breadthMissingSignals'],2)
        self.assertEqual(r['groups']['breadthBelow30']['n'],0)
        r=reversal(self.frame,{**self.args,'condition':'down_day'},[])
        self.assertEqual(r['groups']['signal']['n'],0)
    def test_no_volume_not_skipped(self):
        self.frame.loc[2,'volume']=0
        self.assertEqual(reversal(self.frame,self.args,[])['groups']['signal']['n'],0)
    def test_wilson_and_flat(self):
        r=statistics([1,0,-1]);self.assertEqual(r['wins'],1)
        self.assertLess(r['wilson95Pct'][0],r['winPct'])
        self.assertGreater(r['wilson95Pct'][1],r['winPct'])

if __name__=='__main__':unittest.main()
