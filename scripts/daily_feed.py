"""Daily screening feed. All timestamps are mainland China local time."""
from datetime import datetime

import requests

import pick_quotes as quotes

WINDOW = 150
DATA_ERRORS = (requests.RequestException, ValueError, KeyError, TypeError, IndexError)
FIELDS = ('date', 'open', 'high', 'low', 'close', 'volume', 'amount')


def now():
    return datetime.now(quotes.TZ)


def store(db, code, bars):
    db.executemany('INSERT OR REPLACE INTO bars(code,date,open,high,low,close,volume,amount) '
                   'VALUES (?,?,?,?,?,?,?,?)',
                   ((code, *(b[k] for k in FIELDS)) for b in bars))


def load(db, code, end):
    rows = db.execute('SELECT date,open,high,low,close,volume,amount FROM bars '
                      'WHERE code=? AND date<=? ORDER BY date', (code, end))
    return [dict(zip(FIELDS, row)) for row in rows]


def series(db, session, symbol, dates, quote, closed, warnings):
    code = symbol[2:]
    previous = dates[-2]
    bars = load(db, code, previous)
    if not bars or bars[-1]['date'] != previous or bars[-1]['close'] != quote['prev']:
        # A cold, lazy iterator can outlive the trading session. Refuse a
        # different adjustment date or a post-close history for an intraday run.
        def guard():
            at = now()
            if at.date().isoformat() != dates[-1] or (not closed and at.hour >= 15):
                raise ValueError('历史请求已跨交易时段，请提前预热')

        guard()
        fresh = quotes.history(session, symbol)
        guard()
        bars = [b for b in fresh if dates[0] <= b['date'] <= previous]
        if not bars or bars[-1]['date'] != previous or bars[-1]['close'] != quote['prev']:
            raise ValueError('昨日行情缺失或前复权与昨收不一致')
        db.execute('DELETE FROM bars WHERE code=?', (code,))
        store(db, code, bars)
    if closed:
        store(db, code, [quote['bar']])
    # Do not concatenate trading periods across a suspension or missing data.
    n = 0
    for bar, expected in zip(reversed(bars), reversed(dates[:-1])):
        if bar['date'] != expected:
            break
        n += 1
    if n < WINDOW - 1:
        warnings.append(f'{symbol} 历史缺口，仅使用连续{n + 1}日')
    return bars[-min(n, WINDOW - 1):] + [quote['bar']]


def stream(db, symbols, snapshots, benchmark, closed, warnings):
    dates = [b['date'] for b in benchmark]
    with requests.Session() as session:
        for symbol in symbols:
            quote = snapshots.get(symbol)
            if not quote:
                continue
            try:
                bars = series(db, session, symbol, dates, quote, closed, warnings)
            except DATA_ERRORS as exc:
                warnings.append(f'{symbol} 历史行情不可用：{exc}')
                continue
            yield dict(code=symbol[2:], name=quote['name'], cap=quote['cap'], quoteAt=quote['at'].isoformat(),
                       bars=bars, benchmark=benchmark[-WINDOW:])


def check_mode(mode, at):
    if mode not in ('1430', 'manual', 'close', 'warm'):
        raise ValueError('无效行情模式')
    if mode == '1430' and not 1430 <= at.hour * 100 + at.minute < 1435:
        raise ValueError('仅允许北京时间14:30至14:35前采样')
    if mode == 'close' and at.hour < 15:
        raise ValueError('尚未收盘')


def valid(quote, mode, at):
    stamp = quote['at']
    minute = stamp.hour * 100 + stamp.minute
    if (stamp > at or stamp.date() != at.date() or stamp.weekday() >= 5
            or quote['bar']['date'] != stamp.date().isoformat()):
        return False
    if mode == '1430' and not 1430 <= minute < 1435:
        return False
    if at.hour >= 15:
        return minute >= 1500
    return (930 <= minute <= 1130 or 1300 <= minute < 1500) and (at - stamp).total_seconds() <= 120


