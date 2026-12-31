import unittest
from unittest.mock import patch
from daily_flow import ranking


class FlowTest(unittest.TestCase):
    @patch('daily_flow.eastmoney')
    def test_global_before_filter(self, east):
        east.return_value = [{'代码': f'{n:06}', '今日主力净流入-净额': n} for n in range(101)]
        east.return_value.append({'代码': '688001', '今日主力净流入-净额': 999})
        ranks, source = ranking([], [])
        self.assertEqual(source, '东财')
        self.assertEqual(ranks['688001'], (1, 999))
        self.assertEqual(ranks['000002'], (100, 2))
        self.assertNotIn('000001', ranks)

    @patch('daily_flow.eastmoney', side_effect=OSError)
    def test_fallback_and_outage(self, east):
        warnings = []
        rows = [{'code': f'sz{n:06}', 'zljlr': n} for n in range(100)]
        result, source = ranking(rows, warnings)
        self.assertEqual(source, '腾讯')
        self.assertEqual(result['000099'], (1, 990000))
        self.assertIn('腾讯', warnings[0])
        self.assertEqual(ranking([], warnings), ({}, '不可用'))
        self.assertIn('未执行', warnings[0])
