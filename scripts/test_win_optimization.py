import json
from pathlib import Path
from unittest.mock import patch
from win_rate_backtest import win_rate_backtest
import unittest

from test_win_execution import bar, report


class OptimizationTests(unittest.TestCase):
    def test_training_is_independent_of_tail(self):
        history = [bar(), bar(h=10.6, c=10.3)] * 17
        modes: list[dict] = [{}, dict(entryMode='ma', maPeriod=5),
                             dict(entryMode='kdj', jBuy=60, jSell=75)]
        for options in modes:
            with self.subTest(options=options):
                result = report(history + [bar()] * 6, start=20, **options)
                self.assertTrue('optimization' in result)
                opt = result['optimization']
                changed = report(history + [bar(h=10.9, c=10.7)] * 6, start=20, **options)
                choices = opt['candidates']
                self.assertEqual(choices, changed['optimization']['candidates'])
                self.assertNotEqual(opt['validation'], changed['optimization']['validation'])
                self.assertEqual(len(choices), 9)
                self.assertEqual(len({c['label'] for c in choices}), 9)
                self.assertEqual(choices, sorted(choices, key=lambda c: -c['trainReturnPct']))
                self.assertEqual(opt['testStart'], result['execution']['outOfSample']['start'])
                direct = report(history + [bar()] * 6, start=34, **{**options, **choices[0]['params']})['execution']
                self.assertEqual(opt['validation'], {k: direct[k] for k in ('returnPct', 'closedTrades', 'winRatePct')})
                base = next(c for c in choices if all(result['config'].get(k) == v for k, v in c['params'].items()))
                net = report(history, start=20, **options)['execution']
                self.assertEqual((base['trainReturnPct'], base['trainTrades'], base['trainWinRatePct']),
                                 (net['returnPct'], net['closedTrades'], net['winRatePct']))
    def test_unavailable(self):
        cases = [([bar()] * 9, '样本不足'),
                 ([bar()] * 19 + [bar(factor=2)], '除权'),
                 ([bar()] * 19 + [bar(volume=-1)], '成交量'),
                 ([bar(h=10, l=10)] + [bar()] * 19, '无法核验'),
                 ([bar()] * 14 + [bar(volume=0)] * 6, '样本不足')]
        for bars, reason in cases:
            with self.subTest(reason=reason):
                opt = report(bars)['optimization']
                self.assertIn(reason, opt.get('unavailableReason', ''))
        for mode in ('kdj', 'ma'):
            opt = report([bar()] * 12, entryMode=mode, maPeriod=9)['optimization']
            self.assertIn('预热', opt['unavailableReason'])

    def test_failure_preserves_report(self):
        original = report([bar()] * 20)
        original.pop('optimization')
        with patch('win_optimization.simulate', side_effect=RuntimeError('private')):
            result = report([bar()] * 20)
        self.assertIn('失败', result.pop('optimization')['unavailableReason'])
        self.assertEqual(original, result)

    def test_boundaries_and_ties(self):
        opt = report([bar()] * 20, entryMode='kdj', jBuy=-100, jSell=200)['optimization']
        self.assertEqual(len(opt['candidates']), 4)
        self.assertEqual(opt['candidates'][0]['params']['jBuy'], -100)
        self.assertIsNone(opt['validation']['winRatePct'])
        self.assertTrue(all(c['trainWinRatePct'] is None for c in opt['candidates']))

    def test_cached_market_offline(self):
        cache = Path(__file__).resolve().parents[1] / 'data' / 'research-cache'
        path = cache / '000001-20251020-2026-12-14-2026-12-14.json'
        if not path.exists():
            self.skipTest('本机没有对应的平安银行日线快照')
        data = json.loads(path.read_text(encoding='utf8'))
        for mode in ('fixed', 'ma', 'kdj'):
            config = dict(start='2026-09-25', end='2026-12-11', entryMode=mode,
                          buyPrice=11.5, sellPrice=11.9, stopLoss=10.8, maPeriod=5, jBuy=30, jSell=75)
            with patch('socket.socket.connect', side_effect=AssertionError('network')):
                opt = win_rate_backtest(data, config)['optimization']
            self.assertEqual((opt['trainEnd'], opt['testStart']), ('2026-11-20', '2026-11-23'))
            self.assertTrue(1 < len(opt['candidates']) <= 9)
            self.assertLessEqual(opt['validation']['returnPct'], 0)
            json.dumps(opt, allow_nan=False)
