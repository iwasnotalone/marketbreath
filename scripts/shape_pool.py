"""Same-session shape scan over local Sina breadth snapshots (Python 3.9)."""
import json
import math
import os
import re
import sys
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path


class ScanError(ValueError):
    pass


SYMBOL = re.compile(r'(?:00|30|60|68)[0-9]{4}')
BOUNDS = {'days': (30, 180), 'minTouches': (1, 6), 'maxDrift': (1, 50),
          'edge': (5, 30), 'limit': (1, 50)}


def validate(q):
    if not isinstance(q, dict) or set(q) != set(BOUNDS) | {'symbol', 'stage', 'mode'}:
        raise ScanError('请完整提供扫描参数，不能添加其他字段')
    if not isinstance(q['symbol'], str) or not SYMBOL.fullmatch(q['symbol']):
        raise ScanError('请提供六位沪深 A 股代码')
    if q['mode'] not in ('logic', 'path') or q['stage'] not in ('any', 'same', 'lower', 'middle', 'upper'):
        raise ScanError('扫描模式或阶段不正确')
    for key, (lo, hi) in BOUNDS.items():
        if type(q[key]) is not int or not lo <= q[key] <= hi:
            raise ScanError(f'{key} 须为 {lo} 至 {hi} 的整数')


def read_json(path):
    return json.loads(path.read_bytes())


def snapshot(folder, end, days, published):
    raw = read_json(folder / 'universe.json')
    names = {}
    for item in raw:
        code = item['code']
        if SYMBOL.fullmatch(code):
            if code in names or not isinstance(item['name'], str) or not item['name'].strip():
                raise ScanError('股票池重复或名称缺失')
            names[code] = item['name']
    if not names:
        raise ScanError('沪深股票池为空')
    expected = []
    if published and published['metadata']['end'] == end:
        if published['metadata']['universeSize'] != len(names):
            raise ScanError('股票池与广度规模不一致')
        expected = [r['date'] for r in published['records'][-days:]]
        if len(expected) != days or expected[-1] != end:
            raise ScanError('广度交易日不完整')

    # Count each security at most once per date. A suspension in the prototype
    # must not shift the entire market window back by one session.
    counts = Counter()
    windows = {}
    errors = {}
    for code in names:
        try:
            rows = read_json(folder / 'daily' / (code + '.json'))
            if not isinstance(rows, list) or not rows:
                raise ValueError
            tail = rows[-days:]
            dates = [r['date'] for r in tail]
            if dates[-1] > end or any(a >= b for a, b in zip(dates, dates[1:])):
                raise ValueError
            counts.update(dates)
            if dates[-1] != end:
                errors[code] = '末日停牌或缺失'
            elif len(tail) != days:
                errors[code] = '交易日不足'
            else:
                windows[code] = tail
        except OSError:
            errors[code] = '日线文件缺失或不可读'
        except (KeyError, ValueError, TypeError):
            errors[code] = '日线损坏或日期乱序重复'

    calendar = sorted(d for d, n in counts.items() if n >= len(names) * .8)[-days:]
    if (len(calendar) != days or calendar[-1] != end or (expected and calendar != expected)
            or any(date.fromisoformat(d).weekday() >= 5 for d in calendar)):
        raise ScanError('快照截断或交易日覆盖不足')
    return names, windows, errors, calendar


def latest(root, days, today, warnings):
    try:
        published = read_json(root / 'breadth-year.json')
    except FileNotFoundError:
        published = None
    except (OSError, ValueError):
        raise ScanError('年度广度数据不可读')
    for folder in sorted((root / 'cache').glob('sina_*'), reverse=True):
        match = re.fullmatch(r'sina_([0-9]{4})_(\1-[0-9]{2}-[0-9]{2})', folder.name)
        if not match:
            continue
        end = match[2]
        try:
            age = (today - date.fromisoformat(end)).days
            if age < 0 or age > 7 or (published and published['metadata']['end'] > end):
                continue
            result = snapshot(folder, end, days, published)
        except (OSError, ValueError, KeyError, TypeError):
            warnings.append(f'{end} 快照不完整，已跳过')
            continue
        if age:
            warnings.append(f'使用截至 {end} 的本地快照，不是实时行情')
        return result
    raise ScanError('没有近 7 天内交易日覆盖完整的沪深快照，请更新广度缓存')


def price(value):
    if isinstance(value, bool):
        raise ValueError
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise ValueError
    return number


def adjusted(rows):
    series = [price(r['close']) for r in rows]
    refs = [price(r['reference']) for r in rows]
    # adjusted[t-1] = adjusted[t] / (raw_close[t] / reference[t]).
    scale = 1.0
    for i in range(len(rows) - 1, 0, -1):
        scale *= refs[i] / series[i - 1]
        series[i - 1] = price(scale * series[i - 1])
    return series


def touches(flags):
    # One uninterrupted stay along an edge counts as one visit.
    count = 0
    previous = False
    for flag in flags:
        if flag and not previous:
            count += 1
        previous = flag
    return count


