"""Daily screening feed. All timestamps are mainland China local time."""
from datetime import datetime

import requests

import pick_quotes as quotes

WINDOW = 150
DATA_ERRORS = (requests.RequestException, ValueError, KeyError, TypeError, IndexError)
FIELDS = ('date', 'open', 'high', 'low', 'close', 'volume', 'amount')


def in_pool(quote):
    return quote['bar']['amount'] >= 300_000_000 and quote['cap'] >= 10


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


def series(db, session, symbol, dates, quote, closed, warnings, cache_only, mode=None):
    code = symbol[2:]
    previous = dates[-2]
    bars = load(db, code, previous)
    if not bars or bars[-1]['date'] != previous or bars[-1]['close'] != quote['prev']:
        if cache_only:
            raise ValueError('预热缓存缺失或昨收不一致，14:30跳过补取')
        # A cold, lazy iterator can outlive the trading session. Refuse a
        # different adjustment date or a post-close history for an intraday run.
        def guard():
            at = now()
            # now 模式在收盘后仍按实时快照运行；只取截止昨日的 qfq 历史，
            # 不写当日 bar，因此不应被"跨交易时段"拦截。
            if (at.date().isoformat() != dates[-1]
                    or (not closed and at.hour >= 15 and mode != 'now')):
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


def stream(db, symbols, snapshots, benchmark, closed, warnings, cache_only, mode=None):
    dates = [b['date'] for b in benchmark]
    with requests.Session() as session:
        for symbol in symbols:
            quote = snapshots.get(symbol)
            if not quote:
                continue
            try:
                bars = series(db, session, symbol, dates, quote, closed, warnings, cache_only, mode)
            except DATA_ERRORS as exc:
                warnings.append(f'{symbol} 历史行情不可用：{exc}')
                continue
            yield dict(code=symbol[2:], name=quote['name'], cap=quote['cap'], quoteAt=quote['at'].isoformat(),
                       bars=bars, benchmark=benchmark[-WINDOW:])


def check_mode(mode, at):
    if mode not in ('1430', 'manual', 'close', 'warm', 'now'):
        raise ValueError('无效行情模式')
    if mode == '1430' and (at.hour, at.minute) != (14, 30):
        raise ValueError('仅允许北京时间14:30:00至14:30:59采样')
    if mode == 'close' and at.hour < 15:
        raise ValueError('尚未收盘')
    if mode == 'now':
        minute = at.hour * 100 + at.minute
        if at.weekday() >= 5:
            raise ValueError('周末无实时行情')
        # 交易时段 9:30-11:30、13:00-15:00，以及收盘后当日快照；午休与开盘前拒绝。
        if not (930 <= minute <= 1130 or minute >= 1300):
            raise ValueError('非实时交易时段：仅允许9:30-11:30、13:00-15:00或收盘后当日快照')


def valid(quote, mode, at):
    stamp = quote['at']
    minute = stamp.hour * 100 + stamp.minute
    if (stamp > at or stamp.date() != at.date() or stamp.weekday() >= 5
            or quote['bar']['date'] != stamp.date().isoformat()):
        return False
    if mode == '1430' and minute != 1430:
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


def universe(db, session, mode, history, at):
    if mode == 'manual':
        return quotes.universe(session)
    db.execute('CREATE TABLE IF NOT EXISTS feed_pool(symbol TEXT PRIMARY KEY, fetched TEXT)')
    if mode == '1430':
        # Last completed session, including weekends and exchange holidays.
        today = at.date().isoformat()
        previous = next((b['date'] for b in reversed(history) if b['date'] < today), today)
        rows = db.execute('SELECT symbol FROM feed_pool WHERE fetched BETWEEN ? AND ? ORDER BY rowid',
                          (previous + 'T15:00:00', at.isoformat()))
        cached = [r[0] for r in rows]
        return (cached, []) if cached else quotes.universe(session)
    symbols, records = quotes.universe(session)
    db.execute('DELETE FROM feed_pool')
    db.executemany('INSERT INTO feed_pool VALUES (?,?)', ((s, at.isoformat()) for s in symbols))
    return symbols, records


def prepare(db, mode):
    """Caller owns the transaction. Exhaust rows before reading final warnings.

    Capture all live quotes before starting slower, one-symbol-at-a-time history
    reads. Warm performs the writes eagerly and returns an empty iterator.
    """
    check_mode(mode, now())
    warnings = []
    with requests.Session() as session:
        history = quotes.history(session, quotes.INDEX)
        symbols, records = universe(db, session, mode, history, now())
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
    if not valid(index, mode, at):
        raise ValueError('指数快照已过期')
    for symbol, quote in list(snapshots.items()):
        if not valid(quote, mode, at) or not quotes.eligible(symbol, quote['name']):
            warnings.append(f'{symbol} 快照过期、时点异常或已不符合股票池')
            del snapshots[symbol]
    # now 模式按实时快照筛选，任何时点都不得把当日 bar 写成收盘历史。
    closed = at.hour >= 15 and mode != 'now'
    prior = [b for b in history if b['date'] < day]
    if len(prior) < WINDOW or prior[-1]['close'] != index['prev']:
        raise ValueError('上证指数历史不足或昨收不一致')
    benchmark = prior[-WINDOW + int(closed):] + [index['bar']]
    initialize(db, benchmark if closed else benchmark[:-1])
    cache_only = False
    if mode == '1430' and len(symbols) >= 100:
        cached = {r[0] for r in db.execute('SELECT code FROM bars WHERE date=?', (prior[-1]['date'],))}
        cache_only = sum(s[2:] in cached for s in symbols) >= 100
    quoted = len(snapshots)
    # A partial formal close cannot be replaced by the scheduled retry.
    if mode == 'close' and quoted < len(symbols) * 0.90:
        raise ValueError(f'收盘快照覆盖不足90%（{quoted}/{len(symbols)}）')
    if mode != 'warm':
        for symbol, quote in list(snapshots.items()):
            if not in_pool(quote):
                # Continue tracking historical picks even after turnover falls.
                if closed and db.execute(
                        'SELECT 1 FROM bars WHERE code=? AND date=? AND close=?',
                        (symbol[2:], prior[-1]['date'], quote['prev'])).fetchone():
                    store(db, symbol[2:], [quote['bar']])
                del snapshots[symbol]
    rows = stream(db, symbols, snapshots, benchmark, closed, warnings, cache_only, mode)
    if mode == 'warm':
        if not sum(1 for _ in rows):
            raise ValueError('预热未取得有效历史行情')
    result = dict(date=day, at=index['at'].isoformat(), total=len(symbols),
                  warnings=warnings, rows=rows)
    if mode != 'warm':
        result['market'] = records
        result['emptyPool'] = quoted > 0 and not snapshots
    return result
