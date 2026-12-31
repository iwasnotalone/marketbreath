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
        def fixture(row):
            if row['code'] != '300001':
                return []
            return [dict(code=row['code'], name=row['name'], price=row['bars'][-1]['close'],
                         version='five-test', strategy=key, score=90) for key in ('trend', 'kline')]
        rules = patch('daily_five.evaluate', side_effect=fixture)
        rules.start()
        self.addCleanup(rules.stop)
        flow = patch('daily_flow.ranking', return_value=({'300001': (1, 1e9)}, '东财'))
        flow.start()
        self.addCleanup(flow.stop)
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
                            cap=60 if s == 'sz300001' else 10) for s in symbols}
        for obj, key, value in [(feed, 'now', lambda: at),
                                (feed.quotes, 'universe', lambda s: (['sz300001', 'sz000001'], [])),
                                (feed.quotes, 'history', lambda s, symbol: bars),
                                (feed.quotes, 'batch', batch)]:
            mock = patch.object(obj, key, value)
            mock.start()
            self.addCleanup(mock.stop)
        return bars

    def test_no_qualifying_turnover_is_distinct_from_missing_quotes(self):
        bars = self.market('09:31')
        bars[-1]['amount'] = 299_999_999
        result = picks.execute(self.path, 'now')
        self.assertEqual(result['run']['valid'], 0)
        self.assertEqual(result['items'], [])
        with patch.object(feed.quotes, 'batch', return_value={}), self.assertRaises(ValueError):
            picks.execute(self.path, 'now')

    def test_partial_close_does_not_consume_retry(self):
        self.market()
        with patch.object(feed.quotes, 'universe', return_value=(
                [f'sz{i:06}' for i in range(100)], [])):
            original = feed.quotes.batch
            with patch.object(feed.quotes, 'batch', lambda s, syms, w: original(s, syms[:1], w)):
                with self.assertRaisesRegex(ValueError, '快照覆盖'):
                    picks.execute(self.path, 'close')
        self.assertFalse(picks.execute(self.path, 'list')['runs'])
        self.assertEqual(picks.execute(self.path, 'close')['run']['valid'], 2)

    def test_change_pct_archive_and_legacy_fallback(self):
        bars = self.market()
        with patch.object(picks, 'snapshot_bars', side_effect=AssertionError):
            first = picks.execute(self.path, 'close')
        self.assertEqual([i['changePct'] for i in first['items']], [0.59, 0.59])
        with sqlite3.connect(self.path) as db:
            self.addCleanup(db.close)
            for key, payload in db.execute('SELECT rowid,payload FROM picks').fetchall():
                item = json.loads(payload)
                self.assertEqual(item.pop('changePct'), 0.59)
                db.execute('UPDATE picks SET payload=? WHERE rowid=?', (picks.encode(item), key))
            for close, expected in [(8.01, 0.13), (7.99, -0.13), (8, 0)]:
                history = [dict(bars[-2], close=8), dict(bars[-1], close=close)]
                db.execute('UPDATE snapshots SET payload=?', (picks.pack(dict(bars=history)),))
                db.commit()
                with patch.object(picks, 'snapshot_bars', wraps=picks.snapshot_bars) as read:
                    items = picks.execute(self.path, 'list')['items']
                    read.assert_called_once()
                self.assertEqual([i['changePct'] for i in items], [expected, expected])
            for payload in [picks.pack(dict(bars=bars[-1:])), b'broken', None]:
                if payload is None:
                    db.execute('DELETE FROM snapshots')
                else:
                    db.execute('UPDATE snapshots SET payload=?', (payload,))
                db.commit()
                items = picks.execute(self.path, 'list')['items']
                self.assertEqual([i['changePct'] for i in items], [None, None])

    def test_archive_and_replay(self):
        bars = self.market()
        first = picks.execute(self.path, 'close')
        run = first['run']
        self.assertEqual((run['total'], run['valid'], run['count']), (2, 2, 2))
        self.assertEqual(run['version'], 2)
        self.assertEqual([i['compositeScore'] for i in first['items']], [40, 40])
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
        with patch('daily_five.evaluate', side_effect=AssertionError):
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
        with patch('daily_five.evaluate', side_effect=[[], ValueError('评分失败')]), self.assertRaises(ValueError):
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
            self.assertEqual(db.execute('SELECT count(*) FROM follow_marks').fetchone()[0], 4)

    def test_cli_error_is_one_line(self):
        self.path.parent.mkdir()
        self.path.write_bytes(b'broken sqlite')
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(result.stdout)
        self.assertEqual(len(result.stderr.splitlines()), 1)
        self.assertIn('database', result.stderr)
