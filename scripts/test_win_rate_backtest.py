import copy
import unittest
from win_rate_backtest import win_rate_backtest

class WinRateTests(unittest.TestCase):
    def run_case(self, bars):
        rows=[dict(date=f'2026-01-{i+1:02d}',open=o,high=h,low=l,close=c,volume=1000,factor=1) for i,(o,h,l,c) in enumerate(bars)]
        data=dict(rows=rows,symbol='000001',name='TEST',source='unit fixture',dataVersion='fixture')
        config=dict(start='2026-01-01',end='2026-01-31',buyPrice=10,sellPrice=12,stopLoss=9)
        return win_rate_backtest(data,config)

    def test_fixed_100k_no_compounding_and_open_mark_to_market(self):
        result=self.run_case([(10,10.5,9.5,10),(11,12,10,11),(10,11,9.5,10),(10,11,9,10),(10,11,9.5,10.5)])
        m=result['metrics']
        self.assertEqual((m['wins'],m['losses'],m['openTrades'],m['winRatePct']),(1,1,1,50))
        self.assertEqual(m['realizedProfit'],10000)
        self.assertEqual(m['unrealizedProfit'],5000)
        self.assertEqual(m['returnPct'],15)
        self.assertTrue(all(t['invested']==100000 for t in result['trades']))
        self.assertEqual([t['profit'] for t in result['trades']],[20000,-10000,5000])

    def test_same_day_ambiguity_is_stop_first_and_entry_is_t_plus_one(self):
        result=self.run_case([(10,13,8,10),(10,13,8,11)])
        self.assertEqual(len(result['trades']),1)
        self.assertEqual(result['trades'][0]['exitDate'],'2026-01-02')
        self.assertEqual(result['metrics']['winRatePct'],0)

    def test_open_boundary_has_known_precedence(self):
        self.assertEqual(self.run_case([(10,11,9.5,10),(12,13,8,10)])['metrics']['wins'],1)
        self.assertEqual(self.run_case([(10,11,9.5,10),(8,13,7,10)])['metrics']['losses'],1)

    def test_no_closed_trades_is_not_zero_winrate(self):
        self.assertIsNone(self.run_case([(10,11,9.5,10)])['metrics']['winRatePct'])
        result=self.run_case([(13,14,12,13)])
        self.assertEqual(result['trades'],[])
        self.assertIsNone(result['metrics']['winRatePct'])
        self.assertEqual(result['metrics']['returnPct'],0)

    def test_future_bars_do_not_change_completed_outcomes(self):
        prefix=[(10,11,9.5,10),(11,12,10,11)]
        first=self.run_case(prefix)['trades']
        later=self.run_case(prefix+[(100,110,90,100)])['trades']
        self.assertEqual(first,later)

    def test_corporate_action_is_adjusted_without_false_stop(self):
        rows=[dict(date='2026-01-01',open=100,high=102,low=98,close=100,volume=1000,factor=2),
              dict(date='2026-01-02',open=50,high=51,low=49,close=50,volume=1000,factor=1),
              dict(date='2026-01-03',open=55,high=61,low=54,close=60,volume=1000,factor=1)]
        data=dict(rows=rows,symbol='000001',name='TEST',source='unit fixture',dataVersion='fixture')
        config=dict(start='2026-01-01',end='2026-01-03',buyPrice=50,sellPrice=60,stopLoss=45)
        result=win_rate_backtest(data,config)
        self.assertEqual(result['metrics']['wins'],1)
        self.assertEqual(result['metrics']['losses'],0)
        self.assertEqual(result['metrics']['returnPct'],20)
        self.assertEqual(result['trades'][0]['buyDate'],'2026-01-01')
        self.assertEqual(len(result['marketData']['rows']),3)
        self.assertEqual(result['marketData']['rows'][0]['close'],50)
        self.assertEqual(result['marketData']['rows'][0]['rawClose'],100)
        self.assertEqual(len(result['adjustments']),1)
        future=copy.deepcopy(data)
        future['rows'].append(dict(date='2026-01-04',open=30,high=31,low=29,close=30,volume=1000,factor=0.5))
        self.assertEqual(result,win_rate_backtest(future,config))

    def test_invalid_factor_fails_instead_of_faking_prices(self):
        data=dict(rows=[dict(date='2026-01-01',open=10,high=11,low=9,close=10,volume=1000,factor=0)],symbol='000001',name='TEST',source='unit fixture',dataVersion='fixture')
        with self.assertRaisesRegex(ValueError,'复权因子无效'):
            win_rate_backtest(data,dict(start='2026-01-01',end='2026-01-03',buyPrice=10,sellPrice=12,stopLoss=8))

    def test_ma_entry_uses_previous_closes_and_actual_entry_in_profit(self):
        rows=[dict(date=f'2026-01-{i+1:02d}',open=o,high=h,low=l,close=c,volume=1000,factor=1) for i,(o,h,l,c) in enumerate([(10,11,9,10),(20,21,19,20),(15,17,14,16),(20,22,19,21)])]
        data=dict(rows=rows,symbol='000001',name='TEST',source='unit fixture',dataVersion='fixture')
        config=dict(start='2026-01-03',end='2026-01-04',entryMode='ma',maPeriod=2,sellPrice=21,stopLoss=10)
        result=win_rate_backtest(data,config)
        self.assertEqual(result['trades'][0]['buyPrice'],15)
        self.assertEqual(result['metrics']['totalProfit'],40000)
        self.assertEqual(result['metrics']['winRatePct'],100)
        self.assertEqual(result['marketData']['rows'][0]['entryPrice'],15)
        changed=copy.deepcopy(data);changed['rows'][2]['close']=16.9
        self.assertEqual(result['trades'],win_rate_backtest(changed,config)['trades'])

    def test_ma20_ma60_and_annual_ma250_use_warmup_outside_test_range(self):
        from datetime import date,timedelta
        rows=[dict(date=str(date(2025,1,1)+timedelta(days=i)),open=100,high=101,low=99,close=100,volume=1000,factor=1) for i in range(260)]
        data=dict(rows=rows,symbol='000001',name='TEST',source='unit fixture',dataVersion='fixture')
        for period in (20,60,250):
            result=win_rate_backtest(data,dict(start=rows[250]['date'],end=rows[-1]['date'],entryMode='ma',maPeriod=period,sellPrice=110,stopLoss=90))
            self.assertEqual(result['trades'][0]['buyDate'],rows[250]['date'])
            self.assertEqual(result['trades'][0]['buyPrice'],100)
            self.assertEqual(result['metrics']['tradingDays'],10)
            self.assertEqual(result['entryDiagnostics']['insufficientDays'],0)

    def test_ma_outside_exit_bounds_is_not_entered(self):
        rows=[dict(date=f'2026-01-{i+1:02d}',open=10,high=12,low=8,close=10,volume=1000,factor=1) for i in range(5)]
        data=dict(rows=rows,symbol='000001',name='TEST',source='unit fixture',dataVersion='fixture')
        result=win_rate_backtest(data,dict(start='2026-01-03',end='2026-01-05',entryMode='ma',maPeriod=2,sellPrice=15,stopLoss=11))
        self.assertEqual(result['trades'],[])
        self.assertEqual(result['entryDiagnostics']['outsidePriceDays'],3)
