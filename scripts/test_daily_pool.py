import unittest
import daily_feed
from pick_quotes import eligible


class DailyPool(unittest.TestCase):
    def test_strict_amount_inclusive_cap(self):
        self.assertTrue(hasattr(daily_feed, "in_pool"))
        for amount, cap, expected in [(1e8, 10, False), (1e8+1, 10, True), (2e8, 9.99, False)]:
            self.assertEqual(daily_feed.in_pool(dict(bar=dict(amount=amount), cap=cap)), expected)

    def test_scope(self):
        for symbol, name in [('sh688001','普通'),('bj920001','普通'),('sz000001','*ＳＴ 测试'),
                             ('sh600001','退市测试')]:
            self.assertFalse(eligible(symbol, name))
        self.assertTrue(eligible('sz300001','普通'))