def describe(code, name, series, q):
    lo, hi = min(series), max(series)
    if hi == lo:
        raise ScanError('收盘价无波动')
    path = [(v - lo) / (hi - lo) for v in series]
    edge = q['edge'] / 100
    lower = touches(x <= edge for x in path)
    upper = touches(x >= 1 - edge for x in path)
    stage = 'lower' if path[-1] <= edge else 'upper' if path[-1] >= 1 - edge else 'middle'
    n = len(series)
    center = (n - 1) / 2
    mean = sum(series) / n
    slope = sum((i - center) * (v - mean) for i, v in enumerate(series)) / (n * (n*n - 1) / 12)
    start = mean - center * slope
    if start <= 0:
        raise ScanError('拟合起点非正')
    drift = 100 * slope * (n - 1) / start
    passes = min(lower, upper) >= q['minTouches'] and abs(drift) <= q['maxDrift']
    item = dict(symbol=code, name=name, close=series[-1], low=lo, high=hi,
                position=100 * path[-1], stage=stage, lowerTouches=lower,
                upperTouches=upper, drift=drift, score=100, passes=passes, series=series)
    return item, path


def score(item, path, ref, target, mode):
    if mode == 'path':
        distance = math.sqrt(sum((a-b)**2 for a, b in zip(path, target)) / len(path))
    else:
        width = (item['high'] - item['low']) / item['low']
        base = (ref['high'] - ref['low']) / ref['low']
        distance = .30 * abs(width-base) / max(width, base)
        distance += .30 * min(1, abs(item['drift']-ref['drift']) / 30)
        for key in ('lowerTouches', 'upperTouches'):
            distance += .15 * abs(item[key]-ref[key]) / max(item[key], ref[key])
        distance += .10 * abs(path[-1]-target[-1])
    return round(100 * max(0, 1-distance), 4)


def scan(q, root, today) -> dict:
    validate(q)
    warnings = ['使用当前沪深股票池回溯，存在幸存者偏差；缺失交易日不填补。']
    # 原型停牌会让整窗失败；按缺口后可用交易日缩短窗口，并在结果里如实说明。
    requested = q['days']
    days = requested
    local = list(warnings)
    while True:
        try:
            # 每轮用干净的告警列表，避免重试时把同一条快照说明重复追加。
            local = list(warnings)
            names, windows, errors, calendar = latest(root, days, today, local)
            if q['symbol'] not in names:
                raise ScanError('原型不在本次沪深股票池中')
            rows = windows.get(q['symbol'])
            if rows is not None and [r['date'] for r in rows] == calendar:
                break
            gap = max(set(calendar) - {r['date'] for r in rows}) if rows else '缺口'
            available = len(calendar) - calendar.index(gap) - 1
            raise ScanError('window too long: %d' % available)
        except ScanError as exc:
            match = re.fullmatch(r'window too long: (\d+)', str(exc))
            if not match or int(match.group(1)) < 30:
                if match:
                    raise ScanError('原型在 %d 日窗口内有停牌缺口，之后仅剩 %s 个交易日，不足 30 日最小值；请缩短交易日数。' % (days, match.group(1)))
                raise
            warnings = local + ['原型在 %d 日窗口内有停牌缺口，已缩短为 %s 个交易日。' % (days, match.group(1))]
            days = int(match.group(1))
    q = dict(q, days=days)
    symbol = q['symbol']

    def analyze(code):
        if code in errors:
            raise ScanError(errors[code])
        rows = windows[code]
        if [r['date'] for r in rows] != calendar:
            if code == symbol:
                gap = max(set(calendar) - {r['date'] for r in rows})
                available = len(calendar) - calendar.index(gap) - 1
                raise ScanError(f'缺少 {gap} 行情，不能补齐；该日之后仅有 {available} 个交易日')
            raise ScanError('窗口停牌或交易日错位')
        try:
            series = adjusted(rows)
        except (KeyError, TypeError, ValueError, ArithmeticError):
            raise ScanError('收盘价或参考价无效')
        return describe(code, names[code], series, q)

    try:
        ref, target = analyze(symbol)
    except ScanError as exc:
        raise ScanError(f'原型 {symbol}：{exc}')
    if not ref['passes']:
        warnings.append('原型未通过箱体条件，仍可比较相似度，不代表已形成箱体。')
    stage = ref['stage'] if q['stage'] == 'same' else q['stage']
    excluded = Counter()
    results = []
    for code in names:
        if code == symbol:
            continue
        try:
            item, path = analyze(code)
        except ScanError as exc:
            excluded[str(exc)] += 1
            continue
        if stage != 'any' and item['stage'] != stage:
            continue
        if q['mode'] == 'logic' and not item['passes']:
            continue
        item['score'] = score(item, path, ref, target, q['mode'])
        results.append(item)
    results.sort(key=lambda item: (-item['score'], item['symbol']))
    return dict(asOf=calendar[-1], start=calendar[0], dates=calendar, requestedDays=requested, days=len(calendar), universe=len(names),
                covered=len(names)-sum(excluded.values()), excluded=dict(excluded),
                matched=len(results), reference=ref, results=results[:q['limit']], warnings=warnings)


if __name__ == '__main__':
    try:
        root = Path(os.environ.get('DATA_DIR') or Path(__file__).resolve().parents[1] / 'data')
        today = datetime.now(timezone(timedelta(hours=8))).date()
        response = scan(json.loads(sys.stdin.buffer.read()), root, today)
        output = json.dumps(response, ensure_ascii=False, allow_nan=False)
    except ScanError as exc:
        output = json.dumps({'error': str(exc)}, ensure_ascii=False)
    except (ValueError, TypeError, KeyError, ArithmeticError, OSError, RecursionError):
        output = '{"error":"请求或行情缓存格式错误"}'
    sys.stdout.buffer.write(output.encode('utf-8'))
