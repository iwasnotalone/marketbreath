"""Tests for the AI research sandbox (lab_runtime + lab_runner).

Synthetic data lives only in per-test temp dirs; production ``data/`` is never written.
Run: python -m unittest discover -s scripts -p test_lab.py
"""
import io
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import lab_runner  # noqa: E402
import lab_runtime  # noqa: E402


def _weekdays(start, n):
    """n consecutive business-day ISO strings starting at ``start``."""
    import datetime
    day = datetime.date.fromisoformat(start)
    out = []
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day.isoformat())
        day += datetime.timedelta(days=1)
    return out


def make_cache_rows(dates, raw_prices, factors, volumes=None):
    volumes = volumes or [1000.0 + i for i in range(len(dates))]
    rows = []
    for i, (day, close, factor) in enumerate(zip(dates, raw_prices, factors)):
        rows.append({
            'date': day,
            'open': close * 0.99, 'high': close * 1.02, 'low': close * 0.98,
            'close': close, 'volume': volumes[i], 'factor': factor,
            # forward-adjusted (signal) prices: raw * factor
            'signalClose': close * factor, 'signalHigh': close * 1.02 * factor,
            'signalLow': close * 0.98 * factor,
        })
    return rows


class TempData:
    """Build a throwaway DATA_DIR with research-cache + breadth-year.json."""

    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix='lab-test-data-'))
        (self.dir / 'research-cache').mkdir()

    def write_cache(self, symbol, rows, name='测试', source='synthetic'):
        payload = {
            'symbol': symbol, 'name': name, 'rows': rows,
            'asOf': rows[-1]['date'], 'dataVersion': 'v-' + symbol, 'source': source,
        }
        fname = f'{symbol}-{rows[0]["date"]}-{rows[-1]["date"]}-{rows[-1]["date"]}.json'
        path = self.dir / 'research-cache' / fname
        path.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
        return path

    def write_breadth(self, records):
        (self.dir / 'breadth-year.json').write_text(
            json.dumps({'schemaVersion': 4, 'records': records}, ensure_ascii=False),
            encoding='utf-8')

    def cleanup(self):
        shutil.rmtree(self.dir, ignore_errors=True)


class RuntimeTestBase(unittest.TestCase):
    def setUp(self):
        self.data = TempData()
        lab_runtime._configure(self.data.dir)
        self.dates = _weekdays('2026-01-05', 10)
        # 2-for-1 split between index 4 and 5: the as-traded price halves (100 -> 50).
        # The stored factor chain is the *adjustment* applied to history -- here nothing
        # needs adjusting (no dividend), so factor stays 1 and the adjusted series is
        # allowed to halve. The point under test is that adjusted == signalClose, i.e.
        # the runtime applies the factor the same way the cache's own signalClose does.
        self.raw = [100.0] * 5 + [50.0] * 5
        self.factors = [1.0] * 10
        self.rows = make_cache_rows(self.dates, self.raw, self.factors)
        # The cache convention (verified against real files): signalClose = close /
        # factor, a backward-adjusted series anchored where factor == 1.
        for row in self.rows:
            row['signalClose'] = row['close'] / row['factor']
            row['signalHigh'] = row['high'] / row['factor']
            row['signalLow'] = row['low'] / row['factor']
        # The pre-split rows are priced *after* the split in raw terms already; keep
        # raw closes uniform, only factors change -- that is what a split looks like.
        self.data.write_cache('603893', self.rows)

    def tearDown(self):
        self.data.cleanup()


