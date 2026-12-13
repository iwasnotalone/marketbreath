import copy
import unittest
from datetime import date,timedelta
from research_worker import backtest,analyze


class ResearchEngineTests(unittest.TestCase):
    def data(self):
        prices=[12.0]*30+[12-i*0.1 for i in range(20)]+[10.1]*5+[10.1+i*0.2 for i in range(15)]+[13-i*0.3 for i in range(20)]
        dates=[];day=date(2026,8,3)
        while len(dates)<len(prices):
            if day.weekday()<5:dates.append(str(day))
            day+=timedelta(days=1)
        rows=[{'date':d,'open':p,'high':p+0.2,'low':p-0.2,'close':p,'volume':1000000,'factor':1,'signalClose':p,'signalHigh':p+0.2,'signalLow':p-0.2} for d,p in zip(dates,prices)]
        return {'rows':rows,'symbol':'000001','name':'TEST','asOf':dates[-1],'source':'test fixture','dataVersion':'fixture','collectedAt':'fixture'}
    def config(self,data):
        return {'start':data['rows'][35]['date'],'end':data['asOf'],'capital':100000,'fast':3,'slow':8,'allocationPct':90,'commissionBps':3,'stampTaxBps':5,'slippageBps':5}
    def test_signals_execute_after_close_and_t_plus_one(self):
        data=self.data();result=backtest(data,self.config(data));self.assertGreaterEqual(len(result['trades']),2)
        for t in result['trades']:
            self.assertGreater(t['date'],t['signalDate']);self.assertEqual(t['shares']%100,0);self.assertGreaterEqual(t['fee'],5)
        self.assertGreater(result['trades'][1]['date'],result['trades'][0]['date'])
    def test_future_prices_do_not_change_earlier_fills(self):
        data=self.data();config=self.config(data);original=backtest(data,config)
        changed=copy.deepcopy(data);changed['rows'][-1]['close']=100;changed['rows'][-1]['signalClose']=100
        result=backtest(changed,config)
        self.assertEqual(original['trades'],result['trades'])
    def test_fees_reduce_equity_and_corporate_actions_are_not_skipped(self):
        data=self.data();config=self.config(data)
        expensive=backtest(data,{**config,'commissionBps':50})
        normal=backtest(data,config)
        self.assertLess(expensive['metrics']['finalEquity'],normal['metrics']['finalEquity'])
        data['rows'][60]['factor']=2
        with self.assertRaisesRegex(ValueError,'除权除息'):backtest(data,config)
    def test_limit_up_blocks_entry(self):
        data=self.data();config=self.config(data);baseline=backtest(data,config)
        entry=baseline['trades'][0]['date'];index=next(i for i,r in enumerate(data['rows']) if r['date']==entry)
        data['rows'][index]['open']=data['rows'][index-1]['close']*1.11
        result=backtest(data,config)
        self.assertTrue(any('涨停' in r['reason'] for r in result['skippedOrders']))
        self.assertFalse(any(t['date']==entry for t in result['trades']))
    def test_stale_analysis_cannot_offer_entry_position(self):
        data=self.data();result=analyze(data,{'asOf':'2027-01-01','capital':100000,'riskPct':0.5})
        self.assertEqual(result['status'],'data_insufficient');self.assertEqual(result['plan']['shares'],0)

    def price_case(self):
        data=self.data()
        for row in data['rows']:
            row.update(open=10,close=10,high=10.2,low=9.8,signalClose=10)
        config={**self.config(data),'strategyType':'price','buyPrice':10.1,'sellPrice':11,'stopLoss':9,'maxHoldingDays':3}
        return data,config

    def test_price_strategy_holding_period_and_no_same_day_exit(self):
        data,config=self.price_case();result=backtest(data,config)
        buy,sell=result['trades'][:2]
        self.assertEqual(buy['date'],data['rows'][36]['date'])
        self.assertEqual(sell['date'],data['rows'][39]['date'])
        self.assertIn('期限',sell['reason'])
        one=backtest(data,{**config,'maxHoldingDays':1})['trades'][:2]
        self.assertGreater(one[1]['date'],one[0]['date'])

    def test_price_strategy_profit_stop_and_gap(self):
        data,config=self.price_case();config['maxHoldingDays']=100
        data['rows'][37]['close']=11.1
        result=backtest(data,config);self.assertIn('止盈',result['trades'][1]['reason'])
        self.assertEqual(result['trades'][1]['date'],data['rows'][38]['date'])
        self.assertNotEqual(result['trades'][1]['price'],config['sellPrice'])
        data,config=self.price_case();data['rows'][37]['close']=8.9;data['rows'][38]['open']=8.6
        result=backtest(data,config);self.assertIn('止损',result['trades'][1]['reason'])
        self.assertLess(result['trades'][1]['price'],config['stopLoss'])

    def test_price_strategy_rejects_chasing_and_ignores_future_prices(self):
        data,config=self.price_case();data['rows'][36]['open']=10.5
        result=backtest(data,config)
        self.assertFalse(any(t['date']==data['rows'][36]['date'] for t in result['trades']))
        self.assertTrue(any('超出买入价' in s['reason'] for s in result['skippedOrders']))
        changed=copy.deepcopy(data);changed['rows'][-1]['close']=100
        self.assertEqual(result['trades'],backtest(changed,config)['trades'])
