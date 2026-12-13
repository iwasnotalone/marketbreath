"""One JSON request per process; cache-only execution needs just the standard library."""
from bisect import bisect_left
from contextlib import redirect_stdout
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import json
import math
import os
from pathlib import Path
import re
from statistics import fmean
import sys


CACHE = Path(os.environ.get('DATA_DIR', Path(__file__).resolve().parents[1] / 'data')) / 'research-cache'
# Fixed distance scales (percentage points or multiples), never fitted to future observations.
METRICS = [('5日涨幅', '%', 5), ('20日均线乖离率', '%', 5), ('当日振幅（相对昨收）', '%', 2),
           ('当日量 / 前5日均量', '倍', 0.5), ('5日均线相对20日均线偏离', '%', 3)]


class StudyError(Exception):
    pass


def valid_day(value):
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def parse(payload, last_day):
    if not isinstance(payload, dict):
        raise StudyError('请输入研究参数对象')
    cases = payload.get('cases')
    horizon, threshold = payload.get('horizon'), payload.get('threshold')
    if not isinstance(cases, list) or not 1 <= len(cases) <= 12:
        raise StudyError('请输入 1 至 12 个案例')
    if type(horizon) is not int or horizon not in (5, 10, 20):
        raise StudyError('观察周期仅支持 5、10 或 20 个交易日')
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not 0 <= threshold <= 50:
        raise StudyError('收益阈值须为 0 至 50 的百分数')
    pairs = []
    for case in cases:
        if not isinstance(case, dict) or not isinstance(case.get('symbol'), str) or not re.fullmatch('[0-9]{6}', case['symbol']):
            raise StudyError('股票代码须为六位数字')
        day = case.get('date', '')
        if not valid_day(day) or day > last_day:
            raise StudyError('观察日须为已收盘日期，格式 YYYY-MM-DD')
        if date.fromisoformat(day).weekday() >= 5:
            raise StudyError(f'{day} 为周末，非交易日')
        pair = case['symbol'], day
        if pair in pairs:
            raise StudyError('同一股票的观察日不能重复')
        pairs.append(pair)
    return pairs, horizon, threshold


def checked_history(data, symbol, days, cutoff, horizon, last_day):
    if data['symbol'] != symbol or not all(isinstance(data[k], str) and data[k].strip() for k in ('name', 'source')):
        raise ValueError('行情标识不匹配')
    rows = []
    previous = ''
    for row in data['rows']:
        day = row['date']
        if not valid_day(day) or day <= previous or date.fromisoformat(day).weekday() >= 5:
            raise ValueError('日线日期无效、重复或无序')
        previous = day
        if day > last_day:
            break
        values = [row[k] for k in ('signalLow', 'signalClose', 'signalHigh', 'volume')]
        low, close, high, volume = values
        if not all(type(x) in (float, int) and math.isfinite(x) for x in values) or not 0 < low <= close <= high or volume < 0:
            raise ValueError('复权价或成交量无效')
        if volume:
            rows.append(row)
    index = {row['date']: i for i, row in enumerate(rows)}
    for day in days:
        if day not in index:
            raise ValueError(f'{day} 无有效日线（非交易日、停牌或缓存未覆盖）')
        if index[day] + horizon >= len(rows):
            raise ValueError(f'{day} 收盘后不足 {horizon} 根有效日线')
    limit = bisect_left(list(index), cutoff) - horizon
    if limit <= 19:
        raise ValueError('最早观察日前不足以预热20日均线并完成历史对照')
    return data, rows, index, limit


def history(symbol, days, cutoff, horizon, last_day):
    def check(data):
        return checked_history(data, symbol, days, cutoff, horizon, last_day)

    reason = None
    for path in sorted(CACHE.glob(f'{symbol}-*.json'), key=lambda p: p.stat().st_mtime_ns, reverse=True):
        try:
            return check(json.loads(path.read_text(encoding='utf-8')))
        except (KeyError, TypeError, ValueError, OSError, OverflowError) as exc:
            if reason is None:
                reason = str(exc) if type(exc) is ValueError else '缓存日线格式异常'
    if os.getenv('REVERSE_STUDY_OFFLINE') == '1':
        raise StudyError(f'{symbol}：{reason or "离线模式下没有可用的行情缓存"}')
    try:
        with redirect_stdout(sys.stderr):
            from research_worker import fetch_data
            data = fetch_data(symbol, last_day, cutoff)
    except Exception:
        raise StudyError(f'{symbol}：{reason or "没有可用缓存"}，在线获取真实日线失败，请检查行情源和依赖') from None
    try:
        return check(data)
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise StudyError(f'{symbol}：{exc if type(exc) is ValueError else "行情格式异常"}') from None