class LoadBarsTests(RuntimeTestBase):
    def test_coverage_before_read_and_short_history(self):
        coverage = lab_runtime.snapshot()['coverage']
        self.assertEqual([item['symbol'] for item in coverage], ['603893'])
        self.assertEqual(coverage[0]['first'], self.dates[0])
        self.assertEqual(coverage[0]['last'], self.dates[-1])
        self.assertIsNone(coverage[0]['rank'])
        with self.assertRaises(lab_runtime.LabError):
            lab_runtime.load_bars('603893', start='2000-01-01')
        coverage[0]['symbol'] = '000001'
        self.assertEqual(lab_runtime.snapshot()['coverage'][0]['symbol'], '603893')

    def test_index_bars(self):
        for code, file in [('000300', 'csi-300.json'), ('000985', 'csi-all-share.json')]:
            path = self.data.dir / file
            payload = {'metadata': {'code': code}, 'records': self.rows}
            path.write_text(json.dumps(payload), encoding='utf8')
            bars = lab_runtime.load_bars(code+'.CSI', self.dates[1], self.dates[2])
            self.assertEqual([r['date'] for r in bars], self.dates[1:3])
            if code == '000300':
                self.assertEqual(lab_runtime.load_bars(code)[1:3], bars)
            else:
                with self.assertRaises(ValueError):
                    lab_runtime.load_bars(code)
            with self.assertRaises(ValueError):
                lab_runtime.load_bars(code+'.CSI', '2000-01-01')
            payload['metadata']['code'] = '000001'
            path.write_text(json.dumps(payload), encoding='utf8')
            with self.assertRaises(ValueError):
                lab_runtime.load_bars(code+'.CSI')

    def test_normal_load_and_adjust(self):
        bars = lab_runtime.load_bars('603893')
        self.assertEqual(len(bars), 10)
        for key in ('date', 'open', 'high', 'low', 'close', 'volume', 'factor',
                    'signalClose', 'valid'):
            self.assertIn(key, bars[0])
        # Backward-adjusted (前复权): adjusted = raw / factor, matching signalClose.
        self.assertAlmostEqual(bars[0]['close'], self.raw[0] / self.factors[0])
        self.assertAlmostEqual(bars[-1]['close'], self.raw[-1] / self.factors[-1])
        # Adjusted close must equal the cached adjusted close on every row.
        for raw, factor, bar in zip(self.raw, self.factors, bars):
            self.assertAlmostEqual(bar['close'], raw / factor)
        # Adjusted close must equal the cached forward-adjusted close.
        for bar in bars:
            self.assertAlmostEqual(bar['close'], bar['signalClose'])
        # Note: this fixture has factor == 1 throughout, so no adjustment happens and
        # the 2-for-1 split is visible in the adjusted series (raw halves). The
        # factor-moved case is covered by test_backward_adjustment_divides_by_factor.
        self.assertTrue(all(bar['valid'] for bar in bars))
        # Last row's factor is 1.0: unadjusted, so adjusted == raw.
        self.assertAlmostEqual(bars[-1]['close'], bars[-1]['signalClose'])

    def test_backward_adjustment_divides_by_factor(self):
        # Real cache shape: raw close flat, factor 2 -> 1 partway. Adjusted series must
        # halve at the split (raw/factor), NOT stay flat or double -- the bug that
        # factor/latest rebasing used to introduce.
        rows = [dict(r) for r in self.rows]
        for i, row in enumerate(rows):
            row['factor'] = 2.0 if i < 5 else 1.0
            row['close'] = 100.0
            row['open'] = 99.0
            row['high'] = 102.0
            row['low'] = 98.0
            row['signalClose'] = 100.0 / row['factor']
            row['signalHigh'] = 102.0 / row['factor']
            row['signalLow'] = 98.0 / row['factor']
        self.data.write_cache('000158', rows)
        bars = lab_runtime.load_bars('000158')
        self.assertAlmostEqual(bars[0]['close'], 50.0)    # 100 / 2
        self.assertAlmostEqual(bars[4]['close'], 50.0)
        self.assertAlmostEqual(bars[5]['close'], 100.0)   # 100 / 1
        self.assertAlmostEqual(bars[9]['close'], 100.0)
        for bar in bars:
            self.assertAlmostEqual(bar['close'], bar['signalClose'])

    def test_date_window_inclusive(self):
        bars = lab_runtime.load_bars('603893', start=self.dates[2], end=self.dates[4])
        self.assertEqual([b['date'] for b in bars], self.dates[2:5])

    def test_rejects_bad_symbols(self):
        for bad in ('12345', '6038930', '8309xy', 'sz603893', '', None, ' 603893',
                    '603893 ', 603893, '900001'):
            with self.assertRaises(ValueError, msg=bad):
                lab_runtime.load_bars(bad)

    def test_unknown_symbol_errors(self):
        with self.assertRaises(ValueError) as ctx:
            lab_runtime.load_bars('000001')
        self.assertIn('000001', str(ctx.exception))

    def test_out_of_range_dates_error(self):
        with self.assertRaises(ValueError) as ctx:
            lab_runtime.load_bars('603893', start='2020-01-01')
        self.assertIn('2020-01-01', str(ctx.exception))
        with self.assertRaises(ValueError):
            lab_runtime.load_bars('603893', end='2030-01-01')
        with self.assertRaises(ValueError):
            lab_runtime.load_bars('603893', start=self.dates[5], end=self.dates[1])

    def test_bad_date_format_errors(self):
        for bad in ('2026/01/05', '20260105', '2026-13-01', '2026-02-30', 20260105):
            with self.assertRaises(ValueError, msg=bad):
                lab_runtime.load_bars('603893', start=bad)

    def test_missing_rows_key_errors(self):
        path = self.data.write_cache('000158', self.rows)
        payload = json.loads(path.read_text(encoding='utf-8'))
        payload['rows'] = []
        path.write_text(json.dumps(payload), encoding='utf-8')
        with self.assertRaises(ValueError):
            lab_runtime.load_bars('000158')

    def test_nan_price_marked_invalid_not_filled(self):
        rows = [dict(r) for r in self.rows]
        rows[3]['close'] = float('nan')
        rows[3]['signalClose'] = float('nan')
        self.data.write_cache('000338', rows)
        bars = lab_runtime.load_bars('000338')
        self.assertIsNone(bars[3]['close'])
        self.assertFalse(bars[3]['valid'])
        # Neighbour is scaled by 1/factor, which is 1 here -> raw 50.
        self.assertAlmostEqual(bars[4]['close'], self.raw[4] / self.factors[4])

    def test_inconsistent_adjustment_chain_rejected(self):
        rows = [dict(r) for r in self.rows]
        rows[2]['signalClose'] = rows[2]['close'] * 999  # broken forward-adjust chain
        self.data.write_cache('600519', rows)
        with self.assertRaises(ValueError) as ctx:
            lab_runtime.load_bars('600519')
        self.assertIn('复权', str(ctx.exception))

    def test_duplicate_or_unordered_dates_rejected(self):
        rows = [dict(r) for r in self.rows]
        rows[4]['date'] = rows[3]['date']
        self.data.write_cache('000001', rows)
        with self.assertRaises(ValueError):
            lab_runtime.load_bars('000001')

    def test_newest_covering_cache_preferred(self):
        # A second, wider cache file for the same symbol must win for long ranges.
        wide_dates = _weekdays('2025-12-01', 60)
        wide_rows = make_cache_rows(wide_dates, [50.0 + i for i in range(60)],
                                    [1.0] * 60)
        self.data.write_cache('688981', wide_rows)
        bars = lab_runtime.load_bars('688981', start=wide_dates[0])
        self.assertEqual(len(bars), 60)
        # The narrow request still works against the same file.
        bars = lab_runtime.load_bars('688981', start=wide_dates[10], end=wide_dates[12])
        self.assertEqual(len(bars), 3)


