import unittest
from unittest.mock import Mock

from lab_market import candles


class MarketTests(unittest.TestCase):
    def setUp(self):
        self.row = dict(date='2026-01-05', open=11, close=12, high=13, low=10, volume=100)

    def read(self, rows):
        frame = Mock()
        frame.to_dict.return_value = rows
        return candles(frame, '2026-01-05', '2026-01-06', True)

    def test_adjusted_data_is_not_adjusted_twice(self):
        bars = self.read([self.row, dict(self.row, date='2026-01-07')])
        self.assertEqual(len(bars), 1)
        self.assertEqual(bars[0]['factor'], 1)
        self.assertEqual(bars[0]['signalClose'], 12)

    def test_invalid_data_is_rejected(self):
        for rows in ([], [self.row, self.row], [dict(self.row, high=9)],
                     [dict(self.row, close=float('nan'))], [dict(self.row, volume=-1)]):
            with self.assertRaises(ValueError):
                self.read(rows)