def features(rows, i):
    window = rows[i - 19:i + 1]
    closes = [row['signalClose'] for row in window]
    today = window[-1]
    ma20 = fmean(closes)
    values = [(closes[-1] / closes[-6] - 1) * 100, (closes[-1] / ma20 - 1) * 100,
              (today['signalHigh'] - today['signalLow']) / closes[-2] * 100,
              today['volume'] / fmean(row['volume'] for row in window[-6:-1]),
              (fmean(closes[-5:]) / ma20 - 1) * 100]
    return [round(x, 6) for x in values]


def neighbors(histories, cases, horizon):
    pools = {}
    rankings = []
    for symbol, day in cases:
        _, rows, index, limit = histories[symbol]
        if symbol not in pools:
            pools[symbol] = {i: features(rows, i) for i in range(19, limit)}
        target = features(rows, index[day])
        distances = [(sum(((a - b) / scale) ** 2 for a, b, (_, _, scale) in zip(vector, target, METRICS)), i)
                     for i, vector in pools[symbol].items()]
        rankings.append((symbol, iter(sorted(distances))))

    # Round-robin allocation, reserving closed calendar intervals across the entire batch.
    chosen = []
    intervals = []
    for turn in range(5):
        for symbol, ranking in rankings:
            rows = histories[symbol][1]
            for _, i in ranking:
                start, end = rows[i]['date'], rows[i + horizon]['date']
                if all(end < left or start > right for left, right in intervals):
                    intervals.append((start, end))
                    chosen.append((symbol, start))
                    break
            else:
                if not turn:
                    raise StudyError(f'{symbol}：无法为每例找到互不重叠的历史对照，请减少案例或缩短周期')
    return chosen


def study(payload):
    now = datetime.now(timezone(timedelta(hours=8)))
    last_day = str(now.date() - timedelta(days=int((now.hour, now.minute) < (15, 10))))
    cases, horizon, threshold = parse(payload, last_day)
    cutoff = min(day for _, day in cases)
    grouped = {}
    for symbol, day in cases:
        grouped.setdefault(symbol, []).append(day)
    histories = {s: history(s, days, cutoff, horizon, last_day) for s, days in grouped.items()}
    matches = neighbors(histories, cases, horizon)

    def label(symbol, day) -> dict:
        data, rows, index, _ = histories[symbol]
        i = index[day]
        end = rows[i + horizon]
        start_price = Decimal(str(rows[i]['signalClose']))
        gain = (Decimal(str(end['signalClose'])) - start_price) * 100 / start_price
        return dict(symbol=symbol, date=day, name=data['name'], source=data['source'], endDate=end['date'],
                    returnPct=round(float(gain), 6), hit=gain >= Decimal(str(threshold)), features=features(rows, i))

    samples = [label(*pair) for pair in cases]
    controls = [label(*pair) for pair in matches]
    summary = []
    for i, (name, unit, _) in enumerate(METRICS):
        values = [s['features'][i] for s in samples]
        hits = [c['features'][i] for c in controls if c['hit']]
        misses = [c['features'][i] for c in controls if not c['hit']]
        summary.append(dict(label=name, unit=unit, mean=fmean(values), min=min(values), max=max(values),
                            hitMean=fmean(hits) if hits else None, missMean=fmean(misses) if misses else None))
    return dict(samples=samples, controls=controls, features=summary, warnings=[
        f'观察日收盘至第{horizon}根有效日线收盘，按复权价计算，未计手续费和滑点；跳过零成交日，不补缺失日线，未独立核验交易日历。',
        '仅按当日及此前特征的固定尺度欧氏距离，每例轮流取最多5个同股近邻；对照区间互不重叠且结束于最早观察日前。',
        '近邻受缓存历史和案例顺序限制，不保证高度相似。存在选样、幸存者偏差和特征窗口重叠，分组均值不代表预测能力。'])


if __name__ == '__main__':
    try:
        output = json.dumps(study(json.load(sys.stdin)), allow_nan=False)
    except StudyError as error:
        output = json.dumps({'error': str(error)})
    except json.JSONDecodeError:
        output = json.dumps({'error': '请输入一份有效的 JSON'})
    except Exception:
        output = json.dumps({'error': '行情读取或量价计算失败，请核对输入和缓存'})
    print(output)
