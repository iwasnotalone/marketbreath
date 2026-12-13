"""Collect month breadth using AKShare only. Full universe must finish before publication."""
import argparse
import calendar
import csv
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
from backfill import DATA, ROOT, write_json


def build_month(payloads, start, end, snapshot=None, expected_dates=None, minimum_days=15):
    rows_by_date = {}
    sizes = set()
    for payload in payloads:
        meta = payload['metadata']
        if not meta.get('source','').startswith('AKShare / 新浪'):
            raise ValueError('只接受 AKShare 新浪实际采集数据')
        size = meta['universeSize']
        if meta['requestedStocks'] != size or meta['status'] != 'complete' or meta['failedStocks']:
            raise ValueError('全股票池尚未采集完成，拒绝发布小样本或失败任务')
        if meta['successfulStocks'] + len(meta['emptyStocks']) != size:
            raise ValueError('股票池采集数量不一致')
        sizes.add(size)
        for row in payload['records']:
            if not start <= row['date'] <= end:
                continue
            if row['date'] in rows_by_date:
                raise ValueError('重复日期')
            counts = [row['up'], row['down'], row['flat']]
            if any(isinstance(x,bool) or not isinstance(x,int) or x<0 for x in counts):
                raise ValueError('非法家数')
            covered = sum(counts)
            if row['total'] != covered or covered > size or covered < 1000:
                raise ValueError('无效的统计覆盖数量')
            rows_by_date[row['date']] = {**row, 'total':row['up']+row['down'],
                'covered':covered, 'excluded':size-covered}
    if len(sizes) != 1:
        raise ValueError('不同批次股票池大小不一致，不能自动拼接')
    records = [rows_by_date[key] for key in sorted(rows_by_date)]
    if len(records) < minimum_days:
        raise ValueError(f'数据不足 {minimum_days} 个交易日，拒绝空数据或区间截断结果')
    verification = {'calendarMatched':False,'snapshotCompared':False,'latestMatched':False}
    if expected_dates is not None:
        if set(rows_by_date) != set(expected_dates):
            raise ValueError('交易日期不完整')
        verification['calendarMatched'] = True
    if snapshot and snapshot['date'] in rows_by_date:
        row = rows_by_date[snapshot['date']]
        verification.update({'snapshotCompared':True,'date':snapshot['date'],
            'latestMatched':row['up']==snapshot['up'] and row['down']==snapshot['down'],
            'snapshotUp':snapshot['up'],'snapshotDown':snapshot['down'],
            'upDifference':row['up']-snapshot['up'],'downDifference':row['down']-snapshot['down']})
    return {'schemaVersion':4,'records':records,'metadata':{
        'provider':'akshare','start':start,'end':end,'source':'AKShare / 新浪日线 + 腾讯 CDR 补充',
        'sourceUrl':'https://akshare.akfamily.xyz/data/stock/stock.html','universeSize':sizes.pop(),
        'scope':'当前沪深 A 股股票池（含 ST，不含北交所、B 股及已退市股票）',
        'methodology':'通过 AKShare stock_info_a_code_name 获取股票池，stock_zh_a_daily 获取未复权日线和复权因子。CDR 由 AKShare stock_zh_a_hist_tx 补充，仅在本日与前一有效交易日的前复权/未复权收盘一致时统计。相对前一有效交易日收盘价判断涨跌；除权因子变化日、停牌/无成交、无参考价的新股首日及缺失记录剔除，数量逐日展示。',
        'historyNote':'这是当前股票池的历史回溯统计，不是交易所官方全市场涨跌家数；存在幸存者偏差与剔除项。涨跌合计=上涨+下跌；上涨占比=上涨/涨跌合计，不含平盘。未采集日期不补零，未使用其他数据服务替代。',
        'verification':verification,'collectedAt':datetime.now(timezone.utc).isoformat()}}


def main():
    now = datetime.now(timezone(timedelta(hours=8)))
    year,month=(now.year-1,12) if now.month==1 else (now.year,now.month-1)
    parser=argparse.ArgumentParser()
    parser.add_argument('--period',choices=['month','year'],default='month')
    parser.add_argument('--start',default='%04d-%02d-%02d'%(year,month,min(now.day,calendar.monthrange(year,month)[1])))
    parser.add_argument('--end',default=now.strftime('%Y-%m-%d'))
    parser.add_argument('--reuse',action='store_true',help='Only import completed AKShare history, without fetching')
    parser.add_argument('--workers',type=int,default=4)
    parser.add_argument('--refresh-cache',action='store_true')
    args=parser.parse_args()
    if args.period == 'year' and '--start' not in sys.argv:
        args.start=args.end[:4]+'-01-01'
    first=datetime.strptime(args.start,'%Y-%m-%d');last=datetime.strptime(args.end,'%Y-%m-%d')
    if args.period == 'month' and not 20 <= (last-first).days <= 40:
        parser.error('Date range must cover approximately one month (20–40 calendar days)')
    if args.period == 'year' and (first.year != last.year or first > last):
        parser.error('Year range must be ordered and within one calendar year')
    payloads=[]
    for year in range(first.year,last.year+1):
        end=min(args.end,'%s-12-31'%year)
        if not args.reuse:
            subprocess.run([sys.executable,str(ROOT/'scripts/backfill.py'),'--year',str(year),'--end',end,'--intervals','daily','--workers',str(args.workers)]+(['--refresh-cache'] if args.refresh_cache else []),check=True)
        payload=json.loads((DATA/('history-%s-daily.json'%year)).read_text(encoding='utf-8'))
        if payload['metadata']['requestedEnd'] != end:
            raise ValueError('已采集数据的截止日期与请求不一致')
        payloads.append(payload)
    snapshot_file=DATA/'breadth.json'
    snapshots=json.loads(snapshot_file.read_text(encoding='utf-8'))['records'] if snapshot_file.exists() else []
    snapshots=[row for row in snapshots if args.start<=row['date']<=args.end and row['sourceTime'][11:16]>='15:00']
    latest=max(snapshots,key=lambda row:row['date']) if snapshots else None
    import akshare as ak
    calendar_frame=ak.stock_zh_index_daily(symbol='sh000001')
    dates={str(date) for date in calendar_frame['date'] if args.start<=str(date)<=args.end}
    dates.update(row['date'] for row in snapshots)
    payload=build_month(payloads,args.start,args.end,latest,dates,minimum_days=1 if args.period=='year' else 15)
    write_json(DATA/('breadth-'+args.period+'.json'),payload)
    if args.period == 'year':
        export=DATA/('breadth-'+str(first.year)+'-daily.csv')
        with export.open('w',encoding='utf-8-sig',newline='') as stream:
            writer=csv.writer(stream)
            writer.writerow(['日期','上涨家数','下跌家数','平盘家数','涨跌合计','有效覆盖','剔除数量','股票池数量'])
            for row in payload['records']:
                writer.writerow([row['date'],row['up'],row['down'],row['flat'],row['total'],row['covered'],row['excluded'],payload['metadata']['universeSize']])
    print(json.dumps({'provider':'akshare','records':len(payload['records']),
        'latest':payload['records'][-1],'verification':payload['metadata']['verification']},ensure_ascii=True))


if __name__=='__main__':main()