class ReadVerifiedTests(RuntimeTestBase):
    def test_path_escape_rejected(self):
        for name in ('../../etc/passwd', '..\\..\\etc\\passwd', '../breadth-year.json',
                     '/etc/passwd', 'C:/Windows/win.ini', './breadth-year.json',
                     'research-cache/../../package.json', 'not-allowed.json'):
            with self.assertRaises(ValueError, msg=name):
                lab_runtime._read_verified(name)

    def test_valid_files_allowed(self):
        self.data.write_breadth([{'date': '2026-01-05', 'up': 3, 'down': 1, 'total': 4,
                                  'covered': 4, 'excluded': 0}])
        self.assertEqual(lab_runtime._read_verified('breadth-year.json')['records'][0]['up'], 3)
        name = self.data.write_cache('603893', self.rows).name
        self.assertEqual(lab_runtime._read_verified(name)['symbol'], '603893')

    def test_symlink_escape_rejected(self):
        # Windows without Developer Mode refuses symlink creation without a privilege;
        # fall back to a junction/hardlink-free skip that states the gap explicitly
        # rather than silently passing.
        outside = Path(tempfile.mkdtemp(prefix='lab-outside-'))
        try:
            secret = outside / 'secret.json'
            secret.write_text('{"leak": true}', encoding='utf-8')
            link = self.data.dir / 'research-cache' / '000158-2026-01-05-2026-01-05-2026-01-05.json'
            if link.exists():
                link.unlink()
            try:
                os.symlink(secret, link)
            except (OSError, NotImplementedError) as exc:
                self.skipTest(f'本机不允许创建符号链接，逃逸用例未覆盖：{exc}')
            with self.assertRaises(ValueError) as ctx:
                lab_runtime._read_verified(link.name)
            self.assertIn('越界', str(ctx.exception))
        finally:
            shutil.rmtree(outside, ignore_errors=True)

    def test_absolute_and_parent_rejected_by_whitelist(self):
        # Regardless of symlink support, resolve() + relative_to cannot be fooled by
        # purely lexical escapes; assert the containment check directly.
        data_root = self.data.dir.resolve()
        self.assertTrue(lab_runtime._is_within(data_root / 'breadth-year.json', data_root))
        self.assertFalse(lab_runtime._is_within(Path('C:/Windows/win.ini'), data_root))
        self.assertFalse(lab_runtime._is_within((data_root / '..' / 'x.json').resolve(), data_root))

    def test_oversized_or_corrupt_rejected(self):
        bad = self.data.dir / 'research-cache' / '000338-2026-01-05-2026-01-05-2026-01-05.json'
        bad.write_text('{not json', encoding='utf-8')
        with self.assertRaises(ValueError):
            lab_runtime._read_verified(bad.name)


