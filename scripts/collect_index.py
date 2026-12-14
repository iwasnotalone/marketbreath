"""Collect CSI benchmark candles for the saved breadth date range."""
import json
import math
from datetime import datetime, timezone
import akshare as ak
from backfill import DATA, write_json


def main():
    breadth = json.loads((DATA / 'breadth-year.json').read_text(encoding='utf-8'))
    dates = [row['date'] for row in breadth['records']]
    collect(dates, '000985', '中证全指', 'csi-all-share.json')
    collect(dates, '000300', '沪深300', 'csi-300.json')


def collect(dates, code, name, filename):
    frame = ak.stock_zh_index_daily_tx(symbol='sh'+code, start_date=dates[0].replace('-', ''), end_date=dates[-1].replace('-', ''))
    records = []
    for row in frame.to_dict('records'):
        date = str(row['date'])[:10]
        if not dates[0] <= date <= dates[-1]:
            continue
        values = {key: float(row[key]) for key in ['open', 'close', 'low', 'high']}
        if not all(math.isfinite(v) and v > 0 for v in values.values()):
            raise ValueError('Invalid OHLC on ' + date)
        if not values['low'] <= min(values['open'], values['close']) <= max(values['open'], values['close']) <= values['high']:
            raise ValueError('Invalid candle bounds on ' + date)
        records.append({'date': date, **values})
    records.sort(key=lambda row: row['date'])
    if len({row['date'] for row in records}) != len(records):
        raise ValueError('Duplicate index dates')
    missing = sorted(set(dates) - {row['date'] for row in records})
    if missing:
        raise ValueError('Index dates missing: ' + ', '.join(missing))
    payload = {'records': records, 'metadata': {'name': name, 'code': code, 'provider': 'akshare',
        'source': 'AKShare / 腾讯 stock_zh_index_daily_tx', 'start': records[0]['date'], 'end': records[-1]['date'],
        'calendarMatched': True, 'collectedAt': datetime.now(timezone.utc).isoformat()}}
    write_json(DATA / filename, payload)
    print(json.dumps({'records': len(records), **payload['metadata']}, ensure_ascii=True))


if __name__ == '__main__':
    main()
