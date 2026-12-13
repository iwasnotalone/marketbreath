# -*- coding: utf-8 -*-
"""Deterministic end-of-day research and a deliberately bounded daily backtest."""
import hashlib
import json
import math
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from bisect import bisect_right
import sys

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get('DATA_DIR', str(ROOT/'data')))
TZ = timezone(timedelta(hours=8))
ENGINE_VERSION = 'daily-ma-1.0.0'


def emit(event, **values):
    print(json.dumps({'event':event,**values},ensure_ascii=True,allow_nan=False),flush=True)


def fetch_data(symbol, end, start=None):
    import akshare as ak
    import requests
    original = requests.sessions.Session.request
    session = requests.Session()
    def timed(self, method, url, **kwargs):
        if kwargs.get('timeout') is None:kwargs['timeout']=20
        return original(session,method,url,**kwargs)
    requests.sessions.Session.request=timed
    now=datetime.now(TZ)
    requested=datetime.strptime(end,'%Y-%m-%d').date()
    if requested>now.date():raise ValueError('不能使用未来日期')
    effective=requested
    if requested==now.date() and now.hour*60+now.minute<15*60+10:
        effective-=timedelta(days=1)
    begin=(datetime.strptime(start or end,'%Y-%m-%d')-timedelta(days=420)).strftime('%Y%m%d')
    cache=DATA/'research-cache'/('%s-%s-%s-%s.json'%(symbol,begin,effective,now.date()))
    if cache.exists():
        payload=json.loads(cache.read_text(encoding='utf-8'))
        emit('progress',message='已读取当天缓存的 AKShare 日线')
        return payload
    emit('progress',message='正在核对股票代码与股票类别')
    universe_path=DATA/'research-cache'/('universe-%s.json'%now.date())
    if universe_path.exists():universe=json.loads(universe_path.read_text(encoding='utf-8'))
    else:
        universe=ak.stock_info_a_code_name().to_dict(orient='records')
        universe_path.parent.mkdir(parents=True,exist_ok=True)
        universe_path.write_text(json.dumps(universe,ensure_ascii=False),encoding='utf-8')
    matched=next((r for r in universe if r['code']==symbol),None)
    if not matched:raise ValueError('股票代码不在 AKShare 当前上市列表中')
    if 'ST' in matched['name'].upper() or '退' in matched['name']:
        raise ValueError('第一版暂不支持 ST 或退市整理股票')
    prefix='sh' if symbol.startswith('6') else 'sz'
    emit('progress',message='正在获取未复权日线与复权因子')
    daily = getattr(ak, 'stock_zh_a_hist_sina', None) or getattr(ak, 'stock_zh_a_daily')
    frame=daily(symbol=prefix+symbol,start_date=begin,end_date=effective.strftime('%Y%m%d'),adjust='')
    factors=daily(symbol=prefix+symbol,adjust='qfq-factor')
    changes=sorted((str(r['date'])[:10],float(r['qfq_factor'])) for r in factors.to_dict(orient='records'))
    factor_dates=[r[0] for r in changes]
    rows=[]
    for row in frame.to_dict(orient='records'):
        date=str(row['date'])[:10]
        if date>str(effective):continue
        pos=bisect_right(factor_dates,date)-1
        if pos<0:raise ValueError('历史复权因子覆盖不足')
        values={k:float(row[k]) for k in ['open','high','low','close','volume']}
        if any(not math.isfinite(v) or v<0 for v in values.values()) or values['close']<=0:
            raise ValueError('行情存在非法价格或成交量')
        if values['high']<max(values['open'],values['close']) or values['low']>min(values['open'],values['close']):
            raise ValueError('日线高低价校验失败')
        rows.append({'date':date,**values,'factor':changes[pos][1]})
    rows.sort(key=lambda r:r['date'])
    if len(rows)<65:raise ValueError('有效日线不足 65 条，无法完成预热和分析')
    if len({r['date'] for r in rows})!=len(rows):raise ValueError('行情有重复日期')
    reference_factor=rows[-1]['factor']
    for row in rows:
        row['signalClose']=row['close']/row['factor']*reference_factor
        row['signalHigh']=row['high']/row['factor']*reference_factor
        row['signalLow']=row['low']/row['factor']*reference_factor
    encoded=json.dumps(rows,sort_keys=True).encode()
    payload={'symbol':symbol,'name':matched['name'],'rows':rows,'asOf':rows[-1]['date'],
        'requestedEnd':end,'effectiveEnd':str(effective),'collectedAt':now.isoformat(),
        'dataVersion':hashlib.sha256(encoded).hexdigest(),'source':'AKShare / 新浪日线与复权因子'}
    cache.parent.mkdir(parents=True,exist_ok=True)
    cache.write_text(json.dumps(payload,ensure_ascii=False),encoding='utf-8')
    return payload