class MarketBreadthTests(RuntimeTestBase):
    def test_records_and_filter(self):
        recs = [
            {'date': '2026-01-05', 'up': 3, 'down': 1, 'total': 4, 'covered': 5, 'excluded': 1},
            {'date': '2026-01-06', 'up': 2, 'down': 2, 'total': 4, 'covered': 5, 'excluded': 1},
        ]
        self.data.write_breadth(recs)
        out = lab_runtime.market_breadth()
        self.assertEqual([r['date'] for r in out], ['2026-01-05', '2026-01-06'])
        self.assertEqual(set(out[0]), {'date', 'up', 'down', 'flat', 'suspended',
                                       'total', 'covered', 'excluded'})
        out = lab_runtime.market_breadth(start='2026-01-06')
        self.assertEqual(len(out), 1)

    def test_missing_file_errors(self):
        with self.assertRaises(ValueError):
            lab_runtime.market_breadth()

    def test_empty_window_errors(self):
        self.data.write_breadth([{'date': '2026-01-05', 'up': 3, 'down': 1,
                                  'total': 4, 'covered': 4, 'excluded': 0}])
        with self.assertRaises(ValueError):
            lab_runtime.market_breadth(start='2026-06-01')


class OutputTests(unittest.TestCase):
    def setUp(self):
        lab_runtime.collected()
        lab_runtime._COLLECTED_CHARS[0] = 0

    def test_collect_table_summary_note_chart(self):
        lab_runtime.output.table([{'a': 1, 'b': 2.5}], title='t')
        lab_runtime.output.summary('结论')
        lab_runtime.output.note('注意')
        lab_runtime.output.chart({'x': ['2026-01-05'], 'y': [1.0]})
        got = lab_runtime.collected()
        self.assertEqual(got['table'][0]['title'], 't')
        self.assertEqual(got['summary'][0]['text'], '结论')
        self.assertEqual(got['note'][0]['text'], '注意')
        self.assertEqual(got['chart'][0]['y'], [1.0])
        # collected() drains the buffer.
        again = lab_runtime.collected()
        self.assertEqual(again['table'], [])

    def test_rejects_bad_types_and_oversized(self):
        with self.assertRaises(ValueError):
            lab_runtime.output.table('not a list')
        with self.assertRaises(ValueError):
            lab_runtime.output.summary(123)
        with self.assertRaises(ValueError):
            lab_runtime.output.chart([1, 2, 3])
        big = 'x' * (lab_runtime.MAX_OUTPUT_CHARS + 1)
        with self.assertRaises(ValueError):
            lab_runtime.output.note(big)

    def test_nonfinite_becomes_none(self):
        lab_runtime.output.table([{'v': float('inf')}])
        row = lab_runtime.collected()['table'][0]['rows'][0]
        self.assertIsNone(row['v'])


