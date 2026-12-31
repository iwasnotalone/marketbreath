"""now 模式：实时反包昨日的规则、时钟与批次结构测试。"""
import sqlite3
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import daily_feed as feed
import daily_picks as picks
import pick_quotes as quotes
from daily_rules import evaluate_now


def sessions(count, end=date(2026, 1, 16)):
    """生成以 end 结尾的 count 个连续交易日（仅跳过周末）。"""
    days, day = [], end
    while len(days) < count:
        if day.weekday() < 5:
            days.append(day.isoformat())
        day -= timedelta(days=1)
    return list(reversed(days))


def candles(end=date(2026, 1, 16)):
    """12 根日线：倒数第二根为昨日阴线，末根为今日实时阳线。"""
    days = sessions(12, end)
    bars = [dict(date=d, open=10.0, close=10.0, high=12.0 if i == 1 else 10.2,
                 low=9.8, volume=1e7, amount=3e8) for i, d in enumerate(days)]
    bars[-2] = dict(date=days[-2], open=10.5, close=10.0, high=10.6, low=9.9,
                    volume=1e7, amount=3e8)
    bars[-1] = dict(date=days[-1], open=9.9, close=10.7, high=10.8, low=9.85,
                    volume=1e7, amount=2.5e8)
    return bars


def scan(bars, cap=60, code='300001', name='测试'):
    return evaluate_now(code, name, cap, bars, [])


class EngulfYesterday(unittest.TestCase):
    def test_hit_reuses_signal_shape(self):
        item, = scan(candles())
        self.assertEqual((item['code'], item['name']), ('300001', '测试'))
        self.assertEqual((item['strategy'], item['version']),
                         ('engulf', 'engulf-yesterday-1.0'))
        self.assertEqual((item['price'], item['stop'], item['target']), (10.7, 9.85, 12.0))
        self.assertEqual(item['rr'], round((12 - 10.7) / (10.7 - 9.85), 4))
        self.assertEqual(item['score'], 80)
        self.assertIsNotNone(item['tradeScore'])
        self.assertIn('实时反包昨日', item['reasons'][0])

    def test_target_not_above_price_is_none(self):
        bars = candles()
        for bar in bars[:-2]:
            bar['high'] = 10.0
        item, = scan(bars)
        self.assertIsNone(item['target'])
        self.assertIsNone(item['rr'])
        self.assertIsNone(item['tradeScore'])

    def test_yesterday_must_be_bearish(self):
        bars = candles()
        bars[-2]['close'] = 10.5  # 平盘，非阴线
        self.assertEqual(scan(bars), [])

    def test_today_must_be_bullish_recover_and_stand_above_yesterday_high(self):
        for close in (10.2, 10.55):  # 未收复昨开；收复昨开但未站上昨高
            bars = candles()
            bars[-1]['close'] = close
            self.assertEqual(scan(bars), [], close)
        bars = candles()
        bars[-1]['close'] = 9.95  # 今日非阳线
        self.assertEqual(scan(bars), [])
        bars = candles()
        bars[-1]['open'] = 10.1  # 今开高于昨收
        self.assertEqual(scan(bars), [])

    def test_amount_boundary(self):
        bars = candles()
        bars[-1]['amount'] = 199_999_999
        self.assertEqual(scan(bars), [])
        bars[-1]['amount'] = 2e8  # 边界包含
        self.assertEqual(len(scan(bars)), 1)

    def test_shared_universe_and_continuity_checks(self):
        bars = candles()
        self.assertEqual(scan(bars, code='688001'), [])
        self.assertEqual(scan(bars, name='*Ｓ t 测试'), [])
        self.assertEqual(scan(bars, cap=10), [])
        self.assertEqual(scan(bars[:-1]), [])
        index = [dict(b) for b in bars]
        index[-1]['date'] = '2025-01-01'  # 破坏末尾对齐
        self.assertEqual(evaluate_now('300001', '测试', 60, bars, index), [])


