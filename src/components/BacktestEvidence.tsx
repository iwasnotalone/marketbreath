import {entryLabel,exitLabel} from '../strategy-labels';
import {useMemo} from 'react';
import {useQuery} from '@tanstack/react-query';
import {api,type Job} from '../research';
import BacktestPriceChart,{type MarketBar,type PriceTrade} from './BacktestPriceChart';
type MarketData={source:string;collectedAt?:string;dataVersion:string;priceBasis?:string;requestedStart:string;requestedEnd:string;adjustments?:{date:string}[];rows:MarketBar[]};
export default function BacktestEvidence({job}:{job:Job<{trades:PriceTrade[];period:{first:string;last:string};priceBasis?:string;marketData?:MarketData}>}){
  const query=useQuery({queryKey:['backtest-market-data',job.id],queryFn:()=>api<MarketData>(`/api/research/jobs/${job.id}/market-data`),enabled:!job.result?.marketData,retry:false});
  const data=job.result?.marketData||query.data;
  const prices=useMemo(()=>({buyPrice:Number(job.input.buyPrice),sellPrice:Number(job.input.sellPrice),stopLoss:Number(job.input.stopLoss),entryMode:String(job.input.entryMode||'fixed'),maPeriod:Number(job.input.maPeriod),jBuy:Number(job.input.jBuy??0),jSell:Number(job.input.jSell??100)}),[job.input]);
  const trades=job.result?.trades||[];
  const byDate=new Map(data?.rows.map(r=>[r.date,r]));
  return <section className="panel"><h2>行情与买卖依据</h2><p>本次参数：{String(job.input.symbol)} · 买入 {entryLabel(job.input)} · 卖出 {exitLabel(job.input)} · 止损 {prices.stopLoss} 元</p>
    <p className="muted">请求区间 {String(job.input.start)} — {String(job.input.end)}；实际数据 {job.result?.period.first} — {job.result?.period.last}。</p>
    {prices.entryMode==='kdj'&&<><p className="notice">KDJ（9,3,3）· 下方 J 曲线为当日收盘值；买卖使用前一交易日的 J 值，在下一交易日开盘执行。</p><details><summary>KDJ 买卖信号依据</summary><div className="table-scroll"><table><thead><tr>{['买入信号日','信号 J 值','买入执行日','卖出依据日','卖出参考 J 值','卖出执行日','退出方式'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{trades.map((t,i)=><tr key={i}><td>{t.buySignalDate||'—'}</td><td>{t.buyJ?.toFixed(2)??'—'}</td><td>{t.buyDate}</td><td>{t.exitTrigger==='j'?t.exitSignalDate:'—'}</td><td>{t.exitTrigger==='j'?t.exitJ?.toFixed(2):'—'}</td><td>{t.exitDate||'—'}</td><td>{t.exitTrigger==='j'?'J 值卖出':t.exitTrigger==='stop'?'价格止损':'未结束'}</td></tr>)}</tbody></table></div></details></>}
    {(job.result?.priceBasis||data?.priceBasis)&&<p className="notice">{job.result?.priceBasis||data?.priceBasis}{data?.adjustments?.length?`。已处理 ${data.adjustments.length} 次除权除息：${data.adjustments.map(a=>a.date).join('、')}`:'。'}</p>}
    {data&&<><BacktestPriceChart rows={data.rows} trades={trades} prices={prices}/><p className="data-footnote">{data.source} · {data.rows.length} 根日线{data.collectedAt?` · 采集于 ${new Date(data.collectedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}`:''}</p><details><summary>核对每笔交易当天的行情</summary><div className="table-scroll"><table><thead><tr>{['日期','动作','开盘','最高','最低','收盘'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{trades.flatMap((t,i)=>[{date:t.buyDate,action:'买入'},{date:t.exitDate,action:t.exitTrigger==='j'?'J 值卖出':t.outcome==='win'?'成功卖出':'止损'}].filter(x=>x.date).map((x,j)=>{const row=byDate.get(x.date!);return <tr key={`${i}-${j}`}><td>{x.date}</td><td>{x.action}</td>{(['open','high','low','close'] as const).map(k=><td key={k}>{row?row[k].toLocaleString('zh-CN',{maximumFractionDigits:4}):'无数据'}</td>)}</tr>;}))}</tbody></table></div></details></>}
    {!data&&query.isPending&&<p role="status">正在读取本次回测的行情快照…</p>}{query.error&&!data&&<p role="alert">{query.error.message}</p>}
  </section>;
}
