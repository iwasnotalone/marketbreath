import sqlite3
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pick_quotes as quotes


class QuoteTest(unittest.TestCase):
    def test_pool_and_units(self):
        self.assertTrue(quotes.eligible('sz300750', '宁德时代'))
        for symbol, name in [('sh688001', '华兴源创'), ('bj920000', '安徽凤凰'),
                             ('sz000001', '*Ｓ t 银行'), ('sh000001', '上证指数')]:
            self.assertFalse(quotes.eligible(symbol, name))
        fields = [''] * 46
        fields[1:7] = ['平安银行', '000001', '11.85', '11.91', '11.88', '1143263']
        fields[30] = '20261216161500'
        fields[33:36] = ['11.95', '11.85', '11.85/1143263/1359371444']
        fields[45] = '2299.60'
        row = quotes.parse('sz000001', fields)
        self.assertEqual(row['cap'], 2299.6)
        self.assertEqual(row['bar']['amount'], 1359371444)
        self.assertEqual(row['bar']['volume'], 114326300)
    def test_only_verified_adjustment(self):
        raw = [['2026-12-16', '10', '11', '12', '9', '123', {}, '1', '12.3']]
        adjusted = [['2026-12-16', '9', '10', '11', '8.5', '123', {}, '1', '12.3']]
        # qfqday wins over day whenever both are present
        bar, = quotes.decode_history('sz000001', {'qfqday': adjusted, 'day': raw})
        self.assertEqual((bar['open'], bar['close']), (9.0, 10.0))
        # a qfq request with no 除权 returns only `day`, which is already adjusted
        bar, = quotes.decode_history('sz000001', {'day': raw})
        self.assertEqual((bar['amount'], bar['volume']), (123000, 12300))
        self.assertEqual(quotes.decode_history(quotes.INDEX, {'day': raw}), [bar])
    def test_batch_missing_and_pool(self):
        from unittest.mock import Mock
        session = Mock()
        records = [
            {'code': 'sz300750', 'name': '宁德时代'},
            {'code': 'sh600000', 'name': '浦发银行'},
            {'code': 'sh688001', 'name': '华兴源创'}]
        with patch('akshare.stock_zh_a_spot_tx') as spot:
            spot.return_value.to_dict.return_value = records
            self.assertEqual(quotes.universe(session)[0], ['sz300750', 'sh600000'])
        session.get.return_value.content = b'v_sz300750="invalid";'
        warnings = []
        self.assertFalse(quotes.batch(session, ['sz300750', 'sh600000'], warnings))
        self.assertIn('sh600000', str(warnings))
        self.assertIn('sz300750', str(warnings))