class NowClock(unittest.TestCase):
    def at(self, hour, minute, day=16):
        return datetime(2026, 12, day, hour, minute, tzinfo=quotes.TZ)

    def test_legal_intraday_and_after_close(self):
        for hour, minute in ((9, 30), (10, 0), (11, 30), (13, 0), (14, 30), (15, 0), (15, 30)):
            feed.check_mode('now', self.at(hour, minute))

    def test_illegal_preopen_lunch_and_weekend(self):
        for hour, minute in ((8, 30), (9, 29), (11, 45), (12, 0)):
            with self.assertRaisesRegex(ValueError, '交易时段'):
                feed.check_mode('now', self.at(hour, minute))
        with self.assertRaisesRegex(ValueError, '周末'):
            feed.check_mode('now', self.at(10, 0, day=19))  # 周六

    def test_stale_future_weekend_and_other_day_snapshot_rejected(self):
        at = self.at(10, 0)
        def quote(stamp, day='2026-12-16'):
            return dict(at=stamp, bar=dict(date=day))
        self.assertTrue(feed.valid(quote(at), 'now', at))
        self.assertFalse(feed.valid(quote(at - timedelta(seconds=121)), 'now', at))
        self.assertFalse(feed.valid(quote(at + timedelta(seconds=1)), 'now', at))
        self.assertFalse(feed.valid(quote(at, '2026-12-15'), 'now', at))
        self.assertFalse(feed.valid(quote(self.at(10, 0, day=19), '2026-12-19'),
                                    'now', self.at(10, 0, day=19)))
        after = self.at(15, 30)
        self.assertTrue(feed.valid(quote(self.at(15, 0)), 'now', after))


class NowBatch(unittest.TestCase):
    def setUp(self):
        flow = patch('daily_flow.ranking', return_value=({'300001': (1, 1e9)}, '东财'))
        flow.start()
        self.addCleanup(flow.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'now.sqlite'

    def market(self, at):
        bars = candles(end=at.date())
        bars[-1]['amount'] = 300_000_000
        history = [dict(date=d, open=10.0, close=10.0, high=10.2, low=9.8,
                        volume=1e7, amount=3e8) for d in sessions(160, date(2026, 12, 15))]
        stock_history = history[:-1] + [bars[-2]]
        index_bar = dict(date=at.date().isoformat(), open=3000, close=3010,
                         high=3015, low=2995, volume=1e7, amount=3e8)
        live = {
            quotes.INDEX: dict(name='上证指数', at=at, bar=index_bar, prev=10, cap=None),
            'sz300001': dict(name='测试', at=at, bar=bars[-1], prev=10, cap=60),
        }
        for obj, key, value in (
            (feed, 'now', lambda: at),
            (quotes, 'universe', lambda session: (['sz300001'], [])),
            (quotes, 'history', lambda session, symbol: history if symbol == quotes.INDEX else stock_history),
            (quotes, 'batch', lambda session, symbols, warnings:
             {s: live[s] for s in symbols if s in live}),
        ):
            mocked = patch.object(obj, key, value)
            mocked.start()
            self.addCleanup(mocked.stop)
        return bars

    def test_execute_now_returns_board_and_keeps_intraday_bar_out_of_history(self):
        at = datetime(2026, 12, 16, 10, 0, tzinfo=quotes.TZ)
        bars = self.market(at)
        result = picks.execute(self.path, 'now')
        self.assertFalse(result['busy'])
        self.assertEqual(result['run']['mode'], 'now')
        self.assertEqual(result['run']['date'], at.date().isoformat())
        self.assertEqual(result['run']['at'], at.isoformat())
        self.assertEqual(len(result['items']), 1)
        self.assertEqual(result['items'][0]['strategy'], 'engulf_flow')
        self.assertEqual(picks.execute(self.path, 'list')['run'], result['run'])
        db = sqlite3.connect(self.path)
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT max(date) FROM bars WHERE code='300001'").fetchone()[0],
                         bars[-2]['date'])

    def test_after_close_now_never_writes_today_bar(self):
        at = datetime(2026, 12, 16, 15, 5, tzinfo=quotes.TZ)
        bars = self.market(at)
        result = picks.execute(self.path, 'now')
        self.assertEqual(result['run']['mode'], 'now')
        self.assertEqual(result['run']['date'], at.date().isoformat())
        self.assertEqual(result['run']['at'], at.isoformat())
        self.assertFalse(result['busy'])
        self.assertEqual(len(result['items']), 1)
        self.assertEqual(result['items'][0]['price'], bars[-1]['close'])
        db = sqlite3.connect(self.path)
        self.addCleanup(db.close)
        # 15:05 的 now 批次：个股与 INDEX 都不得出现当日 bar。
        self.assertEqual(db.execute('SELECT count(*) FROM bars WHERE date=?',
                                    (at.date().isoformat(),)).fetchone()[0], 0)
        self.assertEqual(db.execute("SELECT max(date) FROM bars WHERE code='300001'").fetchone()[0],
                         bars[-2]['date'])


if __name__ == '__main__':
    unittest.main()
