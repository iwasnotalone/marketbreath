"""Fetch confirmed daily bars into a private snapshot before script generation."""
import json
import math
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

INDEX = {'000300.CSI': ('沪深300', 'csi-300.json'), '000985.CSI': ('中证全指', 'csi-all-share.json')}


def turnover_leaders(count):
    import requests
    url = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData'
    leaders = {}
    for page in range(1, 9):
        reply = requests.get(url, params=dict(page=page, num=100, sort='amount', asc=0, node='hs_a'), timeout=12)
        reply.raise_for_status()
        for item in reply.json():
            code = item['code']
            if re.fullmatch(r'(00|30|60|68)[0-9]{4}', code) and float(item['amount']) > 0:
                leaders[code] = dict(symbol=code, name=item['name'], amount=float(item['amount']))
        if len(leaders) >= count:
            break
    if len(leaders) < count:
        raise ValueError('新浪沪深成交额榜样本不足')
    ranked = sorted(leaders.values(), key=lambda x: -x['amount'])[:count]
    return [dict(item, rank=i) for i, item in enumerate(ranked, 1)]


def ranked_history(item, start, end, cache):
    import requests
    code = item['symbol']
    ticker = ('sh' if code.startswith('6') else 'sz') + code
    url = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get'
    for _ in range(2):
        try:
            reply = requests.get(url, params={'param': f'{ticker},day,{start},{end},640,qfq'}, timeout=12)
            reply.raise_for_status()
            data = reply.json()['data'][ticker]
            bars = data.get('qfqday') or data['day']
            items = [dict(date=b[0], open=b[1], close=b[2], high=b[3], low=b[4], volume=float(b[5])*100)
                     for b in bars if start <= b[0] <= end]
            rows = candles(items, start, end, True)
            payload = dict(item, rows=rows, source='腾讯前复权日线 / 新浪最新成交额', adjustment='qfq')
            (cache / f'{code}-{start}-{end}.json').write_text(json.dumps(payload, allow_nan=False), encoding='utf8')
            return True
        except (requests.RequestException, ValueError, KeyError, TypeError, IndexError):
            continue
    return False


def candles(frame, start, end, stock):
    rows = []
    for item in (frame if isinstance(frame, list) else frame.to_dict('records')):
        day = str(item['date'])[:10]
        if not start <= day <= end:
            continue
        date.fromisoformat(day)
        row = {k: float(item[k]) for k in ('open', 'close', 'high', 'low')}
        if not all(math.isfinite(x) and x > 0 for x in row.values()) or not (
            row['low'] <= min(row['open'], row['close']) <= max(row['open'], row['close']) <= row['high']
        ):
            raise ValueError(f'{day} 日线价格异常')
        if stock:
            volume = float(item['volume'])
            if not math.isfinite(volume) or volume < 0:
                raise ValueError(f'{day} 成交量异常')
            # Tencent already returns forward-adjusted bars. Do not adjust twice.
            row.update(volume=volume, factor=1, signalClose=row['close'],
                       signalHigh=row['high'], signalLow=row['low'])
        rows.append(dict(row, date=day))
    rows.sort(key=lambda r: r['date'])
    if not rows or len({r['date'] for r in rows}) != len(rows):
        raise ValueError('没有有效日线或交易日期重复')
    return rows


def prepare(request, folder, api):
    start, end = request['start'], request['end']
    now = datetime.now(timezone(timedelta(hours=8)))
    cutoff = now.date() - timedelta(days=int((now.hour, now.minute) < (15, 10)))
    if date.fromisoformat(start) > date.fromisoformat(end) or end > now.date().isoformat():
        raise ValueError('请检查日期范围，不支持未来行情')
    end = min(end, cutoff.isoformat())
    args = dict(start_date=start.replace('-', ''), end_date=end.replace('-', ''))
    cache = folder / 'research-cache'
    cache.mkdir(parents=True, exist_ok=True)
    count = request.get('turnoverTop')
    if count:
        leaders = turnover_leaders(count)
        with ThreadPoolExecutor(max_workers=6) as pool:
            ok = list(pool.map(lambda item: ranked_history(item, start, end, cache), leaders))
        missing = [item['symbol'] for item, loaded in zip(leaders, ok) if not loaded]
        if missing:
            raise ValueError(f'成交额前{count}中有{len(missing)}只缺日线，包括 {missing[:5]}，请重试')
    for symbol in request['symbols']:
        try:
            meta = dict(code=symbol[:6], collectedAt=now.isoformat(), source='AKShare / 腾讯日线')
            if symbol in INDEX:
                meta['name'], filename = INDEX[symbol]
                frame = api.stock_zh_index_daily_tx(symbol='sh'+symbol[:6], **args)
                payload = dict(metadata=meta, records=candles(frame, start, end, False))
                target = folder / filename
            elif re.fullmatch(r'(?:00|30|60|68)[0-9]{4}', symbol) and symbol != '000300':
                ticker = ('sh' if symbol.startswith('6') else 'sz') + symbol
                frame = api.stock_zh_a_hist_tx(symbol=ticker, adjust='qfq', timeout=20, **args)
                rows = candles(frame, start, end, True)
                payload = dict(meta, symbol=symbol, rows=rows, asOf=rows[-1]['date'], adjustment='qfq')
                target = cache / f'{symbol}-{start}-{end}.json'
            else:
                raise ValueError('暂不支持该证券代码')
            target.write_text(json.dumps(payload, allow_nan=False), encoding='utf8')
        except ValueError as exc:
            raise ValueError(f'{symbol} 联网取数失败：{str(exc)[:100]}') from None
        except Exception:
            raise ValueError(f'{symbol} 行情源请求失败，请稍后重试') from None


if __name__ == '__main__':
    import akshare
    try:
        prepare(json.load(sys.stdin), Path(sys.argv[1]), akshare)
    except ValueError as error:
        print(json.dumps({'error': str(error)}))
        sys.exit(1)
