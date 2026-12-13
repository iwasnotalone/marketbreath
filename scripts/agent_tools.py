"""Explicit read-only research tools. No generated code or shell commands."""
import json
import math
from datetime import datetime
import pandas as pd
from research_worker import DATA, TZ, fetch_data


def daily_data(args):
    data=fetch_data(args['symbol'],args['end'],args['start'])
    frame=pd.DataFrame(data['rows'])
    scale=frame.factor.iloc[-1]/frame.factor
    for column in ['open','high','low','close']:
        frame[column]=frame[column]*scale
    frame=frame.sort_values('date').reset_index(drop=True)
    return data,frame


def market(args):
    start,end=args['start'],args['end']
    maps={};metadata={}
    for key,file in [('index','csi-all-share.json'),('breadth','breadth-year.json')]:
        path=DATA/file
        if not path.exists():
            maps[key]={};metadata[key]={'available':False};continue
        payload=json.loads(path.read_text(encoding='utf-8'))
        selected=[r for r in payload['records'] if start<=r['date']<=end]
        maps[key]={r['date']:r for r in selected}
        metadata[key]={'available':bool(selected),'first':selected[0]['date'] if selected else None,'last':selected[-1]['date'] if selected else None,'source':payload['metadata']['source']}
    rows=[]
    for date in sorted(set(maps['index'])|set(maps['breadth'])):
        i=maps['index'].get(date);b=maps['breadth'].get(date)
        rows.append({'date':date,'index':{k:i[k] for k in ['open','high','low','close']} if i else None,
                     'up':b['up'] if b else None,'down':b['down'] if b else None,
                     'upRatio':b['up']/(b['up']+b['down']) if b and b['up']+b['down'] else None})
    return {'requested':{'start':start,'end':end},'coverage':metadata,'records':rows,
            'limitations':['仅已采集历史，不代表实时行情。','涨跌家数基于当前沪深股票池回溯，剔除除权、无成交等记录，存在幸存者偏差。']}


def statistics(values):
    values=pd.Series(values,dtype=float).dropna();n=len(values)
    if not n:return {'n':0,'wins':0,'winPct':None,'meanPct':None,'medianPct':None,'wilson95Pct':None}
    wins=int((values>0).sum());p=wins/n;z=1.96;den=1+z*z/n
    middle=(p+z*z/(2*n))/den;half=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/den
    return {'n':n,'wins':wins,'winPct':p*100,'meanPct':float(values.mean()),'medianPct':float(values.median()),
            'minPct':float(values.min()),'maxPct':float(values.max()),'wilson95Pct':[(middle-half)*100,(middle+half)*100]}


def reversal(frame,args,market_rows):
    f=frame.copy();f['returnPct']=f.close.pct_change(fill_method=None)*100
    f['signal']=f.close<f.open if args['condition']=='bearish_candle' else f.returnPct<0
    # Require the immediately following provider sessions to trade; never jump a suspension.
    valid=(f.volume>0)&(f.volume.shift(-1)>0)
    f['nextReturnPct']=f.returnPct.shift(-1).where(valid)
    f['nextIntradayPct']=((f.close.shift(-1)/f.open.shift(-1)-1)*100).where(valid)
    f['nextOpenDay2ClosePct']=((f.close.shift(-2)/f.open.shift(-1)-1)*100).where(valid&(f.volume.shift(-2)>0))
    f['nextDate']=f.date.shift(-1)
    ratios={row['date']:row['upRatio'] for row in market_rows}
    f['upRatio']=f.date.map(ratios)
    f=f[f.date.between(args['start'],args['end'])].copy()
    events=f[f.signal]
    groups={'all':statistics(f.nextReturnPct),'signal':statistics(events.nextReturnPct),
            'other':statistics(f.loc[~f.signal,'nextReturnPct'])}
    for label,mask in [('breadthBelow30',events.upRatio<.3),('breadth30to50',(events.upRatio>=.3)&(events.upRatio<.5)),('breadthAtLeast50',events.upRatio>=.5)]:
        groups[label]=statistics(events.loc[mask,'nextReturnPct'])
    return {'condition':args['condition'],'sessions':len(f),'groups':groups,'nextIntraday':statistics(events.nextIntradayPct),
            'nextOpenDay2Close':statistics(events.nextOpenDay2ClosePct),'breadthMissingSignals':int(events.upRatio.isna().sum()),
            'events':events[['date','open','close','nextDate','nextReturnPct','nextIntradayPct','nextOpenDay2ClosePct','upRatio']].to_dict('records'),
            'limitations':['阴线=收盘低于开盘；下跌日=收盘低于昨收，次日上涨=次日收盘高于信号日收盘。',
              '末尾无后续行情不计入样本；不跨无成交日推算次日表现。',
              '次日开盘到当日收盘仅为价格观察，A股T+1不能当天卖出新买股票。',
              '次日开盘至再下一交易日收盘未模拟涨跌停成交、费用与滑点，不是可执行收益。',
              '置信区间为二项近似，不保证序列独立；分组为探索性检验，短期小样本不能证明稳定优势。']}


def run_tool(args):
    name=args['tool']
    if name=='find_stock':
        files=sorted((DATA/'research-cache').glob('universe-*.json'))
        if files:universe=json.loads(files[-1].read_text(encoding='utf-8'))
        else:
            import akshare as ak
            universe=ak.stock_info_a_code_name().to_dict('records')
        q=args['query'].replace(' ','').lower()
        matches=[r for r in universe if q in r['code'].lower() or q in r['name'].replace(' ','').lower()]
        return {'matches':matches[:20],'matchCount':len(matches),'source':'AKShare 股票名录','snapshot':files[-1].stem if files else datetime.now(TZ).date().isoformat()}
    if args['end']>datetime.now(TZ).date().isoformat():raise ValueError('结束日期不能在未来')
    if name=='get_market_context':return market(args)
    if name not in ['get_stock_daily','study_reversal']:raise ValueError('未开放的研究工具')
    data,frame=daily_data(args)
    selected=frame[frame.date.between(args['start'],args['end'])]
    if selected.empty:raise ValueError('请求区间没有有效行情')
    meta={'symbol':data['symbol'],'name':data['name'],'source':data['source'],'dataVersion':data['dataVersion'],
          'requested':{'start':args['start'],'end':args['end']},'actualStart':selected.date.iloc[0],'actualEnd':selected.date.iloc[-1],
          'adjustment':'OHLC 按区间末尾复权因子统一调整，成交量为原始量'}
    if name=='get_stock_daily':return {**meta,'records':selected[['date','open','high','low','close','volume']].to_dict('records')}
    context=market(args)
    return {**meta,**reversal(frame,args,context['records']),'marketCoverage':context['coverage']}


def clean(value):
    if isinstance(value,dict):return {k:clean(v) for k,v in value.items()}
    if isinstance(value,list):return [clean(v) for v in value]
    if isinstance(value,float) and not math.isfinite(value):return None
    return value
