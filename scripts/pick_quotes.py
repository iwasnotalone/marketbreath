"""AKShare market universe and Tencent timestamped quotes / adjusted candles."""
import math
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone

import requests

TZ = timezone(timedelta(hours=8))
INDEX = 'sh000001'


def eligible(symbol, name):
    normalized = ''.join(unicodedata.normalize('NFKC', name).upper().split())
    return bool(re.fullmatch(r'(sh60|sz00|sz30)[0-9]{4}', symbol)
                and normalized and 'ST' not in normalized and '退' not in normalized)


def positive(value):
    n = float(value)
    if not math.isfinite(n) or n <= 0:
        raise ValueError('价格、成交或市值缺失')
    return n


def candle(day, opening, last, high, low, lots, yuan):
    date.fromisoformat(day)
    o, c, h, l = map(positive, (opening, last, high, low))
    if not l <= min(o, c) <= max(o, c) <= h:
        raise ValueError('高低价异常')
    return dict(date=day, open=o, close=c, high=h, low=l,
                volume=positive(float(lots) * 100), amount=positive(yuan))


def parse(symbol, fields):
    if fields[2] != symbol[2:] or not fields[1].strip():
        raise ValueError('行情标识错误')
    stamp = datetime.strptime(fields[30], '%Y%m%d%H%M%S').replace(tzinfo=TZ)
    # Field 37 is rounded to 万元. Field 35 carries the amount in yuan.
    bar = candle(stamp.date().isoformat(), fields[5], fields[3], fields[33],
                 fields[34], fields[6], fields[35].split('/')[2])
    return dict(name=fields[1], at=stamp, prev=positive(fields[4]), bar=bar,
                cap=positive(fields[45]) if symbol != INDEX else None)

def decode_history(symbol, data):
    # Tencent's qfq endpoint returns `qfqday` only when the symbol had a
    # corporate action (分红/拆合) inside the requested range; otherwise it
    # returns the unadjusted `day` list, which already equals the adjusted
    # series because no adjustment occurred. Indexes are never adjusted.
    raw = data.get('qfqday') if symbol != INDEX else data.get('day')
    if not raw and symbol != INDEX:
        raw = data.get('day')
    if not raw:
        raise ValueError('指数日线或个股前复权日线缺失')
    bars = [candle(*r[:6], float(r[8]) * 10000) for r in raw]
    if any(a['date'] >= b['date'] for a, b in zip(bars, bars[1:])):
        raise ValueError('日线重复或乱序')
    return bars

def get(session, url):
    response = session.get(url, timeout=(3, 8))
    response.raise_for_status()
    return response


def universe(session):
    import akshare as ak
    records = ak.stock_zh_a_spot_tx().to_dict('records')
    stocks = [r['code'] for r in records if eligible(r['code'], r['name'])]
    if not stocks or len(set(stocks)) != len(stocks):
        raise ValueError('腾讯股票池缺失或重复')
    return stocks, records


def batch(session, symbols, warnings):
    url = 'https://qt.gtimg.cn/q=' + ','.join(symbols)
    try:
        text = get(session, url).content.decode('gb18030')
    except (requests.RequestException, UnicodeError):
        warnings.append('批量行情获取失败：' + ','.join(symbols))
        return {}
    raw = dict(re.findall(r'v_([a-z]{2}[0-9]{6})="([^"]*)"', text))
    result = {}
    for symbol in symbols:
        try:
            result[symbol] = parse(symbol, raw[symbol].split('~'))
        except (KeyError, IndexError, ValueError):
            warnings.append(f'{symbol} 行情缺失、无成交或字段异常')
    return result


def history(session, symbol):
    url = 'https://web.ifzq.gtimg.cn/appstock/app/newfqkline/get?param='
    data = get(session, url + symbol + ',day,,,155,qfq').json()['data'][symbol]
    return decode_history(symbol, data)
