"""Collect the real latest AKShare snapshot; dates always come from the source."""
import json
import math
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get('DATA_DIR', str(ROOT / 'data')))


def normalize(rows):
    values = {str(row['item']).strip(): row['value'] for row in rows}
    match = re.search(r'\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}', str(values.get('统计日期', '')))
    if not match:
        raise ValueError('数据源没有可识别的统计时间，拒绝使用本机日期替代')
    stamp = datetime.strptime(match.group(), '%Y-%m-%d %H:%M:%S')
    result = {'date': stamp.strftime('%Y-%m-%d'), 'sourceTime': stamp.strftime('%Y-%m-%dT%H:%M:%S+08:00')}
    for key, label in [('up', '上涨'), ('down', '下跌'), ('flat', '平盘'), ('suspended', '停牌')]:
        number = float(str(values[label]).replace(',', ''))
        if not math.isfinite(number) or number < 0 or not number.is_integer():
            raise ValueError('无效家数: ' + label)
        result[key] = int(number)
    result['total'] = result['up'] + result['down'] + result['flat']
    if result['total'] == 0:
        raise ValueError('有效交易股票数为零')
    result['collectedAt'] = datetime.now(timezone.utc).isoformat()
    result['source'] = 'AKShare / 乐咕乐股'
    return result


def persist(snapshot):
    DATA.mkdir(parents=True, exist_ok=True)
    target = DATA / 'breadth.json'
    payload = json.loads(target.read_text(encoding='utf-8')) if target.exists() else {'records': []}
    records = {row['date']: row for row in payload['records']}
    previous = records.get(snapshot['date'])
    if previous and previous['sourceTime'] > snapshot['sourceTime']:
        raise ValueError('数据源返回了更早的快照，保留已有数据')
    records[snapshot['date']] = snapshot
    payload = {'schemaVersion': 1, 'records': sorted(records.values(), key=lambda row: row['date'])}
    temporary = DATA / ('breadth.%s.tmp' % os.getpid())
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
    os.replace(temporary, target)


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    lock = DATA / 'collect.lock'
    try:
        fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise RuntimeError('已有采集进程在运行；若上次异常中断，请确认无采集进程后移除 data/collect.lock')
    try:
        os.close(fd)
        import akshare as ak
        import requests
        # AKShare's upstream function has no timeout parameter.
        original = requests.sessions.Session.request
        def timed_request(self, method, url, **kwargs):
            kwargs.setdefault('timeout', 25)
            return original(self, method, url, **kwargs)
        requests.sessions.Session.request = timed_request
        for attempt in range(3):
            try:
                frame = ak.stock_market_activity_legu()
                snapshot = normalize(frame.to_dict(orient='records'))
                persist(snapshot)
                print(json.dumps(snapshot, ensure_ascii=True))
                return
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(2 * (attempt + 1))
    finally:
        lock.unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(json.dumps({'error': str(exc)}, ensure_ascii=True), file=sys.stderr)
        sys.exit(1)
