import unittest
from datetime import date, timedelta

from daily_rules import evaluate


def candle(i, close, opening=None, low=None, high=None, volume=10000000, amount=6e8):
    opening = opening or close
    return dict(date=(date(2025, 1, 1) + timedelta(days=i)).isoformat(),
                open=opening, close=close, low=low or min(close, opening) - .1,
                high=high or max(close, opening) + .1, volume=volume, amount=amount)


def picks(bars, cap=60, code="300001", name="测试", index=None):
    return {p["strategy"]: p for p in evaluate(code, name, cap, bars, index or [])}


class Rules(unittest.TestCase):
    def test_trend_and_universe(self):
        bars = [candle(i, 20 + i) for i in range(61)]
        p = picks(bars)["trend"]
        self.assertEqual(p["stop"], bars[-10]["low"])
        self.assertEqual((p["target"], p["rr"], p["tradeScore"]), (None, None, None))
        for code in ("688001", "920001", "830001", "430001"):
            self.assertFalse(picks(bars, code=code))
        self.assertFalse(picks(bars, name="*Ｓ t测试"))
        self.assertFalse(picks(bars, cap=10))
        self.assertFalse(picks(bars[:-1]))
        bars[-1] = candle(60, 70)
        self.assertNotIn("trend", picks(bars))
    def test_engulf_inclusive_limits_and_earliest_top(self):
        bars = [candle(i, 9) for i in range(23)]
        bars[10] = candle(10, 11, high=12)
        bars[11:] = [candle(i, 10) for i in range(11, 23)]
        bars[20] = candle(20, 11, high=12)
        bars[-2] = candle(21, 10.1, 10.05, high=10.3, amount=1.6e8)
        bars[-1] = candle(22, 10.3, 10, amount=2e8)
        p = picks(bars)["engulf"]
        self.assertEqual((p["stop"], p["target"]), (9.9, 12))
        self.assertAlmostEqual(p["rr"], 4.25)
        self.assertEqual(p["tradeScore"], 100)
        bars[-1]["amount"] += 1
        self.assertNotIn("engulf", picks(bars))
        bars[-1]["amount"] -= 1
        bars[-1]["open"] = 9.99
        self.assertNotIn("engulf", picks(bars))
    def test_range_requires_complete_index_and_prior_floor(self):
        bars = [candle(i, 10 if i % 16 < 8 else 12) for i in range(113)]
        index = [candle(i, 110-i/10) for i in range(113)]
        p = picks(bars, cap=50, index=index)["range"]
        self.assertEqual(p["target"], 12)
        self.assertEqual(p["stop"], 9.9)
        self.assertFalse(picks(bars, cap=49.99, index=index))
        self.assertFalse(picks(bars, index=index[:50]+index[51:]))
        self.assertFalse(picks(bars))
        bars[-2] = candle(111, 9.99)
        self.assertFalse(picks(bars, index=index))
    def test_two_day_support_and_filters(self):
        bars = [candle(i, 89 if i < 80 else 100) for i in range(100)]
        bars += [candle(100, 90), candle(101, 95, 94.5, low=94, volume=15000000),
                 candle(102, 106, 96, low=95, volume=20000000),
                 candle(103, 99, 105), candle(104, 95, 97, low=94, volume=8000000),
                 candle(105, 96, 95, low=94.5)]
        p = picks(bars)["pullback"]
        self.assertEqual((p["stop"], p["target"], p["rr"]), (94, 106, 5))
        self.assertIn("两日突破", p["reasons"][0])
        for i, key, value in [(102, "low", 93.99), (104, "low", 93.99),
                              (104, "volume", 10000000), (105, "high", 99),
                              (104, "open", 97.1), (101, "amount", 499999999)]:
            other = [b.copy() for b in bars]
            other[i][key] = value
            self.assertNotIn("pullback", picks(other), (i, key))
    def test_missing_quotes_are_not_signals(self):
        bars = [candle(i, 20 + i) for i in range(61)]
        for field, bad in [("amount", None), ("volume", float("nan")), ("open", 0),
                           ("date", bars[-2]["date"]), ("date", "invalid")]:
            self.assertEqual(picks(bars[:-1] + [dict(bars[-1], **{field: bad})]), {})
    def test_missing_benchmark_price_disables_range(self):
        bars = [candle(i, 10 if i % 16 < 8 else 12) for i in range(113)]
        index = [candle(i, 110-i/10) for i in range(113)]
        index[5]["close"] = None
        self.assertFalse(picks(bars, index=index))
