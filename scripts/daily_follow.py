"""Post-signal observations only; no mutation of the original picks."""
import json
import math
from bisect import bisect_left


COST_PCT = 0.20  # round trip, percentage points including assumed slippage
HORIZONS = (1, 3, 5, 10, 20)


def _positive(value):
    return isinstance(value, (float, int)) and math.isfinite(value) and value > 0


def _can_enter(item):
    price, stop, target = item['price'], item.get('stop'), item.get('target')
    return (_positive(price) and _positive(stop) and stop < price and
            ((_positive(target) and target > price) or
             (item['strategy'] in ('trend', 'engulf_flow') and target is None)))


def _observe(db, day, item, calendar, mode, previous=None):
    price, stop, target = item['price'], item.get('stop'), item.get('target')
    result: dict = dict(returns={}, exitPct=None, exitDay=None, anchor=None)
    start = bisect_left(calendar, day)
    if not _positive(price) or calendar[start:start+1] != [day]:
        return result
    dates = calendar[start+1:start+21]
    # A changed front-adjusted signal close invalidates comparisons with the
    # original snapshot. Preserve only observations already made on its basis.
    anchor = db.execute('SELECT close,low,high,volume FROM bars WHERE code=? AND date=?',
                        (item['code'], day)).fetchone()
    if not anchor or not all(map(_positive, anchor)):
        return previous or result
    expected = price if mode == 'close' else (previous or {}).get('anchor')
    if ((expected and not math.isclose(expected, anchor[0], abs_tol=0.00001))
            or not anchor[1] <= price <= anchor[2]):
        return previous or result
    result['anchor'] = anchor[0]
    result['entryLocked'] = anchor[1] == anchor[2]
    if not dates:
        return result
    trend = item['strategy'] == 'trend'
    has_target = _positive(target) and target > price
    eligible = _can_enter(item) and not result['entryLocked']
    sell_open = False
    if trend:
        history = calendar[max(0, start-18):start+1]
        past = list(db.execute('SELECT date,close,volume FROM bars WHERE code=? AND date BETWEEN ? AND ? '
                               'ORDER BY date', (item['code'], history[0], day)))
        closes = [c for _, c, v in past if _positive(c) and _positive(v)]
        if len(closes) != 19 or [r[0] for r in past] != history:
            eligible = False
    rows = db.execute('SELECT date,open,high,low,close,volume FROM bars WHERE code=? '
                      'AND date>? AND date<=? ORDER BY date', (item['code'], day, dates[-1]))
    for n, row in enumerate(rows, 1):
        date, op, high, low, close, volume = row
        if (n > len(dates) or date != dates[n-1] or not all(map(_positive, row[1:]))
                or not low <= min(op, close) <= max(op, close) <= high):
            break
        if n in HORIZONS:
            result['returns'][str(n)] = round((close / price - 1) * 100, 6)
        if not eligible or result['exitDay']:
            continue
        if high == low:  # no evidence of executable liquidity on locked days
            eligible = False
            continue
        if sell_open or op <= stop or (has_target and op >= target):
            sale = op
        elif low <= stop:  # Unknown intraday order: assume the stop came first.
            sale = stop
        elif has_target and high >= target:
            sale = target
        elif n == 20:
            sale = close
        else:
            if trend:
                closes.append(close)
                sell_open = close < math.fsum(closes[-20:]) / 20
            continue
        result.update(exitPct=round((sale / price - 1) * 100 - COST_PCT, 6), exitDay=date)
    return result


def _stat(strategy, outcomes):
    wins = [x for x in outcomes if x > 0]
    losses = [-x for x in outcomes if x < 0]
    n = len(outcomes)
    payoff = None
    if wins and losses:
        payoff = round((math.fsum(wins) / len(wins)) / (math.fsum(losses) / len(losses)), 6)
    return dict(strategy=strategy, n=n, payoff=payoff,
                winRate=round(100 * len(wins) / n, 6) if n else None,
                expectancy=round(math.fsum(outcomes) / n, 6) if n else None)


def _key(item):
    return item['strategy'], item['version'], item['code']


def _calendar(db, archived):
    sql = "SELECT date FROM bars WHERE code='INDEX'"
    if archived:
        sql += ' UNION SELECT date FROM follow_days'
    return [row[0] for row in db.execute(sql + ' ORDER BY date')]


