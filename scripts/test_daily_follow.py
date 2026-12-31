import json
import sqlite3
import unittest
from datetime import date, timedelta

import daily_follow as follow


class FollowTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE runs(id TEXT PRIMARY KEY,date TEXT,mode TEXT,at TEXT,summary TEXT);
            CREATE TABLE picks(run_id TEXT,code TEXT,strategy TEXT,payload TEXT);
            CREATE TABLE bars(code TEXT,date TEXT,open REAL,high REAL,low REAL,close REAL,
                              volume REAL,amount REAL,PRIMARY KEY(code,date));
        """)
        self.days = [(date(2026, 1, 1) + timedelta(days=i)).isoformat() for i in range(201)]
        for day in self.days[:41]:
            for code in ('INDEX', '000001'):
                self.db.execute('INSERT INTO bars VALUES(?,?,100,101,99,100,1000,100000)', (code, day))

    def pick(self, i, mode='close', version='v1', strategy='range', hour=15, **kwargs):
        day = self.days[i]
        at = f'{day}T{hour}:30:00+08:00'
        key = mode + at
        run = dict(id=key, date=day, at=at, mode=mode)
        item = dict(code='000001', strategy=strategy, version=version, price=100,
                    stop=95, target=110)
        item.update(kwargs)
        self.db.execute('INSERT INTO runs VALUES(?,?,?,?,?)', (key, day, mode, at, '{}'))
        self.db.execute('INSERT INTO picks VALUES(?,?,?,?)', (key, item['code'], strategy, json.dumps(item)))
        return run, [item]

    def view(self, signal):
        items, stats = follow.enrich(self.db, *signal)
        return items[0], next(x for x in stats if x['strategy'] == items[0]['strategy'])

    def bar(self, i, o, h, l, c):
        self.db.execute("UPDATE bars SET open=?,high=?,low=?,close=? WHERE code='000001' AND date=?",
                        (o, h, l, c, self.days[i]))

    def test_legacy_strategy_stats_do_not_leak_into_five_strategy_batches(self):
        self.pick(1, strategy='range')
        run, items = self.pick(30, strategy='trend')
        run['version'] = 2
        _, stats = follow.enrich(self.db, run, items)
        self.assertEqual([stat['strategy'] for stat in stats], ['trend'])

    def test_t_plus_one_dual_touch_and_asof(self):
        self.bar(20, 100, 120, 90, 100)
        self.bar(21, 100, 115, 94, 103)
        signal = self.pick(20)
        item, stat = self.view(signal)
        self.assertEqual(item['returns']['1'], 3)
        self.assertAlmostEqual(item['exitPct'], -5.2)
        self.assertEqual(stat, dict(strategy='range', n=0, winRate=None, payoff=None, expectancy=None))
        self.assertNotIn('returns', signal[1][0])

    def test_open_above_target_precedes_intraday_stop(self):
        signal = self.pick(18)
        self.bar(19, 112, 115, 94, 100)
        self.assertEqual(self.view(signal)[0]['exitPct'], 11.8)
        self.assertEqual(self.view(self.pick(20))[1]['expectancy'], 11.8)

    def test_trend_ma20_next_open_and_expiry(self):
        self.bar(21, 100, 101, 97, 98)
        self.bar(22, 97, 110, 96, 99)
        trend = self.pick(20, strategy='trend', target=None)
        self.assertEqual(self.view(trend)[0]['exitPct'], -3.2)
        self.bar(22, 100, 101, 99, 100)
        self.assertEqual(self.view(self.pick(19))[0]['exitPct'], -0.2)
        self.assertIsNone(self.view(self.pick(23))[0]['exitPct'])

    def test_flow_exit_at_expiry_or_stop_without_fixed_target(self):
        signal = self.pick(20, strategy='engulf_flow', target=None)
        self.assertEqual(self.view(signal)[0]['exitPct'], -0.2)
        self.bar(21, 100, 101, 94, 99)
        self.assertEqual(self.view(signal)[0]['exitPct'], -5.2)

    def test_gap_missing_data_and_rebased_prices(self):
        signal = self.pick(20)
        self.bar(21, 92, 95, 91, 94)
        self.assertEqual(self.view(signal)[0]['exitPct'], -8.2)
        self.bar(21, 112, 115, 109, 110)
        self.assertEqual(self.view(signal)[0]['exitPct'], 11.8)
        self.bar(20, 99, 100, 98, 99)
        self.assertIsNone(self.view(signal)[0]['exitPct'])
        self.assertEqual(self.view(signal)[0]['returns'], {})
        self.bar(20, 100, 101, 99, 100)
        self.db.execute("DELETE FROM bars WHERE code='000001' AND date=?", (self.days[21],))
        self.assertIsNone(self.view(signal)[0]['exitPct'])
        self.assertEqual(self.view(signal)[0]['returns'], {})
    def test_overlap_mode_version_and_window(self):
        self.pick(0, version='old')
        self.pick(1)
        self.pick(2)
        self.bar(3, 100, 111, 99, 100)
        self.pick(4, mode='manual')
        self.pick(5)
        self.bar(6, 100, 101, 94, 100)
        self.pick(18, mode='1430')
        self.pick(18, version='old')
        self.pick(19)
        item, stat = self.view(self.pick(20))
        self.assertEqual((item['streak'], item['times20']), (2, 5))
        self.assertEqual(stat['n'], 2)
        self.assertEqual(stat['winRate'], 50)
        self.assertAlmostEqual(stat['payoff'], 9.8 / 5.2, places=5)
        self.assertAlmostEqual(stat['expectancy'], 2.3)
        self.assertEqual(self.view(self.pick(21))[0]['times20'], 5)

    def test_intraday_repeated_scans_do_not_see_same_day_close(self):
        self.pick(19, 'manual', hour=10)
        repeated = self.pick(19, 'manual', hour=14)
        self.bar(20, 100, 111, 99, 100)
        today = self.pick(20, 'manual')
        self.assertEqual(self.view(repeated)[0]['times20'], 1)
        self.assertEqual(self.view(today)[1]['n'], 0)
        stat = self.view(self.pick(21, 'manual'))[1]
        self.assertEqual((stat['n'], stat['winRate'], stat['payoff']), (1, 100, None))
    def test_archive_after_rolling_150_and_read_only_enrich(self):
        self.pick(18)
        self.bar(19, 100, 111, 99, 100)
        past = self.pick(19)
        self.bar(20, 100, 105, 95, 103)
        expected = self.view(past)
        follow.refresh(self.db)
        follow.refresh(self.db)
        self.db.execute('DELETE FROM bars')
        self.db.executemany("INSERT INTO bars VALUES('INDEX',?,100,101,99,100,1000,100000)",
                            [(day,) for day in self.days[-150:]])
        current = self.pick(200)
        follow.refresh(self.db)
        self.db.execute('PRAGMA query_only=ON')
        self.assertEqual(self.view(past), expected)
        self.assertEqual(self.view(current)[1]['n'], 1)

    def test_intra_anchor_rebase_does_not_create_a_false_loss(self):
        self.db.execute('DELETE FROM bars WHERE date>?', (self.days[20],))
        signal = self.pick(20, '1430')
        follow.refresh(self.db)
        self.bar(20, 99, 101, 98, 99)
        for code in ('INDEX', '000001'):
            self.db.execute('INSERT INTO bars VALUES(?,?,92,93,90,91,1000,91000)', (code, self.days[21]))
        follow.refresh(self.db)
        self.assertIsNone(self.view(signal)[0]['exitPct'])
        self.assertEqual(self.view(signal)[0]['returns'], {})
    def test_only_first_executable_signal_gets_a_simulated_position(self):
        no_stop = self.pick(16, stop=None)
        valid = self.pick(17)
        overlapping = self.pick(18)
        self.bar(19, 100, 111, 99, 102)
        self.assertIsNone(self.view(no_stop)[0]['exitPct'])
        self.assertEqual(self.view(valid)[0]['exitPct'], 9.8)
        item = self.view(overlapping)[0]
        self.assertEqual(item['returns']['1'], 2)
        self.assertIsNone(item['exitPct'])
        self.assertEqual(self.view(self.pick(20))[1]['n'], 1)

    def test_locked_entry_does_not_block_next_signal_after_rolloff(self):
        locked = self.pick(18)
        self.bar(18, 100, 100, 100, 100)
        valid = self.pick(19)
        self.bar(20, 100, 111, 99, 102)
        current = self.pick(21)
        for archived in (False, True):
            with self.subTest(archived=archived):
                if archived:
                    follow.refresh(self.db)
                    self.db.execute('DELETE FROM bars')
                    follow.refresh(self.db)
                self.assertIsNone(self.view(locked)[0]['exitPct'])
                item, _ = self.view(valid)
                self.assertEqual((item['streak'], item['exitPct']), (2, 9.8))
                stat = self.view(current)[1]
                self.assertEqual((stat['n'], stat['expectancy']), (1, 9.8))

    def test_unknown_exit_still_reserves_horizon(self):
        self.pick(17)
        self.bar(18, 90, 90, 90, 90)
        overlapping = self.pick(19)
        self.bar(20, 100, 111, 99, 102)
        self.assertIsNone(self.view(overlapping)[0]['exitPct'])
        self.assertEqual(self.view(self.pick(21))[1]['n'], 0)

    def test_locked_signal_and_locked_exit_are_not_fills(self):
        signal = self.pick(20)
        self.bar(20, 100, 100, 100, 100)
        self.assertIsNone(self.view(signal)[0]['exitPct'])
        self.bar(20, 100, 101, 99, 100)
        self.bar(21, 90, 90, 90, 90)
        self.assertIsNone(self.view(signal)[0]['exitPct'])