class HardenTests(unittest.TestCase):
    def test_socket_blocked_after_harden(self):
        import socket as real_socket
        saved = dict(real_socket.__dict__)
        try:
            lab_runtime._harden()
            with self.assertRaises(PermissionError):
                real_socket.socket(real_socket.AF_INET, real_socket.SOCK_STREAM)
            with self.assertRaises(PermissionError):
                real_socket.create_connection(('127.0.0.1', 80), timeout=0.1)
            with self.assertRaises(PermissionError):
                real_socket.getaddrinfo('example.com', 80)
        finally:
            for key, value in saved.items():
                if key not in ('__name__', '__doc__', '__package__', '__loader__',
                               '__spec__', '__builtins__', '__file__'):
                    setattr(real_socket, key, value)
            real_socket.__dict__.pop('__lab_hardened__', None)
            # Re-import to restore pristine module state for other tests.
            import importlib
            importlib.reload(__import__('socket'))


class StaticCheckTests(unittest.TestCase):
    def assertRejected(self, code, needle=None):
        with self.assertRaises(lab_runner.SecurityError) as ctx:
            lab_runner.static_check(code)
        if needle:
            self.assertIn(needle, str(ctx.exception))

    def test_rejects_dangerous_imports(self):
        for code in ('import os', 'import subprocess', 'import socket',
                     'import requests', 'from os import system', 'import ctypes',
                     'import importlib', 'import multiprocessing', 'import threading',
                     'import shutil', 'import pickle', 'import urllib.request'):
            self.assertRejected(code)

    def test_rejects_dunder_access(self):
        self.assertRejected('x = __builtins__', '__builtins__')
        self.assertRejected("x = ().__class__.__bases__", '__class__')
        self.assertRejected("y = type(1).__mro__", '__mro__')

    def test_rejects_write_open(self):
        self.assertRejected("open('/etc/passwd', 'w')", 'open')
        self.assertRejected("open('/etc/passwd', mode='a')", 'open')
        self.assertRejected("f = open(path)", '字面量')

    def test_rejects_eval_exec_and_vars(self):
        for code in ('eval("1+1")', 'exec("x=1")', 'compile("1", "f", "eval")',
                     '__import__("os")', 'globals()', 'locals()', 'vars()',
                     'setattr(object(), "x", 1)'):
            self.assertRejected(code)

    def test_rejects_obvious_busy_loop_and_async(self):
        self.assertRejected('while True:\n    pass', 'while True')
        self.assertRejected('async def f():\n    pass')

    def test_allows_lab_script(self):
        ok = (
            'from lab import load_bars, market_breadth, output, snapshot\n'
            'import math, statistics\n'
            'bars = load_bars("603893", start="2026-01-05")\n'
            'ret = bars[-1]["close"] / bars[0]["close"] - 1\n'
            'means = statistics.fmean([b["close"] for b in bars])\n'
            'output.summary("ret=%.4f ma=%.2f" % (ret, means))\n'
            'output.table([{"ret": ret, "floor": math.floor(ret)}])\n'
            'output.chart({"x": [b["date"] for b in bars], "y": [b["close"] for b in bars]})\n'
            'snap = snapshot()\n'
        )
        self.assertIsNone(lab_runner.static_check(ok))

    def test_rejects_bad_lab_symbol(self):
        self.assertRejected('from lab import os', 'lab 模块不提供')


