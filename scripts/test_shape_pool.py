import unittest
from datetime import date, timedelta
from unittest.mock import patch
from pathlib import Path

import shape_pool as pool


QUERY = dict(symbol='603893', days=30, mode='logic', stage='any', minTouches=2,
             maxDrift=15, edge=20, limit=20)
DATES = [(date(2026, 12, 11) - timedelta(days=i)).isoformat()
         for i in reversed(range(50)) if i % 7 < 5][-30:]


def bars(values) -> list[dict]:
    return [dict(date=d, close=v, reference=str(prev))
            for d, v, prev in zip(DATES, values, [values[0]] + values[:-1])]


class ShapeTest(unittest.TestCase):
    def setUp(self):
        self.values = [10, 10, 11, 12, 12, 11] * 5
        self.rows = {code: bars(self.values) for code in
                     ('603893', '000001', '300001', '600001', '688001', '920001')}
        self.rows['000001'][-1]['close'] = 10
        self.rows['300001'][-1]['close'] = 12

    def scan(self, **patches):
        folder = Path('sina_2026_2026-12-11')
        def load(path):
            if path.name == 'universe.json':
                return [dict(code=k, name=k) for k in self.rows]
            if path.parent.name == 'daily':
                return self.rows[path.stem]
            raise FileNotFoundError
        with patch.object(pool, 'read_json', load), patch.object(Path, 'glob', return_value=[folder]):
            return pool.scan(dict(QUERY, **patches), Path('data'), date(2026, 12, 14))

    def test_window_and_stages(self):
        out = self.scan()
        self.assertEqual(out['dates'], DATES)
        self.assertEqual((out['universe'], out['covered'], out['matched']), (5, 5, 4))
        ref = out['reference']
        self.assertEqual((ref['lowerTouches'], ref['upperTouches']), (5, 5))
        self.assertEqual(out['results'][0]['score'], 100)
        for stage, count in [('lower', 1), ('middle', 2), ('upper', 1), ('same', 2)]:
            out = self.scan(stage=stage, mode='path')
            self.assertEqual(out['matched'], count)
            for row in out['results']:
                self.assertNotEqual(row['symbol'], '603893')
                self.assertEqual(row['stage'], 'middle' if stage == 'same' else stage)

    def test_reference_chain(self):
        rows = bars([100, 55, 60])
        rows[1]['reference'] = '50'
        self.assertEqual(pool.adjusted(rows), [50, 55, 60])

    def test_gap_never_shifts_window(self):
        rows = self.rows['000001']
        rows.pop(8)
        rows.insert(0, dict(rows[0], date='2026-01-05'))
        out = self.scan()
        self.assertEqual(out['covered'], 4)
        self.assertEqual(sum(out['excluded'].values()), 1)
        # 原型停牌时窗口只能缩短到缺口之后；缺口剩余不足 30 日则明确报错，绝不左移窗口。
        with self.assertRaisesRegex(pool.ScanError, '仅剩 21 个交易日'):
            self.scan(symbol='000001')

    def test_invalid_price_and_suspension(self):
        self.rows['000001'].pop()
        self.rows['300001'][5]['reference'] = 'nan'
        out = self.scan()
        self.assertEqual(out['excluded'], {'末日停牌或缺失': 1, '收盘价或参考价无效': 1})

    def test_non_box_and_limit(self):
        self.rows['603893'] = bars(list(range(10, 40)))
        self.rows['688001'] = bars(list(range(20, 80, 2)))
        out = self.scan(mode='path', limit=1)
        self.assertFalse(out['reference']['passes'])
        self.assertTrue(any('未通过' in w for w in out['warnings']))
        self.assertEqual(out['matched'], 4)
        self.assertEqual(len(out['results']), 1)
        self.assertEqual(out['results'][0]['score'], 100)
        self.assertEqual(self.scan()['matched'], 3)

    def test_stale_or_truncated(self):
        with patch.object(Path, 'glob', return_value=[Path('sina_2026_2026-12-01')]):
            with self.assertRaises(pool.ScanError):
                pool.scan(QUERY, Path('data'), date(2026, 12, 14))
        for rows in self.rows.values():
            rows.pop()
        with self.assertRaises(pool.ScanError):
            self.scan()

    def test_strict_input(self):
        for bad in [dict(days=29), dict(limit=True), dict(symbol='../123'), dict(extra=0),
                    dict(stage='all'), dict(mode='other'), dict(edge=31), dict(minTouches=0)]:
            with self.assertRaises(pool.ScanError):
                self.scan(**bad)

    def test_no_fallback_behind_published_market(self):
        published = {'metadata': {'end': '2026-12-14', 'universeSize': 5}}
        with patch.object(pool, 'read_json', return_value=published), \
                patch.object(pool, 'snapshot', return_value=()), \
                patch.object(Path, 'glob', return_value=[Path('sina_2026_2026-12-11')]):
            with self.assertRaises(pool.ScanError):
                pool.latest(Path('data'), 30, date(2026, 12, 14), [])
