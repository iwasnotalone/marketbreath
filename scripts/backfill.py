"""AKShare historical breadth reconstruction, with explicit universe/coverage metadata."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone, timedelta
from decimal import Decimal
import json
import math
import os
from pathlib import Path
import time
import threading
from bisect import bisect_right

import akshare as ak
import requests

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get('DATA_DIR', str(ROOT / 'data')))
TZ = timezone(timedelta(hours=8))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    os.replace(temporary, path)


def daily_rows(frame):
    rows = []
    for row in frame.to_dict(orient='records'):
        close, change, volume = row['收盘'], row['涨跌额'], row['成交量']
        if not all(math.isfinite(float(x)) for x in [close, change, volume]):
            continue
        reference = Decimal(str(close)) - Decimal(str(change))
        if reference <= 0 or close <= 0 or volume <= 0:
            continue
        rows.append({'date': str(row['日期']), 'close': float(close), 'reference': str(reference),
                     'direction': 1 if change > 0 else -1 if change < 0 else 0})
    return rows


def minute_rows(frame, references):
    rows = []
    for row in frame.to_dict(orient='records'):
        stamp = str(row['时间'])
        reference = references.get(stamp[:10])
        # The provider's interval change is NOT the day's return.
        if reference is None or not math.isfinite(float(row['收盘'])) or float(row['收盘']) <= 0:
            continue
        delta = Decimal(str(row['收盘'])) - Decimal(reference)
        rows.append({'time': stamp, 'direction': 1 if delta > 0 else -1 if delta < 0 else 0})
    return rows


def sina_daily_rows(frame, factors, start, end):
    """Do not guess ex-right reference prices: omit factor-change sessions."""
    changes = sorted((str(row['date'])[:10], str(row['qfq_factor'])) for row in factors.to_dict(orient='records'))
    dates = [entry[0] for entry in changes]
    result = []
    previous = None
    for row in sorted(frame.to_dict(orient='records'), key=lambda r: str(r['date'])):
        date = str(row['date'])[:10]
        pos = bisect_right(dates, date) - 1
        factor = changes[pos][1] if pos >= 0 else None
        close = Decimal(str(row['close']))
        if previous and start <= date <= end and factor is not None and factor == previous['factor'] and float(row['volume']) > 0 and close > 0:
            delta = close - previous['close']
            result.append({'date': date, 'close': float(close), 'reference': str(previous['close']),
                           'direction': 1 if delta > 0 else -1 if delta < 0 else 0})
        if close > 0 and float(row['volume']) > 0:
            previous = {'close': close, 'factor': factor}
    return result


def sina_minutes(frame, references, start, end):
    renamed = frame.rename(columns={'day': '时间', 'close': '收盘'})
    rows = minute_rows(renamed, references)
    return [row for row in rows if start <= row['time'][:10] <= end]


def tx_cdr_rows(raw, adjusted, start, end):
    """Only use consecutive prices when adjusted and unadjusted closes agree exactly."""
    adjusted_closes = {str(r['date'])[:10]: Decimal(str(r['close'])) for r in adjusted.to_dict(orient='records')}
    previous = None
    result = []
    for row in sorted(raw.to_dict(orient='records'),key=lambda r:str(r['date'])):
        date = str(row['date'])[:10]
        close = Decimal(str(row['close']))
        confirmed = close == adjusted_closes.get(date)
        if previous and confirmed and previous['confirmed'] and start <= date <= end and float(row['volume']) > 0:
            delta = close - previous['close']
            result.append({'date':date,'close':float(close),'reference':str(previous['close']),
                'direction':1 if delta>0 else -1 if delta<0 else 0,'source':'AKShare.stock_zh_a_hist_tx'})
        if close>0 and float(row['volume'])>0:
            previous={'close':close,'confirmed':confirmed}
    return result


def aggregate(stock_rows, interval):
    buckets = {}
    for rows in stock_rows:
        add_records(buckets, rows, interval)
    return [buckets[key] for key in sorted(buckets)]


def add_records(buckets, rows, interval):
    seen = set()
    for row in rows:
        stamp = row['date'] + ' 15:00:00' if interval == 'daily' else row['time']
        if stamp in seen:
            raise ValueError('Duplicate timestamp for a stock: ' + stamp)
        seen.add(stamp)
        item = buckets.setdefault(stamp, {'date': stamp[:10], 'sourceTime': stamp.replace(' ', 'T') + '+08:00',
            'up': 0, 'down': 0, 'flat': 0, 'suspended': None, 'total': 0})
        item[{1: 'up', -1: 'down', 0: 'flat'}[row['direction']]] += 1
        item['total'] += 1


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--year', type=int, default=datetime.now(TZ).year)
    parser.add_argument('--end', default=datetime.now(TZ).strftime('%Y-%m-%d'))
    parser.add_argument('--intervals', nargs='+', choices=['daily', '30', '60'], default=['daily', '30', '60'])
    parser.add_argument('--workers', type=int, default=4)
    parser.add_argument('--limit', type=int, default=0, help='Diagnostic only; limited runs are explicitly marked partial')
    parser.add_argument('--refresh-cache', action='store_true', help='Refresh same-day cache when upstream history was not ready on the previous attempt')
    args = parser.parse_args()
    if args.workers < 1 or args.workers > 8:
        parser.error('workers must be between 1 and 8')
    start = '%s-01-01' % args.year
    if not start <= args.end <= '%s-12-31' % args.year:
        parser.error('end must be within requested year')
    cache = DATA / 'cache' / ('sina_%s_%s' % (args.year, args.end))
    cache.mkdir(parents=True, exist_ok=True)
    original = requests.sessions.Session.request
    local = threading.local()
    def timed_request(self, method, url, **kwargs):
        if kwargs.get('timeout') is None:
            kwargs['timeout'] = 20
        if not hasattr(local, 'session'):
            local.session = requests.Session()
        return original(local.session, method, url, **kwargs)
    requests.sessions.Session.request = timed_request
    universe_file = cache / 'universe.json'
    if universe_file.exists():
        universe = json.loads(universe_file.read_text(encoding='utf-8'))
    else:
        universe = ak.stock_info_a_code_name().to_dict(orient='records')
        write_json(universe_file, universe)
    # Sina's A-share history does not reliably cover Beijing listings.
    codes = sorted(set(str(row['code']).zfill(6) for row in universe if str(row['code']).startswith(('00','30','60','68'))))
    universe_size = len(codes)
    if args.limit:
        codes = codes[:args.limit]
    report = {'year': args.year, 'requestedStart': start, 'requestedEnd': args.end,
              'universeSize': universe_size, 'requestedStocks': len(codes), 'intervals': {}}
    status_file = DATA / 'backfill-status.json'

    def fetch(code, interval):
        target = cache / interval / (code + '.json')
        if target.exists() and not args.refresh_cache:
            return json.loads(target.read_text(encoding='utf-8'))
        if interval == 'daily':
            symbol = ('sh' if code.startswith('6') else 'sz') + code
            if code.startswith('689'):
                raw = ak.stock_zh_a_hist_tx(symbol=symbol,start_date='%s1201'%(args.year-1),end_date=args.end.replace('-',''),adjust='',timeout=15)
                adjusted = ak.stock_zh_a_hist_tx(symbol=symbol,start_date='%s1201'%(args.year-1),end_date=args.end.replace('-',''),adjust='qfq',timeout=15)
                rows = tx_cdr_rows(raw,adjusted,start,args.end)
            else:
                frame = ak.stock_zh_a_daily(symbol=symbol, start_date='%s1201' % (args.year-1),
                                          end_date=args.end.replace('-', ''), adjust='')
                factors = ak.stock_zh_a_daily(symbol=symbol, adjust='qfq-factor')
                rows = sina_daily_rows(frame, factors, start, args.end) if not frame.empty else []
        elif interval == '60':
            source = cache / '30' / (code + '.json')
            if not source.exists():
                raise ValueError('30-minute data unavailable')
            rows = [row for row in json.loads(source.read_text(encoding='utf-8')) if row['time'][11:16] in ['10:30','11:30','14:00','15:00']]
        else:
            daily_file = cache / 'daily' / (code + '.json')
            if not daily_file.exists():
                raise ValueError('Daily reference data unavailable')
            daily = json.loads(daily_file.read_text(encoding='utf-8'))
            references = {row['date']: row['reference'] for row in daily}
            symbol = ('sh' if code.startswith('6') else 'sz') + code
            frame = ak.stock_zh_a_minute(symbol=symbol, period='30', adjust='')
            rows = sina_minutes(frame, references, start, args.end) if not frame.empty else []
        write_json(target, rows)
        time.sleep(0.12)
        return rows

    for interval in args.intervals:
        successes, failures, empty, buckets = 0, [], [], {}
        progress = {'status': 'running', 'completed': 0, 'total': len(codes), 'failed': 0}
        report['intervals'][interval] = progress
        write_json(status_file, report)
        started = time.monotonic()
        with ThreadPoolExecutor(max_workers=args.workers) as executor:
            jobs = {executor.submit(fetch, code, interval): code for code in codes}
            for future in as_completed(jobs):
                code = jobs.pop(future)
                try:
                    rows = future.result()
                    if rows:
                        add_records(buckets, rows, interval)
                        successes += 1
                    else:
                        empty.append(code)
                except Exception as exc:
                    failures.append({'code': code, 'error': str(exc)[:250]})
                    time.sleep(0.2)
                    if len(failures) <= 2:
                        print(json.dumps(failures[-1]), flush=True)
                progress['completed'] += 1
                progress['failed'] = len(failures)
                if progress['completed'] >= 20 and not successes and len(failures) == progress['completed']:
                    for job in jobs:
                        job.cancel()
                    progress['status'] = 'failed'
                    progress['error'] = 'All initial requests failed; stopped to avoid repeatedly hitting an unavailable upstream.'
                    write_json(status_file, report)
                    raise RuntimeError(progress['error'])
                if progress['completed'] % 100 == 0 or progress['completed'] == len(codes):
                    progress['elapsedSeconds'] = round(time.monotonic() - started)
                    write_json(status_file, report)
                    print(json.dumps({'interval': interval, **progress}), flush=True)
        records = [buckets[key] for key in sorted(buckets)]
        now = datetime.now(timezone.utc).isoformat()
        for record in records:
            record['collectedAt'] = now
        metadata = {
            'interval': interval, 'year': args.year, 'requestedStart': start, 'requestedEnd': args.end,
            'universeSize': universe_size, 'requestedStocks': len(codes), 'successfulStocks': successes,
            'failedStocks': failures, 'emptyStocks': empty,
            'firstTime': records[0]['sourceTime'] if records else None,
            'lastTime': records[-1]['sourceTime'] if records else None,
            'collectedAt': now, 'status': 'partial' if failures or args.limit else 'complete',
            'source': 'AKShare / 新浪日线（CDR 使用腾讯日线补充）',
            'sourceUrl': 'https://akshare.akfamily.xyz/data/stock/stock.html',
            'methodology': '当前沪深 A 股列表回溯汇总，含 ST，不含北交所及已退市股票，存在幸存者偏差；不是历史全市场官方统计。用未复权价格相对前一有效交易日收盘价判定，剔除复权因子发生变化的日期和无参考价的首日，以免误判除权、新股涨跌。盘中使用当日参考昨收，不使用分钟环比。',
            'historyNote': '各时点交易家数仅指有效覆盖股票数，缺失、停牌、除权日剔除项不会补为平盘。30 分钟取实际 K 线端点；1 小时取 10:30、11:30、14:00、15:00（按交易时段对齐），不插值。新浪接口最多返回最近 1970 根，历史窗口随时间滚动，年初覆盖以实际结果为准。停牌数量未知。'
        }
        filename = 'history-%s-%s.json' % (args.year, interval)
        destination = DATA / 'research' / 'diagnostic' / filename if args.limit or failures else DATA / filename
        write_json(destination, {'schemaVersion': 2, 'metadata': metadata, 'records': records})
        progress.update({'status': metadata['status'], 'records': len(records), 'firstTime': metadata['firstTime'], 'lastTime': metadata['lastTime']})
        write_json(status_file, report)
        print(json.dumps({'saved': filename, 'records': len(records), 'successfulStocks': successes, 'failed':len(failures), 'empty':len(empty)}), flush=True)
        if failures:
            raise RuntimeError('Incomplete collection saved to diagnostics; published history was preserved. Retry to resume failed stocks.')


if __name__ == '__main__':
    main()