class FeedTest(unittest.TestCase):
    def setUp(self):
        import daily_feed as feed
        self.feed = feed
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        self.now = datetime(2026, 12, 16, 16, tzinfo=quotes.TZ)
        self.history = []
        for n in reversed(range(240)):
            day = self.now - timedelta(days=n)
            if day.weekday() < 5:
                self.history.append(quotes.candle(day.date().isoformat(), 10, 10, 11, 9, 123, 300_000_000))
        self.symbol = 'sz000001'
        self.stock: dict = dict(name='平安银行', bar=self.history[-1].copy(), prev=10, cap=200, at=self.now)
        self.index: dict = dict(self.stock, name='上证指数')
        self.start(feed, 'now', side_effect=lambda: self.now)
        self.pool = self.start(quotes, 'universe', return_value=([self.symbol], []))
        self.fetch = self.start(quotes, 'history', side_effect=lambda session, sym: self.history)
        self.batch = self.start(quotes, 'batch', side_effect=lambda session, syms, warnings: {
            sym: self.index if sym == quotes.INDEX else self.stock for sym in syms})

    def start(self, obj, key, **kw):
        p = patch.object(obj, key, **kw)
        self.addCleanup(p.stop)
        return p.start()

    def counts(self):
        return dict(self.db.execute('select code,count(*) from bars group by code'))

    def test_warm_eager_increment_and_stream(self):
        self.feed.prepare(self.db, 'warm')
        self.assertEqual(self.counts(), {'INDEX': 150, '000001': 150})
        self.fetch.reset_mock()
        result = self.feed.prepare(self.db, 'manual')
        row = next(result['rows'])
        self.assertEqual(row['quoteAt'], self.stock['at'].isoformat())
        self.assertEqual(row['bars'], self.history[-150:])
        self.assertEqual(row['benchmark'], self.history[-150:])
        self.assertEqual(result['warnings'], [])
        self.assertNotIn(self.symbol, [c.args[1] for c in self.fetch.call_args_list])
    def clock(self, hour, minute):
        self.now = self.now.replace(hour=hour, minute=minute)
        self.stock['at'] = self.index['at'] = self.now

    def test_warm_pool_rechecks_live_name(self):
        self.clock(8, 0)
        self.feed.prepare(self.db, 'warm')
        self.clock(14, 30)
        self.stock['name'] = '*ST银行'
        result = self.feed.prepare(self.db, '1430')
        self.assertEqual(self.pool.call_count, 1)
        self.assertFalse(list(result['rows']))
        self.assertIn(self.symbol, str(result['warnings']))

    def test_close_pool_expires_after_next_trading_day(self):
        list(self.feed.prepare(self.db, 'close')['rows'])
        for expected in (1, 2):
            self.now += timedelta(days=1)
            self.clock(14, 30)
            bar = dict(self.history[-1], date=self.now.date().isoformat())
            self.history.append(bar)
            self.index['bar'] = self.stock['bar'] = bar
            self.feed.prepare(self.db, '1430')
            self.assertEqual(self.pool.call_count, expected)

    def test_large_warm_pool_skips_missing_history_only_at_1430(self):
        self.clock(8, 0)
        self.pool.return_value = ([f'sz{i:06d}' for i in range(1, 102)], [])
        self.feed.prepare(self.db, 'warm')
        self.db.execute("DELETE FROM bars WHERE code='000001'")
        self.fetch.reset_mock()
        self.clock(14, 30)
        result = self.feed.prepare(self.db, '1430')
        self.assertEqual(sum(1 for _ in result['rows']), 100)
        self.assertIn(self.symbol, str(result['warnings']))
        self.assertEqual([c.args[1] for c in self.fetch.call_args_list], [quotes.INDEX])
        self.assertEqual(next(self.feed.prepare(self.db, 'manual')['rows'])['code'], '000001')

    def test_market_clock(self):
        with self.assertRaisesRegex(ValueError, '14:30'):
            self.feed.prepare(self.db, '1430')
        self.clock(14, 30)
        with self.assertRaisesRegex(ValueError, '收盘'):
            self.feed.prepare(self.db, 'close')
        self.index['at'] -= timedelta(days=1)
        with self.assertRaisesRegex(ValueError, '指数'):
            self.feed.prepare(self.db, 'manual')

    def test_stale_or_future_stock_not_consumed(self):
        for delta in (-200, 1800):
            self.clock(14, 30)
            self.stock['at'] += timedelta(seconds=delta)
            result = self.feed.prepare(self.db, '1430')
            self.assertEqual(list(result['rows']), [])
            self.assertIn('sz000001', str(result['warnings']))

    def test_1430_checks_quote_minute_not_completion_minute(self):
        self.clock(14, 30)
        self.stock['at'] += timedelta(seconds=59)
        batch = self.batch.side_effect

        def delayed(session, symbols, warnings):
            if self.symbol in symbols:
                self.now = self.now.replace(minute=31)
            return batch(session, symbols, warnings)

        self.batch.side_effect = delayed
        self.assertEqual(len(list(self.feed.prepare(self.db, '1430')['rows'])), 1)
        self.stock['at'] = self.now
        self.now = self.index['at']
        self.assertEqual(list(self.feed.prepare(self.db, '1430')['rows']), [])
        with self.assertRaisesRegex(ValueError, '14:30'):
            self.feed.prepare(self.db, '1430')

    def test_intraday_never_persists_today(self):
        self.clock(14, 30)
        self.stock['bar']['close'] = 10.5
        self.feed.prepare(self.db, 'warm')
        self.assertEqual(self.counts(), {'INDEX': 150, '000001': 150})
        row = next(self.feed.prepare(self.db, '1430')['rows'])
        self.assertEqual(row['bars'][-1]['close'], 10.5)
        self.assertEqual(self.db.execute('select max(date) from bars').fetchone()[0],
                         self.history[-2]['date'])
        self.clock(15, 5)
        self.stock['bar']['close'] = 10.25
        list(self.feed.prepare(self.db, 'close')['rows'])
        self.assertEqual(self.counts(), {'INDEX': 150, '000001': 150})
        self.assertEqual(self.feed.load(self.db, '000001', '2099')[-1]['close'], 10.25)
    def test_gap_trims_and_corporate_action_reloads(self):
        self.feed.prepare(self.db, 'warm')
        self.stock['prev'] = 9.8
        fresh = [dict(bar, close=9.8) for bar in self.history]
        del fresh[-41]
        self.fetch.side_effect = lambda session, symbol: self.history if symbol == quotes.INDEX else fresh
        result = self.feed.prepare(self.db, 'manual')
        row = next(result['rows'])
        self.assertEqual(row['bars'][-2]['close'], 9.8)
        self.assertEqual(len(row['bars']), 40)
        self.assertIn('缺', str(result['warnings']))
        self.stock['prev'] = 9.7
        result = self.feed.prepare(self.db, 'close')
        self.assertIsNone(next(result['rows'], None))
        self.assertIn('复权', str(result['warnings']))

    def test_warm_before_open_uses_completed_only(self):
        self.clock(8, 0)
        result = self.feed.prepare(self.db, 'warm')
        self.assertEqual(result['date'], self.history[-2]['date'])
        self.assertEqual(self.counts(), {'INDEX': 150, '000001': 150})
        self.assertEqual(self.db.execute('select max(date) from bars').fetchone()[0], result['date'])
    def test_late_iteration_cannot_fetch_after_close(self):
        self.clock(14, 30)
        result = self.feed.prepare(self.db, '1430')
        self.clock(15, 2)
        self.assertIsNone(next(result['rows'], None))
        self.assertNotIn(self.symbol, [c.args[1] for c in self.fetch.call_args_list])
        self.assertIn('预热', str(result['warnings']))

    def test_next_close_rotates_without_full_reload(self):
        self.feed.prepare(self.db, 'warm')
        self.now += timedelta(days=1)
        new = dict(self.history[-1], date=self.now.date().isoformat())
        self.history.append(new)
        self.stock.update(at=self.now, bar=new)
        self.index.update(at=self.now, bar=new)
        self.fetch.reset_mock()
        result = self.feed.prepare(self.db, 'close')
        self.assertEqual(next(result['rows'])['bars'], self.history[-150:])
        self.assertEqual(self.counts(), {'INDEX': 150, '000001': 150})
        self.assertEqual([c.args[1] for c in self.fetch.call_args_list], [quotes.INDEX])