def _lookup(db, days, run_id, day, mode, item, archived):
    previous = None
    if archived:
        row = db.execute('SELECT observation,final FROM follow_marks '
                         'WHERE run_id=? AND strategy=? AND code=?',
                         (run_id, item['strategy'], item['code'])).fetchone()
        if row:
            previous = json.loads(row[0])
            if row[1]:
                return previous
    return _observe(db, day, item, days, mode, previous)


def refresh(db):
    """Call after close/warm bars and picks are saved, before caller commits."""
    db.execute('CREATE TABLE IF NOT EXISTS follow_days(date TEXT PRIMARY KEY)')
    db.execute("""CREATE TABLE IF NOT EXISTS follow_marks(
        run_id TEXT, strategy TEXT, code TEXT, observation TEXT NOT NULL, final INTEGER NOT NULL,
        PRIMARY KEY(run_id,strategy,code)) WITHOUT ROWID""")
    db.execute('CREATE INDEX IF NOT EXISTS follow_picks_run ON picks(run_id)')
    db.execute('CREATE INDEX IF NOT EXISTS follow_runs_time ON runs(mode,date,at,id)')
    db.execute("INSERT OR IGNORE INTO follow_days SELECT date FROM bars WHERE code='INDEX'")
    days = _calendar(db, True)
    if not days:
        return
    pending = db.execute("""
        SELECT r.id,r.date,r.mode,p.payload FROM picks p JOIN runs r ON r.id=p.run_id
        WHERE r.date<=? AND NOT EXISTS (
            SELECT 1 FROM follow_marks m WHERE m.run_id=p.run_id AND m.strategy=p.strategy
            AND m.code=p.code AND m.final=1)
    """, (days[-1],))
    for run_id, day, mode, payload in pending:
        item = json.loads(payload)
        obs = _lookup(db, days, run_id, day, mode, item, True)
        final = bisect_left(days, day) + 20 < len(days)
        db.execute('INSERT OR REPLACE INTO follow_marks VALUES(?,?,?,?,?)',
                   (run_id, item['strategy'], item['code'], json.dumps(obs), final))


def enrich(db, run, items):
    """Return retrospective marks, but count only outcomes known at scan time."""
    archived = bool(db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='follow_marks'").fetchone())
    days = _calendar(db, archived)
    today, mode = run['date'], run['mode']
    index = bisect_left(days, today)
    prior = days[:index]
    hits = {_key(item): set() for item in items}
    versions, blocked, results = {}, {}, {}
    history = db.execute("""
        SELECT r.id,r.date,p.payload FROM runs r JOIN picks p ON p.run_id=r.id
        WHERE r.mode=? AND COALESCE(json_extract(r.summary,'$.version'),1)=?
          AND (r.date<? OR (r.date=? AND (r.at,r.id)<(?,?)))
        ORDER BY r.date,r.at,r.id
    """, (mode, run.get('version', 1), today, today, run['at'], run['id']))
    for run_id, day, payload in history:
        item = json.loads(payload)
        key = _key(item)
        strategy, version, _ = key
        versions[strategy] = version
        if key in hits and day < today:
            hits[key].add(day)
        if not _can_enter(item) or day <= blocked.get(key, ''):
            continue
        if day == today:
            blocked[key] = today
            continue
        obs = _lookup(db, days, run_id, day, mode, item, archived)
        if obs.get('entryLocked'):
            continue
        end = obs['exitDay']
        # Unknown paths reserve the whole horizon; never infer an early fill.
        horizon = bisect_left(days, day) + 20
        blocked[key] = end or (days[horizon] if horizon < len(days) else '9999-12-31')
        if end and (end < today or (end == today and mode == 'close')):
            results.setdefault((strategy, version), []).append(obs['exitPct'])

    output = []
    for item in items:
        versions[item['strategy']] = item['version']
        selected = hits[_key(item)]
        streak = 1
        for day in reversed(prior):
            if day not in selected:
                break
            streak += 1
        count = 1 + sum(day in selected for day in prior[-19:])
        obs = _lookup(db, days, run['id'], today, mode, item, archived)
        exit_pct = None if today <= blocked.get(_key(item), '') else obs['exitPct']
        output.append(dict(item, streak=streak, times20=count,
                           returns=obs['returns'], exitPct=exit_pct))
    stats = [_stat(k, results.get((k, v), [])) for k, v in versions.items()]
    return output, stats