def initialize(db, completed):
    if len(completed) != WINDOW:
        raise ValueError('上证指数历史不足150日')
    db.execute('CREATE TABLE IF NOT EXISTS bars(code TEXT,date TEXT,open REAL,high REAL,'
               'low REAL,close REAL,volume REAL,amount REAL,PRIMARY KEY(code,date))')
    db.execute('DELETE FROM bars WHERE date<?', (completed[0]['date'],))
    store(db, 'INDEX', completed)


def warm_history(db, session, symbols, history, at, warnings):
    # No usable live snapshot (pre-open, weekend or lunch). Never manufacture one.
    today = at.date().isoformat()
    completed = [b for b in history if b['date'] < today or
                 (at.hour >= 15 and b['date'] == today)][-WINDOW:]
    initialize(db, completed)
    days = {b['date'] for b in completed}
    end = completed[-1]['date']
    warnings.append(f'仅预热已收盘历史，截至{end}，无实时快照')
    valid_count = 0
    for symbol in symbols:
        code = symbol[2:]
        cached = load(db, code, end)
        if cached and cached[-1]['date'] == end:
            valid_count += 1
            continue
        try:
            bars = [b for b in quotes.history(session, symbol) if b['date'] in days]
            if not bars or bars[-1]['date'] != end:
                raise ValueError('最新收盘日线缺失')
        except DATA_ERRORS as exc:
            warnings.append(f'{symbol} 历史行情不可用：{exc}')
            continue
        if len(bars) != WINDOW:
            warnings.append(f'{symbol} 历史缺口，仅取得{len(bars)}日')
        db.execute('DELETE FROM bars WHERE code=?', (code,))
        store(db, code, bars)
        valid_count += 1
    if not valid_count:
        raise ValueError('预热未取得有效历史行情')
    return dict(date=end, at=at.isoformat(), total=len(symbols), warnings=warnings, rows=iter(()))


def prepare(db, mode):
    """Caller owns the transaction. Exhaust rows before reading final warnings.

    Capture all live quotes before starting slower, one-symbol-at-a-time history
    reads. Warm performs the writes eagerly and returns an empty iterator.
    """
    check_mode(mode, now())
    warnings = []
    with requests.Session() as session:
        symbols = quotes.universe(session)
        history = quotes.history(session, quotes.INDEX)
        index = quotes.batch(session, [quotes.INDEX], warnings).get(quotes.INDEX)
        if not index or not valid(index, mode, now()):
            if mode == 'warm':
                return warm_history(db, session, symbols, history, now(), warnings)
            raise ValueError('上证指数行情缺失或过期')
        snapshots = {}
        for start in range(0, len(symbols), 100):
            snapshots.update(quotes.batch(session, symbols[start:start + 100], warnings))
    day = index['bar']['date']
    at = now()
    check_mode(mode, at)
    if not valid(index, mode, at):
        raise ValueError('指数快照已过期')
    for symbol, quote in list(snapshots.items()):
        if not valid(quote, mode, at) or not quotes.eligible(symbol, quote['name']):
            warnings.append(f'{symbol} 快照过期、时点异常或已不符合股票池')
            del snapshots[symbol]
    closed = at.hour >= 15
    prior = [b for b in history if b['date'] < day]
    if len(prior) < WINDOW or prior[-1]['close'] != index['prev']:
        raise ValueError('上证指数历史不足或昨收不一致')
    benchmark = prior[-WINDOW + int(closed):] + [index['bar']]
    initialize(db, benchmark if closed else benchmark[:-1])
    rows = stream(db, symbols, snapshots, benchmark, closed, warnings)
    if mode == 'warm':
        if not sum(1 for _ in rows):
            raise ValueError('预热未取得有效历史行情')
    return dict(date=day, at=index['at'].isoformat(), total=len(symbols),
                warnings=warnings, rows=rows)
