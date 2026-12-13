import base64
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

try:
    import akquant
    import pandas as pd
    AVAILABLE = getattr(akquant, '__version__', None) == "0.4.22"
except ImportError:
    AVAILABLE = False

ROOT = Path(__file__).parent
SPEC = {"name": "test", "symbol": "000001", "entry": {"match": "all", "conditions": [
    {"left": {"kind": "field", "name": "close"}, "op": "gt", "right": {"kind": "constant", "value": 0}, "multiplier": 1}]},
    "exit": {"match": "any", "conditions": []}, "positionPct": 30, "stopLossPct": 5,
    "takeProfitPct": None, "maxHoldingBars": 2, "timing": "close_signal_next_open", "riskTiming": "close_signal_next_open",
    "rationale": "test", "assumptions": [], "unresolved": []}


def load(folder, spec):
    code = (ROOT / "ai_strategy_template.py").read_text(encoding="utf-8").replace("__SPEC_BASE64__", base64.b64encode(json.dumps(spec).encode()).decode())
    path = folder / "strategy.py"
    path.write_text(code, encoding="utf-8")
    loader = importlib.util.spec_from_file_location("strategy_fixture", path)
    module = importlib.util.module_from_spec(loader)
    exec(compile(code, str(path), 'exec'), module.__dict__)
    return module


