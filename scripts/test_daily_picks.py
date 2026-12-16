from datetime import datetime, timedelta
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import zlib

import daily_feed as feed
import daily_picks as picks


class DailyPicks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'data' / '每日.sqlite'

    def cli(self, *args):
        return subprocess.run([sys.executable, '-B', '-X', 'utf8', '-S',
                               str(Path(__file__).with_name('daily_picks.py')),
                               '--db', str(self.path), '--mode', 'list', *args],
                              capture_output=True, encoding='utf8', timeout=10)

    def test_empty_cli_without_market_dependencies(self):
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout),
                         dict(runs=[], run=None, items=[], stats=[], busy=False))
        self.assertFalse(self.path.exists())

    def market(self, time='15:10'):
        at = datetime.fromisoformat(f'2026-12-16T{time}:00+08:00')
        bars = [dict(date=(at - timedelta(days=150-i)).date().isoformat(),
                     open=20+i, close=20+i, high=21+i, low=19+i, amount=6e8, volume=1e7)
                for i in range(151)]
        def batch(session, symbols, warnings):
            return {s: dict(name='测试', at=at, bar=bars[-1], prev=169,
                            cap=60 if s == 'sz300001' else 5) for s in symbols}
        for obj, key, value in [(feed, 'now', lambda: at),
                                (feed.quotes, 'universe', lambda s: ['sz300001', 'sz000001']),
                                (feed.quotes, 'history', lambda s, symbol: bars),
                                (feed.quotes, 'batch', batch)]:
            mock = patch.object(obj, key, value)
            mock.start()
            self.addCleanup(mock.stop)
        return bars

    def test_archive_and_replay(self):
        bars = self.market()
        first = picks.execute(self.path, 'close')
        run = first['run']
        self.assertEqual((run['total'], run['valid'], run['count']), (2, 2, 1))
        self.assertEqual(picks.execute(self.path, 'close')['run'], run)
        for _ in range(2):
            picks.execute(self.path, 'manual')
        with sqlite3.connect(self.path) as db:
            self.addCleanup(db.close)
            self.assertEqual(db.execute('SELECT count(*) FROM snapshots').fetchone()[0], 6)
            raw, = db.execute('SELECT payload FROM snapshots WHERE run_id=? AND code=?',
                              (run['id'], '000001')).fetchone()
            self.assertEqual(json.loads(zlib.decompress(raw))['bars'], bars[-150:])
            db.execute('DELETE FROM bars')
        with patch('daily_rules.evaluate', side_effect=AssertionError):
            replay = picks.execute(self.path, 'list', run['id'])
        self.assertEqual(len(replay['runs']), 3)
        self.assertEqual(replay['items'][0]['version'], first['items'][0]['version'])
        self.assertEqual(replay['items'][0]['score'], first['items'][0]['score'])
        self.assertIsNone(picks.execute(self.path, 'list', 'missing')['run'])

    def test_warm_resume_and_single_writer(self):
        bars = self.market()

        def interrupt(session, symbol):
            if symbol == 'sz000001':
                self.assertEqual(picks.execute(self.path, 'list')['runs'], [])
                with self.assertRaisesRegex(RuntimeError, '正在运行'):
                    picks.execute(self.path, 'manual')
                raise InterruptedError('中断')
            return bars
        with patch.object(feed.quotes, 'history', interrupt), self.assertRaises(InterruptedError):
            picks.execute(self.path, 'warm')
        with patch.object(feed.quotes, 'history', return_value=bars) as fetch:
            report = picks.execute(self.path, 'warm')
            self.assertNotIn('sz300001', [c.args[1] for c in fetch.call_args_list])
        self.assertEqual(report['total'], 2)
        self.assertEqual(picks.execute(self.path, 'list')['runs'], [])

    def test_lazy_warnings_and_atomic_failure(self):
        bars = self.market()
        with patch.object(feed.quotes, 'history', side_effect=lambda s, symbol:
                          bars if symbol != 'sz000001' else []):
            run = picks.execute(self.path, 'manual')['run']
            self.assertEqual((run['total'], run['valid']), (2, 1))
            self.assertIn('sz000001', str(run['warnings']))
        with patch('daily_rules.evaluate', side_effect=[[], ValueError('评分失败')]), self.assertRaises(ValueError):
            picks.execute(self.path, 'manual')
        self.assertEqual(picks.execute(self.path, 'list')['runs'], [run])
        with sqlite3.connect(self.path) as db:
            self.addCleanup(db.close)
            self.assertEqual(db.execute('SELECT count(*) FROM snapshots').fetchone()[0], 1)

    def test_intraday_snapshot_and_follow_marks(self):
        self.market('14:30')
        run = picks.execute(self.path, '1430')['run']
        with patch.object(feed, 'prepare', side_effect=AssertionError):
            self.assertEqual(picks.execute(self.path, '1430')['run'], run)
        with sqlite3.connect(self.path) as db:
            self.addCleanup(db.close)
            self.assertLess(db.execute('SELECT max(date) FROM bars').fetchone()[0], run['date'])
            raw, = db.execute('SELECT payload FROM benchmarks').fetchone()
            self.assertEqual(json.loads(zlib.decompress(raw))[-1]['date'], run['date'])
        self.market()
        close = picks.execute(self.path, 'close')['run']
        self.assertNotEqual(close['id'], run['id'])
        response = self.cli('--id', run['id'])
        self.assertEqual(response.returncode, 0, response.stderr)
        self.assertEqual(json.loads(response.stdout)['run'], run)
        with sqlite3.connect(self.path) as db:
            self.addCleanup(db.close)
            self.assertEqual(db.execute('SELECT count(*) FROM follow_marks').fetchone()[0], 2)

    def test_cli_error_is_one_line(self):
        self.path.parent.mkdir()
        self.path.write_bytes(b'broken sqlite')
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(result.stdout)
        self.assertEqual(len(result.stderr.splitlines()), 1)
        self.assertIn('database', result.stderr)