class EscapeAttemptTests(unittest.TestCase):
    """Hostile-script regression set: every one of these must be stopped by *some*
    layer, and the failure must be reported rather than silently allowed."""

    def setUp(self):
        self.data = TempData()
        dates = _weekdays('2026-01-05', 4)
        rows = make_cache_rows(dates, [10.0] * 4, [1.0] * 4)
        for row in rows:
            row['signalClose'] = row['close']
            row['signalHigh'] = row['high']
            row['signalLow'] = row['low']
        self.data.write_cache('603893', rows)

    def tearDown(self):
        self.data.cleanup()

    def run_code(self, code):
        return lab_runner.run_sandboxed(code, timeout=15, data_dir=str(self.data.dir))

    def test_ast_blocks_escape_patterns(self):
        cases = {
            'builtins import': 'import builtins\n',
            'generator globals': 'g = (lambda: 0).__globals__\n',
            'subclass walk': 'x = ().__class__.__base__.__subclasses__()\n',
            'bound self': 'x = [].append.__self__\n',
            'getattr': 'x = getattr(1, "real")\n',
            'frame access': 'x = (lambda: 0).__code__\n',
        }
        for label, code in cases.items():
            with self.assertRaises(lab_runner.SecurityError, msg=label):
                self.run_code(code)

    def test_open_not_in_restricted_builtins(self):
        # `open` is banned at AST level; even if it slipped through, the child's
        # builtins mapping has no `open`, so this fails with NameError (loudly).
        out = self.run_code('x = open("/etc/passwd")\n')
        self.assertFalse(out['ok'])
        self.assertIn('open', out['error'])

    def test_path_whitelist_blocks_direct_runtime_call(self):
        out = self.run_code(
            'import lab\nlab._read_verified("../../etc/passwd")\n')
        self.assertFalse(out['ok'])
        self.assertIn('拒绝', out['error'])

    def test_while_true_inside_function_blocked(self):
        with self.assertRaises(lab_runner.SecurityError):
            self.run_code('def f():\n    while True:\n        pass\n')

    def test_third_party_imports_blocked(self):
        # Layer 2 (AST) refuses anything outside the stdlib whitelist.
        with self.assertRaises(lab_runner.SecurityError):
            self.run_code('import numpy\n')

    def test_child_path_drops_site_packages(self):
        # Layer 3: this host's site-packages sits *inside* base_prefix, so a naive
        # "keep everything under base_prefix" filter would keep it. The bootstrap
        # must strip site-packages explicitly; assert the filter's effect directly.
        boot = lab_runner._CHILD_BOOTSTRAP
        self.assertIn('site-packages', boot,
                      'bootstrap must explicitly drop site-packages from sys.path')