@unittest.skipUnless(AVAILABLE, "Install requirements-ai.txt to test AKQuant")
class AiStrategyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_indicators_volume_excludes_current_and_cross_is_event(self):
        spec = json.loads(json.dumps(SPEC))
        spec["entry"]["conditions"] = [{"left": {"kind": "field", "name": "close"}, "op": "cross_above", "right": {"kind": "sma", "period": 2}, "multiplier": 1},
                                        {"left": {"kind": "field", "name": "volume"}, "op": "gt", "right": {"kind": "volume_mean", "period": 2}, "multiplier": 1.5}]
        m = load(self.folder, spec)
        state = m.RuleState()
        observations = []
        for close, volume in [(10,100),(9,100),(12,200),(13,300)]:
            current, previous = state.push(dict(open=close, high=close+1, low=close-1, close=close, volume=volume))
            observations.append((current, m.matches(spec["entry"], current, previous)))
        self.assertEqual(observations[2][0]["volume_mean:2"], 100)
        self.assertTrue(observations[2][1])
        self.assertFalse(observations[3][1])
        self.assertIsNone(observations[0][0]["sma:2"])

    def run_engine(self, values, spec=None, overrides=None):
        from ai_run_template import run
        load(self.folder, spec or SPEC)
        dates = pd.bdate_range("2026-01-01", periods=len(values))
        options = dict(start=str(dates[2].date()),end=str(dates[-1].date()),capital=100000,commissionBps=3,minCommission=5,stampTaxBps=5,slippageBps=5,volumeLimitPct=1)
        options.update(overrides or {})
        events=options.pop('corporateActions', [])
        (self.folder/'corporate_actions.json').write_text(json.dumps(events), encoding='utf-8')
        (self.folder / "backtest_config.json").write_text(json.dumps(options))
        pd.DataFrame(dict(date=dates,symbol=(spec or SPEC)['symbol'],open=values,close=values,high=[x+.1 for x in values],low=[x-.1 for x in values],volume=1e7,limit_up=100,limit_down=.01)).to_csv(self.folder / "data.csv", index=False)
        return run(self.folder)

    def test_board_limits_and_fund_configuration(self):
        from ai_run_template import limit_pct, execution_profile
        gem = {**SPEC, 'symbol':'300750'}
        self.assertEqual(limit_pct(gem, {}, '2020-08-21'), 10)
        self.assertEqual(limit_pct(gem, {}, '2020-08-24'), 20)
        self.assertEqual(limit_pct({**SPEC, 'symbol':'688981'}, {}, '2019-07-22'), 20)
        self.assertIsNone(limit_pct({**SPEC, 'assetType':'index'}, {}, '2026-01-01'))
        profile = execution_profile({**SPEC, 'assetType':'etf','symbol':'510300'}, {'stampTaxBps':99,'fundSettlement':'t0','fundLimitPct':20})
        self.assertFalse(profile['tPlusOne'])
        self.assertEqual(profile['stampTaxBps'], 0)
        self.assertEqual(profile['lotSize'], 100)
        self.assertEqual(profile['tickSize'], .001)

    def test_star_minimum_order_and_one_share_increments(self):
        spec={**SPEC,'symbol':'688981','positionPct':1}
        result,_ = self.run_engine([10]*12,spec)
        self.assertFalse((result.orders_df.status == 'filled').any() if not result.orders_df.empty else False)
        result,_ = self.run_engine([10]*12,{**spec,'positionPct':3.37})
        buys=result.orders_df.query("side == 'buy' and status == 'filled'")
        self.assertFalse(buys.empty)
        self.assertTrue(all(buys.quantity >= 200))
        self.assertTrue(any(buys.quantity % 100 != 0))

    def test_funds_ignore_stock_stamp_tax_and_index_has_no_limit(self):
        for asset,symbol in [('etf','510300'),('lof','161725')]:
            spec={**SPEC,'assetType':asset,'symbol':symbol}
            a,_=self.run_engine([10]*12,spec,{'stampTaxBps':0})
            b,_=self.run_engine([10]*12,spec,{'stampTaxBps':100})
            self.assertFalse(b.orders_df.query("status == 'filled'").empty)
            pd.testing.assert_frame_equal(a.trades_df,b.trades_df)
            self.assertTrue(all(b.orders_df.query("status == 'filled'").quantity % 100 == 0))
        result,_=self.run_engine([3000]*12,{**SPEC,'assetType':'index','exchange':'sh'})
        self.assertFalse(result.orders_df.query("status == 'filled'").empty)

    def test_fund_units_and_corporate_action_guard(self):
        from ai_market_data import normalize_rows, fund_action_dates
        from ai_backtest_worker import prepare_frame
        from unittest.mock import Mock
        frame=pd.DataFrame([{'日期':'2026-01-05','开盘':1.1,'最高':1.2,'最低':1,'收盘':1.15,'成交量':123}])
        self.assertEqual(normalize_rows(frame,True)[0]['volume'],12300)
        ak=Mock()
        ak.fund_open_fund_info_em.side_effect=[pd.DataFrame({'除息日':['2026-01-05']}),pd.DataFrame({'拆分折算日':['2020-01-01']})]
        self.assertEqual(fund_action_dates(ak,'510300'),['2020-01-01','2026-01-05'])
        with self.assertRaisesRegex(ValueError,'分红'):
            prepare_frame({'rows':[],'actionDates':['2026-01-05']},{**SPEC,'assetType':'etf'}, {'start':'2026-01-01','end':'2026-01-31'})

    def test_next_open_t1_holding_period_and_no_same_day_reentry(self):
        result, equity = self.run_engine([10]*12)
        orders = result.orders_df
        filled = orders[orders.status == 'filled']
        self.assertGreaterEqual(len(filled), 2)
        self.assertTrue(all(filled.updated_at > filled.created_at))
        buy, sell = filled.iloc[0], filled.iloc[1]
        self.assertEqual(str(buy.updated_at)[:10], '2026-01-06')
        self.assertEqual(str(sell.updated_at)[:10], '2026-01-08')
        self.assertTrue(all(filled.quantity % 100 == 0))
        self.assertEqual(str(equity.index[0])[:10], '2026-01-05')
        self.assertGreater(float(result.metrics_df.loc['total_commission','value']), 0)
        if len(filled)>2:self.assertGreater(filled.iloc[2].created_at.date(),sell.updated_at.date())

    def test_future_bars_do_not_change_earlier_fills(self):
        first,_ = self.run_engine([10]*15)
        second,_ = self.run_engine([10]*10+[15]*5)
        keys=['side','quantity','avg_price','created_at','updated_at']
        cutoff=pd.Timestamp('2026-01-15',tz='Asia/Shanghai')
        a=first.orders_df; b=second.orders_df
        pd.testing.assert_frame_equal(a[a.updated_at<cutoff][keys].reset_index(drop=True),b[b.updated_at<cutoff][keys].reset_index(drop=True))

    def test_close_stop_fills_next_open_not_stop_price(self):
        spec={**SPEC,'maxHoldingBars':None}
        result,_=self.run_engine([10,10,10,10,9,8,8,8],spec)
        sell=result.orders_df.query("side == 'sell' and status == 'filled'").iloc[0]
        self.assertLess(sell.avg_price,8.01)
        self.assertEqual(str(sell.created_at)[:10],'2026-01-07')
        self.assertEqual(str(sell.updated_at)[:10],'2026-01-08')

    def test_corporate_actions_rejected(self):
        from ai_backtest_worker import prepare_frame
        rows=[dict(date='2026-01-05',factor=1,open=10,high=11,low=9,close=10,volume=1000),dict(date='2026-01-06',factor=2,open=5,high=6,low=4,close=5,volume=1000)]
        with self.assertRaisesRegex(ValueError,'除权'):
            prepare_frame({'rows':rows},SPEC,{'start':'2026-01-01','end':'2026-01-10'})

    def test_cash_dividend_preserves_equity_with_raw_prices(self):
        spec={**SPEC,'stopLossPct':None,'maxHoldingBars':None}
        events=[dict(date='2026-01-08',cashPerShare=1,shareMultiplier=1)]
        result,equity=self.run_engine([10]*5+[9]*7,spec,dict(commissionBps=0,minCommission=0,stampTaxBps=0,slippageBps=0,corporateActions=events))
        self.assertAlmostEqual(float(equity.iloc[-1]),100000,places=5)
        filled=result.orders_df.query("status == 'filled'")
        self.assertEqual(len(filled),1)
        self.assertEqual(float(filled.iloc[0].avg_price),10)

    def test_rebase_preserves_ma_slope_history(self):
        module=load(self.folder,{**SPEC,'entry':{'match':'all','conditions':[{'left':{'kind':'sma','period':2},'op':'gt','right':{'kind':'sma','period':2,'lag':1},'multiplier':1}]}})
        state=module.RuleState()
        for value in [10,10,10]:state.push(dict(open=value,high=value,low=value,close=value,volume=100))
        state.rebase(1,1)
        current,previous=state.push(dict(open=9,high=9,low=9,close=9,volume=100))
        self.assertEqual(current['sma:2'],9)
        self.assertEqual(previous['sma:2'],9)
        self.assertEqual(module.operand_value({'kind':'sma','period':2,'lag':1},current),9)

    def test_ex_date_buyer_gets_no_dividend_and_ex_date_seller_gets_dividend(self):
        zero=dict(commissionBps=0,minCommission=0,stampTaxBps=0,slippageBps=0)
        spec={**SPEC,'stopLossPct':None,'maxHoldingBars':None}
        _,equity=self.run_engine([10]*3+[9]*9,spec,{**zero,'corporateActions':[dict(date='2026-01-06',cashPerShare=1,shareMultiplier=1)]})
        self.assertAlmostEqual(float(equity.iloc[-1]),100000,places=5)
        result,equity=self.run_engine([10]*5+[9]*7,{**spec,'maxHoldingBars':2},{**zero,'corporateActions':[dict(date='2026-01-08',cashPerShare=1,shareMultiplier=1)]})
        self.assertAlmostEqual(float(equity.iloc[-1]),100000,places=5)
        self.assertEqual(str(result.orders_df.query("side == 'sell' and status == 'filled'").iloc[0].updated_at)[:10],'2026-01-08')

    def test_split_adjusts_shares_without_fabricating_profit(self):
        spec={**SPEC,'stopLossPct':None,'maxHoldingBars':4}
        result,equity=self.run_engine([10]*5+[5]*7,spec,dict(commissionBps=0,minCommission=0,stampTaxBps=0,slippageBps=0,corporateActions=[dict(date='2026-01-08',cashPerShare=0,shareMultiplier=2)]))
        self.assertAlmostEqual(float(equity.iloc[-1]),100000,places=5)
        filled=result.orders_df.query("status == 'filled'")
        self.assertEqual(filled.iloc[1].quantity,filled.iloc[0].quantity*2)

    def test_chart_uses_real_fills_and_open_positions(self):
        from ai_chart_data import chart_data
        result,_=self.run_engine([10]*12,{**SPEC,'maxHoldingBars':None})
        frame=pd.read_csv(self.folder/'data.csv')
        payload=chart_data(self.folder,frame,result,{'start':'2026-01-05'},[])
        self.assertEqual(len(payload['fills']),1)
        self.assertEqual(payload['fills'][0]['date'],'2026-01-06')
        self.assertEqual(payload['fills'][0]['signalDate'],'2026-01-05')
        self.assertEqual(payload['fills'][0]['reason'],'买入规则满足')

    def test_same_day_annual_and_special_distributions_sum_once(self):
        from unittest.mock import patch
        import ai_corporate_actions as ca
        from research_worker import TZ
        from datetime import datetime
        cache=self.folder/'research-cache';cache.mkdir()
        common={'除权日':'2026-04-22','股权登记日':'2026-04-21','派息日':'2026-04-22','报告时间':'2025年报','送股比例':None,'转增比例':None}
        annual={**common,'分红类型':'年度分红','派息比例':21.78}
        special={**common,'分红类型':'特别分红','派息比例':47.79}
        path=cache/f'corporate-v1-300750-{datetime.now(TZ).date()}.json'
        path.write_text(json.dumps([annual,special,annual]),encoding='utf-8')
        with patch.object(ca,'DATA',self.folder):
            actions=ca.stock_actions('300750','2026-01-01','2026-12-31')
        self.assertEqual(len(actions),1)
        self.assertAlmostEqual(actions[0]['cashPerShare'],6.957)

    def test_no_factor_changes_does_not_require_empty_dividend_api(self):
        from unittest.mock import patch
        from ai_market_data import fetch_asset_data
        with patch('ai_market_data.fetch_data',return_value={'rows':[{'date':'2026-01-01','factor':1},{'date':'2026-01-02','factor':1}],'asOf':'2026-01-02'}),patch('ai_corporate_actions.stock_actions',side_effect=AssertionError('should not query empty distributions')):
            self.assertEqual(fetch_asset_data({'symbol':'688981'},'2026-01-02','2026-01-01')['corporateActions'],[])

    def test_each_ma_must_rise_and_alignment_is_not_a_substitute(self):
        slopes=[dict(left=dict(kind='sma',period=n),op='gt',right=dict(kind='sma',period=n,lag=1),multiplier=1) for n in [10,20,60]]
        spec={**SPEC,'entry':dict(match='all',conditions=slopes)}
        m=load(self.folder,spec);state=m.RuleState();seen=[]
        for value in list(range(1,71))+[70]*11:
            current,previous=state.push(dict(open=value,high=value+1,low=value-1,close=value,volume=1000))
            seen.append(m.matches(spec['entry'],current,previous))
        self.assertFalse(seen[59])  # Previous MA60 does not exist yet.
        self.assertTrue(seen[60])
        self.assertGreater(current['sma:10'],current['sma:20'])
        self.assertGreater(current['sma:20'],current['sma:60'])
        self.assertFalse(seen[-1])  # MA10 is flat, despite bullish alignment.
        self.assertEqual(m.operand_value(dict(kind='sma',period=10,lag=1),current),previous['sma:10'])
        self.assertIsNone(m.operand_value(dict(kind='field',name='close',lag=20),{'close':10,'_history':()}))

    def test_crossing_a_lagged_operand_uses_the_correct_two_prior_bars(self):
        rule=dict(left=dict(kind='field',name='close'),op='cross_above',right=dict(kind='field',name='close',lag=1),multiplier=1)
        spec={**SPEC,'entry':dict(match='all',conditions=[rule])}
        m=load(self.folder,spec);state=m.RuleState();seen=[]
        for value in [10,9,11,12]:
            current,previous=state.push(dict(open=value,high=value,low=value,close=value,volume=1000))
            seen.append(m.matches(spec['entry'],current,previous))
        self.assertEqual(seen,[False,False,True,False])

    def test_full_investment_reserves_fees_and_rule_only_exit_liquidates(self):
        spec={**SPEC,'positionPct':100,'stopLossPct':None,'takeProfitPct':None,'maxHoldingBars':None,
              'exit':dict(match='any',conditions=[dict(left=dict(kind='field',name='close'),op='lt',right=dict(kind='constant',value=9.5),multiplier=1)])}
        result,_=self.run_engine([10,10,10,10.5,10.5,9,9,9,9],spec)
        orders=result.orders_df
        filled=orders.query("status == 'filled'")
        buy=filled.query("side == 'buy'").iloc[0];sell=filled.query("side == 'sell'").iloc[0]
        self.assertGreaterEqual(buy.filled_quantity*buy.avg_price/100000,.98)
        self.assertLessEqual(buy.filled_quantity*buy.avg_price+buy.commission,100000)
        self.assertEqual(buy.filled_quantity % 100,0)
        self.assertEqual(sell.filled_quantity,buy.filled_quantity)
        self.assertGreater(sell.updated_at,sell.created_at)

    def test_fixed_budget_does_not_compound_and_caps_gap_up_fills(self):
        options={'sizingMode':'fixed_amount','fixedBuyAmount':20000}
        result,_=self.run_engine([10,10,10,20,20,21,21,21,21,21,22,22,22,22,23,23,23,23],overrides=options)
        buys=result.executions_df.query("side == 'buy'")
        self.assertGreaterEqual(len(buys),2)
        self.assertTrue(all(buys.quantity*buys.price+buys.commission<=20000+1e-6))
        self.assertEqual(str(buys.iloc[0].timestamp)[:10],'2026-01-06')
        self.assertLess(buys.iloc[0].quantity,1900)
        self.assertTrue(all(buys.quantity%100==0))

    def test_fixed_budget_skips_after_losses_instead_of_reducing_budget(self):
        result,_=self.run_engine([10]*4+[9]*10,overrides={'sizingMode':'fixed_amount','fixedBuyAmount':100000})
        self.assertEqual(len(result.executions_df.query("side == 'buy'")),1)
        skips=json.loads((self.folder/'sizing_skips.json').read_text(encoding='utf-8'))
        self.assertTrue(any('现金不足' in s['reason'] for s in skips))

    def test_fixed_fund_budget_includes_fees_and_uses_fund_units(self):
        result,_=self.run_engine([1]*12,{**SPEC,'assetType':'etf','symbol':'510300'},overrides={'sizingMode':'fixed_amount','fixedBuyAmount':20000})
        buys=result.executions_df.query("side == 'buy'")
        self.assertGreater(len(buys),1)
        self.assertTrue(all(buys.quantity*buys.price+buys.commission<=20000+1e-6))

    def test_fixed_budget_below_minimum_is_reported(self):
        result,_=self.run_engine([10]*12,overrides={'sizingMode':'fixed_amount','fixedBuyAmount':500})
        self.assertTrue(result.executions_df.empty)
        skips=json.loads((self.folder/'sizing_skips.json').read_text(encoding='utf-8'))
        self.assertTrue(any('最低买入数量' in s['reason'] for s in skips))

    def test_fixed_budget_still_blocks_limit_up(self):
        result,_=self.run_engine([10]*3+[100]*9,overrides={'sizingMode':'fixed_amount','fixedBuyAmount':20000})
        self.assertTrue(result.executions_df.empty)
        skips=json.loads((self.folder/'sizing_skips.json').read_text(encoding='utf-8'))
        self.assertTrue(any('涨跌停' in s['reason'] for s in skips))

    def test_fixed_budget_star_and_index_units(self):
        for spec,price,budget in [({**SPEC,'symbol':'688981'},10,3370),({**SPEC,'assetType':'index','exchange':'sh'},3000,20000)]:
            result,_=self.run_engine([price]*12,spec,{'sizingMode':'fixed_amount','fixedBuyAmount':budget})
            buys=result.executions_df.query("side == 'buy'")
            self.assertFalse(buys.empty)
            self.assertTrue(all(buys.quantity*buys.price+buys.commission<=budget+1e-6))
            self.assertTrue(any(buys.quantity%100!=0))
            if spec['symbol']=='688981':self.assertTrue(all(buys.quantity>=200))

    def test_fixed_budget_partial_fills_respect_volume_and_do_not_pyramid(self):
        result,_=self.run_engine([10]*12,overrides={'sizingMode':'fixed_amount','fixedBuyAmount':20000,'volumeLimitPct':.002})
        buys=result.executions_df.query("side == 'buy'")
        self.assertGreater(len(buys),1)
        self.assertTrue(all(buys.quantity==200))
        self.assertTrue(all(buys.quantity*buys.price+buys.commission<=20000+1e-6))
        sides=result.executions_df.side.tolist()
        self.assertTrue(all(a!=b for a,b in zip(sides,sides[1:])))

    def test_fund_delayed_dividend_is_receivable_until_payment_even_after_sale(self):
        spec={**SPEC,'assetType':'etf','symbol':'510300','stopLossPct':None,'positionPct':100}
        event=dict(date='2026-01-08',recordDate='2026-01-07',payDate='2026-01-15',cashPerShare=1,shareMultiplier=1)
        for mode in ('fixed_amount','equity_pct'):
            result,equity=self.run_engine([10]*5+[9]*10,spec,dict(sizingMode=mode,fixedBuyAmount=99000,commissionBps=0,minCommission=0,stampTaxBps=0,slippageBps=0,corporateActions=[event]))
            self.assertAlmostEqual(float(equity.iloc[-1]),100000,places=5)
            ledger=json.loads((self.folder/'dividend_ledger.json').read_text(encoding='utf-8'))
            self.assertEqual(ledger[0]['amount'],9900)
            daily=pd.read_csv(self.folder/'cash_settlement.csv')
            self.assertTrue(all(daily[daily.date.between('2026-01-08','2026-01-14')].dividendReceivable==9900))
            self.assertTrue(all(daily[daily.date>='2026-01-15'].dividendReceivable==0))
            self.assertTrue(all(daily.availableCash>=-1e-6))
            buys=result.executions_df.query("side == 'buy'")
            if mode=='fixed_amount':self.assertTrue(all(str(t)[:10]>='2026-01-16' for t in buys.timestamp.iloc[1:]))

    def test_fund_dividend_parser_units_duplicates_and_split_dates(self):
        from ai_market_data import fund_actions
        from unittest.mock import Mock
        row={'权益登记日':'2026-01-16','除息日':'2026-01-19','每10份分红':'每10份派现金1.2300元','分红发放日':'2026-01-27'}
        ak=Mock();ak.fund_open_fund_info_em.side_effect=[pd.DataFrame([row,row]),pd.DataFrame([{'拆分折算日':'2012-05-11'}])]
        actions,splits=fund_actions(ak,'510300','2025-01-01','2026-12-12')
        self.assertEqual(len(actions),1);self.assertAlmostEqual(actions[0]['cashPerShare'],.123)
        self.assertEqual(splits,['2012-05-11'])
        ak.fund_open_fund_info_em.side_effect=[pd.DataFrame([{**row,'分红发放日':'---'}]),pd.DataFrame()]
        with self.assertRaisesRegex(ValueError,'无法核验'):fund_actions(ak,'510300','2025-01-01','2026-12-12')

    def test_fund_ex_date_buyer_has_no_dividend_and_unpaid_equity_is_preserved(self):
        spec={**SPEC,'assetType':'etf','symbol':'510300','stopLossPct':None,'maxHoldingBars':None}
        options=dict(sizingMode='fixed_amount',fixedBuyAmount=20000,commissionBps=0,minCommission=0,stampTaxBps=0,slippageBps=0)
        event=dict(date='2026-01-06',recordDate='2026-01-05',payDate='2026-02-02',cashPerShare=1,shareMultiplier=1)
        _,equity=self.run_engine([10]*3+[9]*9,spec,{**options,'corporateActions':[event]})
        ledger=json.loads((self.folder/'dividend_ledger.json').read_text(encoding='utf-8'))
        self.assertEqual(ledger[0]['amount'],0)
        self.assertAlmostEqual(float(equity.iloc[-1]),100000,places=5)
        event={**event,'date':'2026-01-08','recordDate':'2026-01-07'}
        _,equity=self.run_engine([10]*5+[9]*7,spec,{**options,'corporateActions':[event]})
        daily=pd.read_csv(self.folder/'cash_settlement.csv')
        self.assertEqual(daily.iloc[-1].dividendReceivable,2000)
        self.assertEqual(daily.iloc[-1].availableCash,80000)
        self.assertAlmostEqual(float(equity.iloc[-1]),100000,places=5)


if __name__ == '__main__':
    unittest.main()
