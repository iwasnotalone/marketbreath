import unittest
from datetime import date, timedelta

from win_rate_backtest import win_rate_backtest


def bar(o=10.0, h=10.2, l=9.8, c=10.0, volume=100000.0, factor=1):
    return dict(open=o, high=h, low=l, close=c, volume=volume, factor=factor)


def report(bars, start=0, symbol="000001", **options):
    rows = [dict(row, date=str(date(2026, 1, 5) + timedelta(days=i)))
            for i, row in enumerate(bars)]
    data = dict(rows=rows, symbol=symbol, name="TEST", source="fixture", dataVersion="1")
    config = dict(start=rows[start]["date"], end=rows[-1]["date"],
                  buyPrice=10, sellPrice=10.5, stopLoss=9.5)
    return win_rate_backtest(data, {**config, **options})


class ExecutionTests(unittest.TestCase):
    def test_gap_cash_ledger_and_t_plus_one(self):
        result = report([bar(h=10.7, l=9.3), bar(10.6, 10.7, 9.4, 10.4), bar()])
        self.assertEqual(result["trades"][0]["exitPrice"], 10.5)
        self.assertIn("execution", result)
        e = result["execution"]
        first, second = e["trades"]
        self.assertEqual(first, dict(buyDate="2026-01-05", buyPrice=10.005,
                                     sellDate="2026-01-06", sellPrice=10.5947,
                                     shares=9900, fees=113.62, profit=5724.41))
        self.assertEqual(second["buyDate"], "2026-01-07")
        self.assertEqual(second["shares"], 10500)
        self.assertIsNone(second["sellDate"])
        self.assertIsNone(second["sellPrice"])
        self.assertEqual(e["unrealizedProfit"], -84.02)
        self.assertEqual(e["realizedProfit"], 5724.41)
        self.assertEqual(e["netProfit"], 5640.39)
        self.assertEqual(e["returnPct"], 5.6404)
        self.assertEqual(e["fees"], 145.14)
        self.assertEqual(e["slippageCost"], 154.47)
        self.assertEqual(e["winRatePct"], 100)
        self.assertIsNone(e["outOfSample"])

    def test_action_fails_closed_without_losing_original(self):
        result = report([bar(factor=2), bar()])
        self.assertEqual(len(result["adjustments"]), 1)
        self.assertEqual(set(result["execution"]), {"unavailableReason"})
        self.assertIn("除权", result["execution"]["unavailableReason"])

    def test_board_locks_and_halt_defer_stop(self):
        bars = [bar(), bar(11, 11, 11, 11), bar(11, 11.1, 10.7, 11),
                bar(volume=0), bar(9.9, 9.9, 9.9, 9.9), bar(9.4, 10, 9.1, 9.5)]
        e = report(bars, start=1, buyPrice=11, sellPrice=12, stopLoss=10)["execution"]
        self.assertEqual([x["date"] for x in e["skips"]], ["2026-01-06", "2026-01-08", "2026-01-09"])
        self.assertEqual(e["trades"][0]["sellPrice"], 9.3953)
        for symbol in ("300001", "688001"):
            e = report(bars[:2], 1, symbol, buyPrice=11, sellPrice=12)["execution"]
            self.assertEqual(e["openTrades"], 1)
            e = report([bar(), bar(12, 12, 12, 12)], 1, symbol, buyPrice=12, sellPrice=13)["execution"]
            self.assertEqual(e["openTrades"], 0)
            self.assertIn("涨停", e["skips"][0]["reason"])

    def test_kdj_uses_only_prior_close_and_open(self):
        bars = [bar(h=10.4, l=9.6, c=9.6)] * 9 + [bar(h=10.4, l=9.6, c=10.4), bar(10.1)]
        e = report(bars, 9, entryMode="kdj", jBuy=15, jSell=55)["execution"]
        self.assertEqual(e["trades"][0]["buyPrice"], 10.005)
        self.assertEqual(e["trades"][0]["sellPrice"], 10.09495)
        self.assertEqual(e, report(bars + [bar()], 9, entryMode="kdj", jBuy=15, jSell=55)["execution"])
    def test_ma_excludes_halts_and_never_uses_current_close(self):
        bars = [bar(), bar(), bar(c=10.2, volume=0), bar(c=10.2)]
        e = report(bars, 3, entryMode="ma", maPeriod=2)["execution"]
        self.assertEqual(e["trades"][0]["buyPrice"], 10.005)
        e = report(bars, 3, entryMode="ma", maPeriod=2, stopLoss=10.05)["execution"]
        self.assertEqual(e["trades"], [])

    def test_holdout_starts_flat_not_with_inherited_position(self):
        bars = [bar()] * 7 + [bar(10.6, 10.7, 10.3, 10.4), bar(), bar(10.6, 10.7, 10, 10.4)]
        e = report(bars)["execution"]
        self.assertEqual(e["closedTrades"], 2)
        self.assertEqual(e["returnPct"], 11.7958)
        self.assertEqual(e["outOfSample"], dict(start="2026-01-12", end="2026-01-14",
                                             netProfit=5724.41, returnPct=5.7244, closedTrades=1))
        self.assertIn("非滚动", "".join(e["methodology"]))
        self.assertIsNone(report(bars[:7] + [bar(volume=0)] * 3)["execution"]["outOfSample"])

    def test_duplicate_day_cannot_bypass_t_plus_one(self):
        rows = [dict(bar(h=10.6), date="2026-01-05")] * 3
        data = dict(rows=rows, symbol="000001", name="TEST", source="fixture", dataVersion="1")
        config = dict(start="2026-01-05", end="2026-01-05", buyPrice=10, sellPrice=10.5, stopLoss=9.5)
        self.assertIn("unavailableReason", win_rate_backtest(data, config)["execution"])

    def test_invalid_coverage_and_stale_mark(self):
        for bars in ([bar(volume=float("nan"))], [bar(h=9.8)], [bar(volume=0)]):
            self.assertIn("unavailableReason", report(bars)["execution"])
        e = report([bar(), bar(volume=0, c=9.9)])["execution"]
        self.assertEqual(e["unrealizedProfit"], -79.21)
        self.assertIsNone(e["winRatePct"])

    def test_minimum_commission_and_insufficient_cash(self):
        from decimal import Decimal
        from win_execution import buy_order
        self.assertIsNone(buy_order(Decimal(1004), Decimal(10)))
        self.assertEqual(buy_order(Decimal(1005), Decimal(10)), (100, 1000, 5))
        e = report([bar(999.3, 1000, 999, 999.3)], buyPrice=999.3, sellPrice=1010)["execution"]
        self.assertEqual(e["trades"], [])
        self.assertIn("资金不足", e["skips"][0]["reason"])

    def test_net_loss_on_small_gross_win_and_stop_priority(self):
        r = report([bar(), bar()], sellPrice=10.01)
        self.assertEqual(r["metrics"]["winRatePct"], 100)
        self.assertEqual(r["execution"]["winRatePct"], 0)
        e = report([bar(), bar(h=10.6, l=9.4)])["execution"]
        self.assertEqual(e["trades"][0]["sellPrice"], 9.49525)