def analyze(data, config):
    rows=data['rows'];frame=pd.DataFrame(rows);c=frame['signalClose'];v=frame['volume']
    ma5=c.rolling(5).mean();ma20=c.rolling(20).mean();ma60=c.rolling(60).mean()
    previous=c.shift(1)
    tr=pd.concat([frame['signalHigh']-frame['signalLow'],(frame['signalHigh']-previous).abs(),(frame['signalLow']-previous).abs()],axis=1).max(axis=1)
    atr=float(tr.rolling(14).mean().iloc[-1]);price=rows[-1]['close']
    average_volume=float(v.iloc[-21:-1].mean());volume_ratio=float(v.iloc[-1]/average_volume) if average_volume else 0
    checks=[{'label':'收盘价高于 MA20','passed':price>ma20.iloc[-1]},
            {'label':'MA5 高于 MA20','passed':ma5.iloc[-1]>ma20.iloc[-1]},
            {'label':'MA20 高于 MA60','passed':ma20.iloc[-1]>ma60.iloc[-1]},
            {'label':'MA20 较五日前上行','passed':ma20.iloc[-1]>ma20.iloc[-6]},
            {'label':'当日量不低于前 20 日均量','passed':volume_ratio>=1},
            {'label':'距 MA20 不超过 2 ATR','passed':price-ma20.iloc[-1]<=2*atr}]
    for item in checks:item['passed']=bool(item['passed'])
    stale=(datetime.strptime(config['asOf'],'%Y-%m-%d')-datetime.strptime(data['asOf'],'%Y-%m-%d')).days>4
    status='data_insufficient' if stale or rows[-1]['volume']<=0 or atr<=0 else 'conditional' if all(x['passed'] for x in checks) else 'wait'
    stop=round(max(0.01,price-2*atr),2);entry_cap=round(price+0.5*atr,2)
    risk_per_share=max(0.01,entry_cap-stop)
    quantity=int(min(config['capital']*config['riskPct']/100/risk_per_share,config['capital']*0.2/entry_cap)//100)*100
    if status!='conditional':quantity=0
    title={'conditional':'满足盘后规则，下一交易日仍需确认','wait':'等待：当前未满足全部入场规则','data_insufficient':'数据条件不足，暂不形成入场计划'}[status]
    return {'type':'analysis','symbol':data['symbol'],'name':data['name'],'asOf':data['asOf'],
        'source':data['source'],'dataVersion':data['dataVersion'],'collectedAt':data['collectedAt'],
        'status':status,'title':title,'checks':checks,'metrics':{'close':price,'ma5':round(float(ma5.iloc[-1]),2),'ma20':round(float(ma20.iloc[-1]),2),'ma60':round(float(ma60.iloc[-1]),2),'atr14':round(atr,2),'volumeRatio':round(volume_ratio,2)},
        'plan':{'entryCap':entry_cap,'stopReference':stop,'shares':quantity,'riskBudget':round(config['capital']*config['riskPct']/100,2),
            'trigger':'仅在下一交易日重新核验规则、公告与可成交性后考虑；开盘超过价格上限时放弃追价。',
            'invalidation':'跌破止损参考价、趋势条件失效或出现重大不利公告时重新评估；跳空可能使实际亏损超过预算。'},
        'limitations':(['创业板普通股票常规涨跌幅限制为 20%，上市初期等存在例外；未核验交易权限或模拟涨跌停成交，止损不保证可成交。'] if data['symbol'].startswith(('300','301')) else [])+['这是收盘后的技术规则检查，不是立即买入指令。','未查询财报、公告、行业估值或账户现有持仓；次日需人工复核。','仓位假设当前空仓、最多投入资金的 20%，数量按 100 股取整，未计交易费。']+(['行情截止日期早于所选日期，不能视作最新盘后判断。'] if stale else []),
        'chart':[{'date':r['date'],'close':round(r['signalClose'],2),'ma20':None if pd.isna(ma20.iloc[i]) else round(float(ma20.iloc[i]),2)} for i,r in enumerate(rows) if i>=len(rows)-100]}


def backtest(data, config):
    if config.get('strategyType') == 'winrate':
        from win_rate_backtest import win_rate_backtest
        return win_rate_backtest(data, config)
    price_strategy=config.get('strategyType','ma')=='price'
    if price_strategy and not (0<config['stopLoss']<config['buyPrice']<config['sellPrice'] and 1<=config['maxHoldingDays']<=252):
        raise ValueError('价格策略参数无效')
    rows=data['rows'];c=pd.Series([r['signalClose'] for r in rows]);fast=c.rolling(config.get('fast',5)).mean();slow=c.rolling(config.get('slow',20)).mean()
    indices=[i for i,r in enumerate(rows) if config['start']<=r['date']<=config['end']]
    if len(indices)<10:raise ValueError('回测区间不足 10 个有效交易日')
    if indices[0]<(1 if price_strategy else config['slow']):raise ValueError('区间之前没有足够的预热数据')
    actions=[rows[i]['date'] for i in indices if i>0 and rows[i]['factor']!=rows[i-1]['factor']]
    if actions:raise ValueError('区间包含除权除息（%s）。第一版尚未实现现金分红/股份变动记账，请选不跨公司行为的区间；不能直接删除这些交易日。'%','.join(actions[:5]))
    cash=float(config['capital']);shares=0;fees=0.;pending=None;trades=[];skips=[];curve=[];peak=cash;max_dd=0.;entry_cost=0.;closed=[]
    benchmark_start=rows[indices[0]]['close'];entry_index=None;pending_reason=None
    for i in indices:
        row=rows[i];previous=rows[i-1];direction=pending;pending=None;trade_reason=pending_reason;pending_reason=None
        if direction:
            side='买入' if direction=='buy' else '卖出'
            reason=None
            if row['volume']<=0:reason='无成交量，订单取消'
            elif direction=='buy' and row['open']>=round(previous['close']*1.10,2)-0.005:reason='开盘触及 10% 涨停假设，保守不成交'
            elif direction=='sell' and row['open']<=round(previous['close']*0.90,2)+0.005:reason='开盘触及 10% 跌停假设，保守不成交'
            elif price_strategy and direction=='buy' and not config['stopLoss']<round(row['open']*(1+config['slippageBps']/10000),2)<=config['buyPrice']:reason='开盘含滑点价格超出买入价或跌破止损价，取消买入'
            if reason:skips.append({'date':row['date'],'side':side,'reason':reason})
            else:
                price=round(row['open']*(1+config['slippageBps']/10000*(1 if direction=='buy' else -1)),2)
                # Do not use the future full-day volume to size an opening order.
                participation=int(previous['volume']*0.01//100)*100
                if direction=='buy':
                    budget=min(cash,config['capital']*config['allocationPct']/100)
                    quantity=min(int(budget/price//100)*100,participation)
                    while quantity>0 and quantity*price+max(5,quantity*price*config['commissionBps']/10000)>budget:quantity-=100
                    if quantity:
                        fee=round(max(5,quantity*price*config['commissionBps']/10000),2)
                        entry_cost=quantity*price+fee;cash-=entry_cost;shares=quantity;fees+=fee;entry_index=i
                        trades.append({'date':row['date'],'signalDate':previous['date'],'side':side,'price':price,'shares':quantity,'fee':fee,'reason':trade_reason or '前一收盘日快线上穿慢线','cash':round(cash,2)})
                    else:skips.append({'date':row['date'],'side':side,'reason':'资金或前日成交量参与上限不足一手'})
                elif shares:
                    # A single stock exit must fit the same conservative participation cap.
                    if shares>participation:
                        skips.append({'date':row['date'],'side':side,'reason':'整笔卖出超过前日成交量 1%，订单取消'})
                    else:
                        amount=shares*price;fee=round(max(5,amount*config['commissionBps']/10000)+amount*config['stampTaxBps']/10000,2)
                        cash+=amount-fee;fees+=fee;closed.append(amount-fee-entry_cost)
                        trades.append({'date':row['date'],'signalDate':previous['date'],'side':side,'price':price,'shares':shares,'fee':fee,'reason':trade_reason or '前一收盘日快线下穿慢线','cash':round(cash,2)})
                        shares=0;entry_cost=0;entry_index=None
        equity=cash+shares*row['close'];peak=max(peak,equity);dd=(equity/peak-1)*100;max_dd=min(max_dd,dd)
        curve.append({'date':row['date'],'equity':round(equity,2),'benchmark':round(config['capital']*row['close']/benchmark_start,2),'drawdown':round(dd,3),'shares':shares,'cash':round(cash,2)})
        # Cross determined only after this close, execution no earlier than next row.
        if price_strategy:
            if not shares and config['stopLoss']<row['close']<=config['buyPrice']:
                pending='buy';pending_reason='收盘价达到买入条件'
            elif shares:
                if row['close']<=config['stopLoss']:pending='sell';pending_reason='收盘价触发止损'
                elif row['close']>=config['sellPrice']:pending='sell';pending_reason='收盘价触发止盈'
                elif i-entry_index+1>=config['maxHoldingDays']:pending='sell';pending_reason='达到持仓交易日期限'
        elif i>0 and not pd.isna(slow.iloc[i-1]):
            if not shares and fast.iloc[i]>slow.iloc[i] and fast.iloc[i-1]<=slow.iloc[i-1]:pending='buy'
            elif shares and fast.iloc[i]<slow.iloc[i] and fast.iloc[i-1]>=slow.iloc[i-1]:pending='sell'
    final=curve[-1]['equity'];returns=(final/config['capital']-1)*100
    warnings=['当前非 ST 主板单股、只做多；未验证历史 ST 状态或历史特殊涨跌停规则。','买入按 100 股取整，次日开盘执行；取消的订单不自动追单。','成交价=开盘价±滑点；假设开盘有足够流动性，容量按前日成交量 1% 限制。','期末持仓按收盘价估值，不强制卖出；基准为同一股票收盘价持有曲线，未计交易费。','当前为样本内实验，尚未实施样本外、参数敏感性或成本压力验证。']
    if len(closed)<30:warnings.append('完成交易少于 30 笔，样本不足，不能据此判断策略有效。')
    if price_strategy:
        warnings.append('价格为收盘触发条件，下一交易日开盘执行；买入含滑点价格不得高于买入上限或低于止损。卖出允许跳空滑点，不保证按止盈止损价成交。持仓期限按交易日计算，停牌或跌停可能延迟退出。')
        warnings.append('使用分析后确定的固定价格回看历史属于事后情景模拟，不能作为样本外预测或策略有效性的证据。')
    if len(indices)<252:warnings.append('回测不足一年，不展示年化收益，避免短期结果被放大。')
    return {'type':'backtest','symbol':data['symbol'],'name':data['name'],'asOf':data['asOf'],'source':data['source'],
        'dataVersion':data['dataVersion'],'engineVersion':'daily-price-1.0.0' if price_strategy else ENGINE_VERSION,'config':config,'curve':curve,'trades':trades,'skippedOrders':skips,
        'metrics':{'returnPct':round(returns,3),'maxDrawdownPct':round(-max_dd,3),'finalEquity':final,'totalFees':round(fees,2),'closedTrades':len(closed),
            'winRatePct':round(sum(x>0 for x in closed)/len(closed)*100,2) if closed else None,'endingShares':shares,'tradingDays':len(indices),
            'benchmarkReturnPct':round((curve[-1]['benchmark']/config['capital']-1)*100,3)},'limitations':warnings,
        'period':{'first':curve[0]['date'],'last':curve[-1]['date']},'unexecutedFinalSignal':pending}


def main():
    request=json.loads(sys.stdin.read())
    config=request['input'];mode=request['kind']
    if mode=='tool':
        from agent_tools import run_tool, clean
        emit('result',result=clean(run_tool(config)))
        return
    data=fetch_data(config['symbol'],config['asOf'] if mode=='analysis' else config['end'],None if mode=='analysis' else config['start'])
    emit('progress',message='行情校验完成，正在执行确定性计算')
    result=analyze(data,config) if mode=='analysis' else backtest(data,config)
    emit('result',result=result)


if __name__=='__main__':
    try:main()
    except Exception as exc:
        emit('error',message=str(exc));sys.exit(1)
