import unittest
import pandas as pd
from backfill import sina_daily_rows, sina_minutes, aggregate, tx_cdr_rows


class BackfillTests(unittest.TestCase):
    def test_cdr_requires_confirmed_reference_prices(self):
        raw=pd.DataFrame([{'date':'2026-11-09','close':10,'volume':100},{'date':'2026-11-10','close':11,'volume':100},{'date':'2026-11-11','close':12,'volume':100}])
        adjusted=raw.copy();adjusted.loc[0,'close']=9
        rows=tx_cdr_rows(raw,adjusted,'2026-11-10','2026-12-10')
        self.assertEqual([r['date'] for r in rows],['2026-11-11'])
        self.assertEqual(rows[0]['direction'],1)

    def test_ex_rights_day_and_ipo_without_reference_are_excluded(self):
        frame = pd.DataFrame([
            {'date':'2025-12-31','close':10,'volume':100},
            {'date':'2026-01-05','close':11,'volume':100},
            {'date':'2026-01-06','close':5.5,'volume':100},
            {'date':'2026-01-07','close':5.5,'volume':100},
            {'date':'2026-01-08','close':5.5,'volume':0},
        ])
        factors = pd.DataFrame([{'date':'2025-01-01','qfq_factor':2},{'date':'2026-01-06','qfq_factor':1}])
        rows = sina_daily_rows(frame,factors,'2026-01-01','2026-12-10')
        self.assertEqual([r['date'] for r in rows],['2026-01-05','2026-01-07'])
        self.assertEqual([r['direction'] for r in rows],[1,0])
        self.assertEqual(rows[1]['reference'],'5.5')

    def test_intraday_compares_with_previous_day_not_previous_bar(self):
        # Falls from 11 to 10.5 but both remain above prior close 10.
        frame = pd.DataFrame([{'day':'2026-01-05 10:00:00','close':11},
                              {'day':'2026-01-05 10:30:00','close':10.5},
                              {'day':'2026-01-06 10:30:00','close':8}])
        rows = sina_minutes(frame,{'2026-01-05':'10'},'2026-01-01','2026-12-10')
        self.assertEqual([r['direction'] for r in rows],[1,1])
        self.assertEqual(len(rows),2)

    def test_missing_stocks_do_not_become_flat_or_suspended(self):
        rows = aggregate([[{'time':'2026-01-05 10:00:00','direction':1}],
                          [{'time':'2026-01-05 10:30:00','direction':-1}]],'30')
        self.assertEqual([r['total'] for r in rows],[1,1])
        self.assertEqual([r['flat'] for r in rows],[0,0])
        self.assertIsNone(rows[0]['suspended'])
        with self.assertRaises(ValueError):
            aggregate([[{'time':'2026-01-05 10:00:00','direction':1}]*2],'30')
