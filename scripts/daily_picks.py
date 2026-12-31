"""Daily picks CLI. No feed or strategy imports on the read path."""
import argparse
from contextlib import closing, contextmanager
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import json
import math
from pathlib import Path
import re
import sqlite3
import sys
from uuid import uuid4
import zlib


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def execute(path, mode, run_id=None, code=None):
    path = Path(path).resolve()
    if mode == 'bars':
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}', run_id or ''):
            raise ValueError('选股批次无效')
        if not re.fullmatch(r'[0-9]{6}', code or ''):
            raise ValueError('股票代码须为六位数字')
    if mode in ('list', 'bars'):
        if not path.exists():
            return {'bars': []} if mode == 'bars' else empty(run_id)
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
            db.execute('BEGIN')
            if mode == 'bars':
                return {'bars': snapshot_bars(db, run_id, code)}
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").fetchone():
                return empty(run_id)
            return listing(db, run_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    with writer(path), closing(sqlite3.connect(path, factory=FeedConnection)) as db:
        initialize(db)
        with db:
            import daily_feed
            import daily_follow
            if mode == 'warm':
                db.checkpoint_bars = True
                data = daily_feed.prepare(db, mode)
                for _ in data['rows']:
                    pass
                db.checkpoint_bars = False
                daily_follow.refresh(db)
                return {k: v for k, v in data.items() if k != 'rows'}
            if mode in ('1430', 'close'):
                today = daily_feed.now().date().isoformat()
                existing = db.execute('SELECT id FROM runs WHERE date=? AND mode=?', (today, mode)).fetchone()
                if existing:
                    return listing(db, existing[0])
            selected = scan(db, mode)
            if mode == 'close':
                daily_follow.refresh(db)
            return listing(db, selected)


class FeedConnection(sqlite3.Connection):
    # warm prepares eagerly. Each feed.store() executemany finishes a complete
    # history replacement or close insert; never checkpoint between DELETE and INSERT.
    checkpoint_bars = False

    def executemany(self, sql, parameters):
        result = super().executemany(sql, parameters)
        if self.checkpoint_bars:
            self.commit()
        return result


@contextmanager
def writer(path):
    # Independent SQLite reservation survives cache commits but not process death.
    with closing(sqlite3.connect(str(path) + '.lock', timeout=0)) as lock:
        try:
            lock.execute('BEGIN IMMEDIATE')
        except sqlite3.OperationalError as exc:
            if 'locked' not in str(exc):
                raise
            raise RuntimeError('已有选股任务正在运行') from exc
        yield


def initialize(db):
    db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,date TEXT,mode TEXT,at TEXT,summary TEXT);
        CREATE UNIQUE INDEX IF NOT EXISTS automatic_run ON runs(date,mode) WHERE mode IN ('1430','close');
        CREATE INDEX IF NOT EXISTS runs_mode_date ON runs(mode,date);
        CREATE TABLE IF NOT EXISTS picks(run_id TEXT,code TEXT,strategy TEXT,payload TEXT,
                                         PRIMARY KEY(run_id,code,strategy));
        CREATE TABLE IF NOT EXISTS snapshots(run_id TEXT,code TEXT,payload BLOB,
                                             PRIMARY KEY(run_id,code));
        CREATE TABLE IF NOT EXISTS benchmarks(run_id TEXT PRIMARY KEY,payload BLOB);
    """)


def empty(run_id):
    result: dict = dict(runs=[], run=None, items=[], stats=[], busy=False)
    if run_id is not None:
        result['notice'] = '未找到该选股批次'
    return result


def change_pct(bars):
    if len(bars) < 2:
        return None
    previous, current = (Decimal(str(bar['close'])) for bar in bars[-2:])
    if previous <= 0 or current <= 0:
        return None
    try:
        pct = (current - previous) * 100 / previous
        return float(pct.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP))
    except InvalidOperation:
        return None


def listing(db, run_id):
    result = empty(run_id)
    runs = [json.loads(row[0]) for row in db.execute('SELECT summary FROM runs ORDER BY at DESC,rowid DESC')]
    result['runs'] = runs
    selected = next((r for r in runs if run_id is None or r['id'] == run_id), None)
    if selected is None:
        return result
    import daily_follow
    items = [json.loads(row[0]) for row in db.execute(
        'SELECT payload FROM picks WHERE run_id=? ORDER BY code,strategy', (selected['id'],))]
    changes = {}
    for item in items:
        if 'changePct' in item:
            continue
        code = item['code']
        if code not in changes:
            try:
                changes[code] = change_pct(snapshot_bars(db, selected['id'], code))
            except ValueError:
                changes[code] = None
        item['changePct'] = changes[code]
    items, stats = daily_follow.enrich(db, selected, items)
    menu = [dict(r, warnings=[]) if r['id'] != selected['id'] and r['warnings'] else r for r in runs]
    return dict(runs=menu, run=selected, items=items, stats=stats, busy=False)


def snapshot_bars(db, run_id, code):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not {'runs', 'picks', 'snapshots'} <= tables:
        return []
    row = db.execute("""
        SELECT s.payload, r.date FROM snapshots s JOIN runs r ON r.id=s.run_id
        WHERE s.run_id=? AND s.code=?
          AND EXISTS (SELECT 1 FROM picks p WHERE p.run_id=s.run_id AND p.code=s.code)
    """, (run_id, code)).fetchone()
    if row is None:
        return []
    try:
        raw = json.loads(zlib.decompress(row[0]))
        if not isinstance(raw, dict) or raw.get('code', code) != code:
            raise ValueError
        bars = raw.get('bars', [])
        if not isinstance(bars, list):
            raise ValueError
        result = []
        for bar in bars:
            day = date.fromisoformat(bar['date']).isoformat()
            if result and day <= result[-1]['date']:
                raise ValueError
            values = {key: bar[key] for key in ('open', 'close', 'low', 'high', 'volume', 'amount')}
            if any(type(v) not in (int, float) or not math.isfinite(v) for v in values.values()):
                raise ValueError
            result.append(dict(date=day, **values))
        if result and result[-1]['date'] != row[1]:
            raise ValueError
        return result
    except (zlib.error, ValueError, TypeError, KeyError, OverflowError) as exc:
        raise ValueError('选股行情快照损坏') from exc


def pack(data):
    return zlib.compress(encode(data).encode('utf8'), 1)


def scan(db, mode):
    import daily_feed
    import daily_five
    import daily_flow
    data = daily_feed.prepare(db, mode)
    flows, source = daily_flow.ranking(data['market'], data['warnings'])
    if mode in ('1430', 'close'):
        existing = db.execute('SELECT id FROM runs WHERE date=? AND mode=?', (data['date'], mode)).fetchone()
        if existing:
            db.rollback()
            return existing[0]
    run_id = uuid4().hex
    valid = count = 0
    # The feed shares one index window across all symbols. Archive it once,
    # not once per stock. Keep non-matches too, independent of rolling bars.
    for row in data['rows']:
        row['flowRank'], row['flow'] = flows.get(row['code'], (None, None))
        benchmark = row['benchmark']
        if not valid:
            db.execute('INSERT INTO benchmarks VALUES (?,?)', (run_id, pack(benchmark)))
        if row['bars'][-1]['date'] != data['date'] or benchmark[-1]['date'] != data['date']:
            raise ValueError('行情快照与批次日期不一致')
        raw = {key: value for key, value in row.items() if key != 'benchmark'}
        db.execute('INSERT INTO snapshots VALUES (?,?,?)', (run_id, row['code'], pack(raw)))
        valid += 1
        matches = daily_five.evaluate(row)
        change = change_pct(row['bars']) if matches else None
        for pick in matches:
            pick['changePct'] = change
            pick['compositeScore'] = 20 * len(matches)
            pick['quoteAt'] = row.get('quoteAt', data['at'])
            db.execute('INSERT INTO picks VALUES (?,?,?,?)',
                       (run_id, row['code'], pick['strategy'], encode(pick)))
            count += 1
    if (not valid and not data.get('emptyPool')) or valid > data['total']:
        raise ValueError('无有效行情或覆盖异常')
    summary = dict(version=2, flowSource=source, id=run_id, date=data['date'], mode=mode, at=data['at'],
                   total=data['total'], valid=valid, count=count, warnings=data['warnings'])
    db.execute('INSERT INTO runs VALUES (?,?,?,?,?)',
               (run_id, data['date'], mode, data['at'], encode(summary)))
    return run_id


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True)
    parser.add_argument('--mode', required=True, choices=('list', 'bars', 'manual', '1430', 'close', 'warm', 'now'))
    parser.add_argument('--id')
    parser.add_argument('--code')
    args = parser.parse_args()
    try:
        print(encode(execute(args.db, args.mode, args.id, args.code)))
    except Exception as exc:
        message = ' '.join(str(exc).split())[:180] or type(exc).__name__
        print(f'每日选股失败：{message}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
