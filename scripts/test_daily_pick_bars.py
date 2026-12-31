from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

import daily_picks as picks


class PickBarsTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / 'test.db'
        self.bar = dict(date='2026-12-16', open=11, close=12, low=10, high=13, volume=100, amount=1200)

    def seed(self, payload):
        with closing(sqlite3.connect(self.path)) as db, db:
            picks.initialize(db)
            db.executemany('INSERT INTO runs(id,date) VALUES (?,?)',
                           [(key, self.bar['date']) for key in ('a', 'b')])
            db.execute("INSERT INTO picks VALUES ('a','000001','trend','{}')")
            db.execute("INSERT INTO snapshots VALUES ('a','000001',?)", (payload,))
            db.execute("INSERT INTO snapshots VALUES ('b','000001',?)", (b'broken',))

    def test_cli_projects_only_bars(self):
        self.seed(picks.pack(dict(code='000001', bars=[dict(self.bar, extra=True)])))
        output = subprocess.check_output([sys.executable, picks.__file__, '--db', str(self.path),
                                          '--mode', 'bars', '--id', 'a', '--code', '000001'])
        self.assertEqual(json.loads(output), {'bars': [self.bar]})
        self.assertFalse(Path(str(self.path) + '.lock').exists())

    def test_only_selected_in_same_run(self):
        self.seed(b'broken')
        for key, code in [('b', '000001'), ('a', '000002'), ('missing', '000001')]:
            self.assertEqual(picks.execute(self.path, 'bars', key, code), {'bars': []})

    def test_absent_and_legacy(self):
        def read():
            return picks.execute(self.path, 'bars', 'a', '000001')
        self.assertEqual(read(), {'bars': []})
        self.assertFalse(self.path.exists())
        self.seed(picks.pack(dict(code='000001')))
        self.assertEqual(read(), {'bars': []})
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('DROP TABLE snapshots')
        self.assertEqual(read(), {'bars': []})

    def test_invalid_input(self):
        for key, code in [(None, '000001'), ('../', '000001'), ('a', None), ('a', '１２３４５６')]:
            with self.assertRaises(ValueError):
                picks.execute(self.path, 'bars', key, code)

    def test_corrupt_snapshot(self):
        for payload in [b'broken', picks.pack({'bars': [{}]}),
                        picks.pack({'bars': [dict(self.bar, high='12')]})]:
            with self.subTest(payload=payload), tempfile.TemporaryDirectory() as root:
                self.path = Path(root) / 'test.db'
                self.seed(payload)
                with self.assertRaisesRegex(ValueError, '快照'):
                    picks.execute(self.path, 'bars', 'a', '000001')