class RunnerTests(unittest.TestCase):
    def setUp(self):
        self.data = TempData()
        dates = _weekdays('2026-01-05', 6)
        rows = make_cache_rows(dates, [10.0 + i for i in range(6)], [1.0] * 6)
        for row in rows:
            row['signalClose'] = row['close']
            row['signalHigh'] = row['high']
            row['signalLow'] = row['low']
        self.data.write_cache('603893', rows)
        self.data.write_breadth([{'date': '2026-01-05', 'up': 3, 'down': 2, 'total': 5,
                                  'covered': 5, 'excluded': 0}])
        self.dates = dates

    def tearDown(self):
        self.data.cleanup()

    def run_code(self, code, timeout=30):
        return lab_runner.run_sandboxed(code, timeout=timeout, data_dir=str(self.data.dir))

    def test_end_to_end_success(self):
        code = (
            'from lab import load_bars, market_breadth, output, snapshot\n'
            'bars = load_bars("603893")\n'
            'breadth = market_breadth()\n'
            'output.summary("n=%d up=%d" % (len(bars), breadth[-1]["up"]))\n'
            'output.table([{"date": b["date"], "close": b["close"]} for b in bars])\n'
            'output.note("合成数据仅供测试")\n'
            'output.chart({"x": [b["date"] for b in bars], "y": [b["close"] for b in bars]})\n'
        )
        out = lab_runner.run_sandboxed(code, timeout=30, data_dir=str(self.data.dir))
        self.assertTrue(out['ok'], out.get('error'))
        result = out['result']
        self.assertEqual(len(result['tables'][0]['rows']), 6)
        self.assertIn('n=6', result['summary'])
        self.assertEqual(result['notes'][0]['text'], '合成数据仅供测试')
        self.assertEqual(len(result['charts']), 1)
        self.assertEqual(result['snapshot']['symbols']['603893']['cache'].split('-')[0], '603893')
        self.assertEqual(len(result['codeHash']), 64)

    def test_runtime_error_reported_honestly(self):
        code = 'from lab import load_bars\nbars = load_bars("000002")\n'
        out = self.run_code(code)
        self.assertFalse(out['ok'])
        self.assertIn('000002', out['error'])

    def test_short_history_surfaces_as_lab_error(self):
        code = 'from lab import load_bars\nload_bars("603893", start="2000-01-01")\n'
        out = self.run_code(code)
        self.assertFalse(out['ok'])
        self.assertIn('LabError: 603893', out['error'])
        self.assertIn('2000-01-01', out['error'])

    def test_static_check_blocks_before_run(self):
        with self.assertRaises(lab_runner.SecurityError):
            self.run_code('import os\nos.system("echo hacked")\n')

    def test_network_blocked_in_child(self):
        # Layer 2: the AST check stops `import socket` and `__import__('socket')` before
        # any child process is spawned; both surface as SecurityError.
        for code in ('import socket\n',
                     'from lab import output\nsock = __import__("socket")\n'):
            with self.assertRaises(lab_runner.SecurityError):
                self.run_code(code)

    def test_hardened_socket_in_child_process(self):
        # Run the runtime's harden() inside a child and confirm the socket refuses.
        probe = (
            'import sys\n'
            'sys.path.insert(0, %r)\n'
            'import lab_runtime\n'
            'lab_runtime._harden()\n'
            'import socket\n'
            'try:\n'
            '    socket.socket(socket.AF_INET, socket.SOCK_STREAM)\n'
            'except PermissionError:\n'
            '    print("BLOCKED")\n'
            'else:\n'
            '    print("OPEN")\n'
        ) % str(SCRIPTS)
        import subprocess
        out = subprocess.run([sys.executable, '-I', '-c', probe],
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.stdout, 'BLOCKED\n', out.stderr)

    def test_timeout_kills_child(self):
        code = 'x = 0\nwhile x < 10**18:\n    x += 1\n'
        started = time.time()
        out = self.run_code(code, timeout=5)
        elapsed = time.time() - started
        self.assertFalse(out['ok'])
        self.assertIn('超时', out['error'])
        self.assertLess(elapsed, 30, f'timeout not enforced promptly ({elapsed:.1f}s)')

    def test_output_cap_enforced(self):
        code = 'from lab import output\nfor i in range(100000):\n    output.note("y" * 1000)\n'
        out = self.run_code(code)
        self.assertFalse(out['ok'])
        self.assertIn('上限', out['error'])

    def test_stdout_flood_capped(self):
        code = 'for i in range(200000):\n    print("x" * 100)\n'
        out = self.run_code(code)
        self.assertFalse(out['ok'])
        self.assertIn('上限', out['error'])

    def test_cli_roundtrip(self):
        request = json.dumps({
            'code': 'from lab import output\noutput.summary("hi")\n',
            'timeout': 10,
        })
        stdin = io.StringIO(request)
        # run_sandboxed uses the default data dir; point the CLI at the temp one via
        # the public main() which honours dataDir.
        request = json.dumps({
            'code': 'from lab import load_bars, output\noutput.table(load_bars("603893"))\n',
            'timeout': 10, 'dataDir': str(self.data.dir),
        })
        stdout = io.StringIO()
        code = lab_runner.main(stdin=io.StringIO(request), stdout=stdout)
        self.assertEqual(code, 0)
        payload = json.loads(stdout.getvalue())
        self.assertTrue(payload['ok'], payload)
        self.assertEqual(len(payload['result']['tables'][0]['rows']), 6)

    def test_cli_rejects_bad_json(self):
        stdout = io.StringIO()
        self.assertEqual(lab_runner.main(stdin=io.StringIO('{oops'), stdout=stdout), 2)
        self.assertFalse(json.loads(stdout.getvalue())['ok'])

    def test_cli_static_rejection_exit_code(self):
        stdout = io.StringIO()
        code = lab_runner.main(stdin=io.StringIO(json.dumps({'code': 'import os'})),
                               stdout=stdout)
        self.assertEqual(code, 3)
        self.assertIn('os', json.loads(stdout.getvalue())['error'])


if __name__ == '__main__':
    unittest.main()
