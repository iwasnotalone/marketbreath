"""Descriptive event study; no optimized rules or simulated portfolio."""
import json
import math
from pathlib import Path
import pandas as pd
import numpy as np

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'data/research/rockchip-three-months'
OUT.mkdir(exist_ok=True)
raw=(ROOT/'data/research/rockchip-wind-response.json').read_bytes()
response=json.loads(raw.decode('utf-16') if raw.startswith(b'\xff\xfe') else raw.decode('utf-8-sig'))
data=json.loads(response['content'][0]['text'])['data']
stock=pd.DataFrame(data['rows'],columns=[c['name'] for c in data['columns']])
stock=stock.rename(columns={'TIME':'date','OPEN':'open','MATCH':'close','HIGH':'high','LOW':'low','VOLUME':'volume'})
stock['date']=stock.date.str[:10]
for c in ['open','close','high','low','volume']:stock[c]=pd.to_numeric(stock[c])
stock=stock.sort_values('date').reset_index(drop=True)
assert not stock.date.duplicated().any()
assert ((stock.low<=stock[['open','close']].min(axis=1)) & (stock.high>=stock[['open','close']].max(axis=1))).all()
stock['ret']=stock.close.pct_change()*100
stock['ma20']=stock.close.rolling(20).mean()
stock['ma60']=stock.close.rolling(60).mean()
stock['yin']=stock.close<stock.open
stock['next_ret']=stock.ret.shift(-1)
stock['next_intraday']=(stock.close.shift(-1)/stock.open.shift(-1)-1)*100
stock['next_gap']=(stock.open.shift(-1)/stock.close-1)*100
stock['entry_next_open_exit_day2']=(stock.close.shift(-2)/stock.open.shift(-1)-1)*100
stock['next_date']=stock.date.shift(-1)
index=pd.DataFrame(json.loads((ROOT/'data/csi-all-share.json').read_text(encoding='utf-8'))['records'])
index['index_ret']=index.close.pct_change()*100
index['index_close']=index.close
index['index_yin']=index.close<index.open
index['index_next_ret']=index.index_ret.shift(-1)
breadth=pd.DataFrame(json.loads((ROOT/'data/breadth-year.json').read_text(encoding='utf-8'))['records'])
breadth['up_ratio']=breadth.up/(breadth.up+breadth.down)
df=stock.merge(index[['date','index_close','index_ret','index_yin','index_next_ret']],on='date',validate='one_to_one').merge(breadth[['date','up','down','up_ratio']],on='date',validate='one_to_one')
df=df[df.date.between('2026-09-10','2026-12-10')].copy()
assert len(df)==len(stock[stock.date.between('2026-09-10','2026-12-10')])
def stats(mask,field='next_ret'):
    v=df.loc[mask,field].dropna();n=len(v)
    if not n:return {'n':0}
    wins=int((v>0).sum());p=wins/n;z=1.96
    mid=(p+z*z/(2*n))/(1+z*z/n);half=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/(1+z*z/n)
    return {'n':n,'wins':wins,'win_pct':p*100,'mean_pct':float(v.mean()),'median_pct':float(v.median()),'min_pct':float(v.min()),'max_pct':float(v.max()),'wilson95':[100*(mid-half),100*(mid+half)]}
masks={'all':df.date.notna(),'yin':df.yin,'yang':df.close>df.open,'down_day':df.ret<0,
 'yin_breadth_lt30':df.yin&(df.up_ratio<.3),'yin_breadth_30_50':df.yin&df.up_ratio.between(.3,.5,inclusive='left'),
 'yin_breadth_ge50':df.yin&(df.up_ratio>=.5),'yin_index_down':df.yin&(df.index_ret<0),
 'yin_index_up':df.yin&(df.index_ret>0),'yin_above_ma20':df.yin&(df.close>df.ma20),
 'yin_below_ma20':df.yin&(df.close<=df.ma20)}
summary={'period':[df.date.iloc[0],df.date.iloc[-1]],'sessions':len(df),
 'stock_close_return':(df.close.iloc[-1]/df.close.iloc[0]-1)*100,
 'index_close_return':(df.index_close.iloc[-1]/df.index_close.iloc[0]-1)*100,
 'correlation_stock_index':df.ret.corr(df.index_ret),'correlation_stock_breadth':df.ret.corr(df.up_ratio),
 'correlation_breadth_next_stock':df.up_ratio.corr(df.next_ret),
 'groups':{name:stats(mask) for name,mask in masks.items()},
 'yin_next_gap':stats(df.yin,'next_gap'),'yin_next_intraday':stats(df.yin,'next_intraday'),
 'yin_nextopen_day2close':stats(df.yin,'entry_next_open_exit_day2'),
 'yin_nextopen_day2close_cost_0_2pct':stats(df.yin,'entry_next_open_exit_day2'),
 'halves':{name:{'all':stats(mask),'yin':stats(mask&df.yin)} for name,mask in [('before_oct26',df.date<'2026-10-26'),('from_oct26',df.date>='2026-10-26')]},
 'index_all':stats(df.date.notna(),'index_next_ret'),'index_yin':stats(df.index_yin,'index_next_ret'),
 'monthly':df.groupby(df.date.str[:7]).apply(lambda g:pd.Series({'first':g.close.iloc[0],'last':g.close.iloc[-1],'yin_n':int(g.yin.sum())})).to_dict('index')}
v=df.loc[df.yin,'entry_next_open_exit_day2'].dropna()-.2
summary['yin_nextopen_day2close_cost_0_2pct']={'n':len(v),'win_pct':float((v>0).mean()*100),'mean_pct':float(v.mean())}
summary['latest']=df.tail(10).to_dict('records')
def clean(value):
    if isinstance(value,dict):return {key:clean(item) for key,item in value.items()}
    if isinstance(value,list):return [clean(item) for item in value]
    if isinstance(value,float) and not math.isfinite(value):return None
    return value
summary=clean(summary)
df.to_csv(OUT/'daily_events.csv',index=False,encoding='utf-8-sig')
(OUT/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2,allow_nan=False),encoding='utf-8')
print(json.dumps(summary,ensure_ascii=True,indent=2))
try:
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    plt.rcParams['font.sans-serif']=['Microsoft YaHei']
    plt.rcParams['axes.unicode_minus']=False
    fig,axes=plt.subplots(2,1,figsize=(13,7),sharex=True,gridspec_kw={'height_ratios':[2,1]})
    x=np.arange(len(df));a=axes[0]
    a.plot(x,df.close/df.close.iloc[0]*100,label='瑞芯微（区间首日=100）',color='#cf4949')
    a.plot(x,df.index_close/df.index_close.iloc[0]*100,label='中证全指（区间首日=100）',color='#377eb8')
    a.scatter(x[df.yin],(df.close/df.close.iloc[0]*100)[df.yin],s=18,color='#333333',label='瑞芯微阴线日')
    a.legend();a.grid(alpha=.2);a.set_title('瑞芯微与中证全指、市场广度｜2026-09-10 至 2026-12-10')
    axes[1].bar(x,df.up_ratio*100,color=['#cf4949' if v>=.5 else '#168565' for v in df.up_ratio])
    axes[1].axhline(50,color='#888888',linestyle='--');axes[1].set_ylabel('沪深上涨家数占比（%）')
    axes[1].set_xticks(x[::5],df.date.iloc[::5],rotation=30,ha='right');axes[1].set_ylim(0,100)
    fig.tight_layout();fig.savefig(OUT/'comparison.png',dpi=160);plt.close(fig)
except ImportError:
    pass
