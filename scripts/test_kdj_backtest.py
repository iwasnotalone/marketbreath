import copy
import unittest
from datetime import date, timedelta
from win_rate_backtest import win_rate_backtest


class KdjTests(unittest.TestCase):
    def setUp(self):
        closes = [10]*9 + [8, 8, 12, 12, 12, 8, 8, 12, 12, 12]
        self.data = dict(symbol='000001', name='fixture', source='fixture', dataVersion='fixture', rows=[
            dict(date=str(date(2026, 1, 1)+timedelta(days=i)), open=10, high=12, low=8, close=c, volume=1000, factor=1)
            for i, c in enumerate(closes)])
        self.config = dict(entryMode='kdj', stopLoss=7, start='2026-01-10', end='2026-01-19')

    def run_case(self, data=None, **config):
        return win_rate_backtest(data or self.data, {**self.config, **config})

    def test_defaults_zero_and_hundred_use_prior_close_and_warmup(self):
        r = self.run_case()
        first = r['trades'][0]
        self.assertEqual((first['buyDate'], first['buySignalDate']), ('2026-01-12', '2026-01-11'))
        self.assertEqual((first['exitDate'], first['exitSignalDate']), ('2026-01-15', '2026-01-14'))
        self.assertAlmostEqual(first['buyJ'], -7.407407)
        self.assertGreater(first['exitJ'], 100)
        self.assertEqual(first['invested'], 100000)

    def test_custom_thresholds_and_actual_open_price_profit(self):
        self.data['rows'][13]['open'] = 11
        r = self.run_case(jBuy=20, jSell=80)
        self.assertEqual(r['trades'][0]['buyDate'], '2026-01-11')
        self.assertEqual(r['trades'][0]['exitPrice'], 11)
        self.assertEqual(r['trades'][0]['profit'], 10000)
        self.assertEqual(r['trades'][0]['outcome'], 'win')
        self.assertEqual(r['metrics']['winRatePct'], 50)

    def test_j_exit_at_loss_is_failure_not_stop(self):
        self.data['rows'][14]['open'] = 9
        t = self.run_case()['trades'][0]
        self.assertEqual((t['outcome'], t['exitTrigger'], t['profit']), ('loss', 'j', -10000))

    def test_gap_stop_precedes_j_exit_and_uses_actual_open(self):
        self.data['rows'][14].update(open=6, low=5)
        t = self.run_case()['trades'][0]
        self.assertEqual((t['outcome'], t['exitTrigger'], t['exitPrice']), ('loss', 'stop', 6))

    def test_j_open_exit_precedes_later_intraday_stop(self):
        self.data['rows'][14].update(open=11, low=5)
        t = self.run_case()['trades'][0]
        self.assertEqual((t['outcome'], t['exitTrigger'], t['exitPrice']), ('win', 'j', 11))

    def test_entry_day_stop_not_executable_due_to_t_plus_one(self):
        self.data['rows'][11]['low'] = 5
        self.data['rows'][12].update(open=6, low=5)
        t = self.run_case()['trades'][0]
        self.assertEqual((t['buyDate'], t['exitDate']), ('2026-01-12', '2026-01-13'))

    def test_today_close_does_not_change_today_entry(self):
        before = self.run_case(end='2026-01-12')['trades'][0]
        self.data['rows'][11]['close'] = 8
        after = self.run_case(end='2026-01-12')['trades'][0]
        self.assertEqual((before['buyDate'], before['buyPrice']), (after['buyDate'], after['buyPrice']))
        self.assertIsNone(self.run_case(end='2026-01-12')['metrics']['winRatePct'])

    def test_adjustment_preserves_kdj_signals(self):
        original = self.run_case()
        adjusted = copy.deepcopy(self.data)
        for row in adjusted['rows'][:12]:
            row['factor'] = 2
            for key in ('open', 'high', 'low', 'close'):
                row[key] *= 2
        self.assertEqual(original['trades'], self.run_case(adjusted)['trades'])

    def test_flat_prices_and_invalid_thresholds(self):
        for row in self.data['rows']:
            row.update(open=10, high=10, low=10, close=10)
        self.assertEqual(self.run_case()['trades'], [])
        for change in [dict(jBuy=100, jSell=0), dict(jBuy=float('nan')), dict(jSell=201)]:
            with self.assertRaises(ValueError):
                self.run_case(**change)
