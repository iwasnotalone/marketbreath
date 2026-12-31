import unittest
from datetime import date, timedelta

from daily_five import evaluate


def sample(n=80):
    return dict(code="300001", name="样本", cap=10, bars=[
        dict(date=str(date(2026, 1, 1) + timedelta(days=i)), open=10, close=10,
             low=9.9, high=10.1, volume=100, amount=2e8) for i in range(n)])


def picks(row):
    return {p["strategy"]: p for p in evaluate(row)}


class FiveTest(unittest.TestCase):
    def test_pullback(self):
        r = sample()
        burst = r["bars"][-11]
        burst.update(close=10.7, high=11, volume=120, amount=5e8, low=10)
        r["bars"][-1].update(close=10.2, high=10.3)
        p = picks(r)["pullback"]
        self.assertEqual((p["score"], p["stop"], p["target"]), (78.3, 10, 11))
        burst["volume"] = 119
        self.assertNotIn("pullback", picks(r))

    def test_extension(self):
        r = sample()
        b = r["bars"][-16]
        b.update(close=11.49, high=12, volume=150, amount=5e8)
        self.assertNotIn("pullback", picks(r))
        b["close"] = 11.5
        self.assertIn("pullback", picks(r))
        r["bars"][-1].update(close=9.89, low=9.8)
        self.assertNotIn("pullback", picks(r))

    def test_multiple_and_rank(self):
        r = sample(11)
        r.update(flowRank=100, flow=3e8)
        for i in (-4, -2):
            r["bars"][i].update(open=10.1)
            r["bars"][i+1].update(open=9.9, close=10.2, high=10.4)
        self.assertEqual(set(picks(r)), {"kline", "engulf_flow"})
        self.assertEqual(picks(r)["kline"]["sortKey"][:2], [2, 2])
        for rank in (None, 101, 0):
            r["flowRank"] = rank
            self.assertEqual(set(picks(r)), {"kline"})
        r["bars"][-2]["open"] = 10
        self.assertFalse(picks(r))

    def test_kdj(self):
        r = sample()
        for b in r["bars"]:
            b.update(high=11)
        r["bars"][-1]["close"] = 10.2
        self.assertIn("kdj", picks(r))
        r["bars"][-60]["high"] = 20
        self.assertNotIn("kdj", picks(r))

    def test_trend(self):
        r = sample()
        for i, b in enumerate(r["bars"][-20:], 1):
            b.update(close=10+i/10, high=10.1+i/10)
        self.assertEqual(picks(r)["trend"]["score"], 13)
        r["bars"][-1]["high"] = 13
        self.assertNotIn("trend", picks(r))

    def test_invalid(self):
        r = sample()
        r["bars"][-1]["close"] = float("nan")
        self.assertEqual(evaluate(r), [])
