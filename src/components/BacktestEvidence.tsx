import { Card, Table } from './ui/controls';
import {entryLabel,exitLabel} from '../strategy-labels';
import {useMemo} from 'react';
import {useQuery} from '@tanstack/react-query';
import {api,type Job} from '../research';
import BacktestPriceChart,{type MarketBar,type PriceTrade} from './BacktestPriceChart';
export type Execution = {unavailableReason:string} | {
  initialCapital:number; netProfit:number; returnPct:number; fees:number; slippageCost:number;
  realizedProfit:number; unrealizedProfit:number; winRatePct:number|null; closedTrades:number; openTrades:number;
  trades:{buyDate:string;buyPrice:number;sellDate:string|null;sellPrice:number|null;shares:number;fees:number;profit:number}[];
  skips:{date:string;reason:string}[];
  methodology:string[];
  outOfSample:{start:string;end:string;netProfit:number;returnPct:number;closedTrades:number}|null;
};

const money = new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
export function ExecutionReport({execution}:{execution?:Execution}){
  if(!execution || 'unavailableReason' in execution){
    return <Card className="panel"><h2>净成交模拟</h2>
      <p className="notice">{execution ? `净成交模拟不可用：${execution.unavailableReason}` : '历史报告仅保存了理论触达结果。请重新回测以获取净成交模拟。'}</p>
    </Card>;
  }
  const {outOfSample, trades, skips}=execution;
  return <Card className="panel" aria-label="净成交模拟">
    <h2>净成交模拟</h2>
    <div className="mini-metrics" style={{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 120px),1fr))'}}>
      <div><small>净收益率</small><strong className={execution.returnPct>0?'backtest-value-gain':execution.returnPct<0?'backtest-value-loss':'backtest-value-neutral'}>{execution.returnPct}%</strong></div>
      <div><small>净盈亏（元）</small><strong>{money.format(execution.netProfit)}</strong></div>
      <div><small>交易费用（元）</small><strong>{money.format(execution.fees)}</strong></div>
      <div><small>滑点成本（元）</small><strong>{money.format(execution.slippageCost)}</strong></div>
      <div><small>平仓胜率</small><strong>{execution.winRatePct===null?'—':`${execution.winRatePct}%`}</strong></div>
    </div>
    <p>已平仓 {execution.closedTrades} 笔，已实现 {money.format(execution.realizedProfit)} 元 · 持仓 {execution.openTrades} 笔，浮动盈亏 {money.format(execution.unrealizedProfit)} 元</p>
    <div className="notice"><strong>样本外（后 30%，非滚动）</strong><br/>
      {outOfSample ? <>{outOfSample.start} 至 {outOfSample.end} · 净收益率 {outOfSample.returnPct}% · 净盈亏 {money.format(outOfSample.netProfit)} 元 · 平仓 {outOfSample.closedTrades} 笔</> : '本次未提供样本外结果。'}
    </div>
    <details><summary>成交明细（{trades.length} 笔）</summary>
      {!trades.length ? <p className="muted">暂无成交。</p> : <div className="table-scroll" style={{overflowX:'auto'}}>
        <Table aria-label="净成交明细" style={{whiteSpace:'nowrap'}}><thead><tr>{['买入日期','买入价（元）','卖出日期','卖出价（元）','股数','费用（元）','盈亏（元）'].map(x=><th key={x}>{x}</th>)}</tr></thead>
          <tbody>{trades.map((trade,i)=><tr key={i}>
            <td>{trade.buyDate}</td><td>{trade.buyPrice}</td><td>{trade.sellDate??'持仓中'}</td><td>{trade.sellPrice??'—'}</td>
            <td>{trade.shares}</td><td>{money.format(trade.fees)}</td><td>{money.format(trade.profit)}</td>
          </tr>)}</tbody>
        </Table>
      </div>}
    </details>
    <details><summary>跳过明细（{skips.length} 条）</summary>
      {skips.length ? <ul>{skips.map((skip,i)=><li key={i}>{skip.date} · {skip.reason}</li>)}</ul> : <p className="muted">没有跳过记录。</p>}
    </details>
    <details><summary>模拟假设与计算口径</summary>
      <p>净收益率 =（已实现盈亏 + 浮动盈亏）÷ 初始资金（{money.format(execution.initialCapital)} 元）。成交价已含滑点，净盈亏已扣交易费用，无需重复扣除。</p>
      <ul>{execution.methodology.map((text,i)=><li key={i}>{text}</li>)}</ul>
    </details>
  </Card>;
}

type MarketData={source:string;collectedAt?:string;dataVersion:string;priceBasis?:string;requestedStart:string;requestedEnd:string;adjustments?:{date:string}[];rows:MarketBar[]};
export default function BacktestEvidence({job}:{job:Job<{trades:PriceTrade[];period:{first:string;last:string};priceBasis?:string;marketData?:MarketData}>}){
  const query=useQuery({queryKey:['backtest-market-data',job.id],queryFn:()=>api<MarketData>(`/api/research/jobs/${job.id}/market-data`),enabled:!job.result?.marketData,retry:false});
  const data=job.result?.marketData||query.data;
  const prices=useMemo(()=>({buyPrice:Number(job.input.buyPrice),sellPrice:Number(job.input.sellPrice),stopLoss:Number(job.input.stopLoss),entryMode:String(job.input.entryMode||'fixed'),maPeriod:Number(job.input.maPeriod),jBuy:Number(job.input.jBuy??0),jSell:Number(job.input.jSell??100)}),[job.input]);
  const trades=job.result?.trades||[];
  const byDate=new Map(data?.rows.map(r=>[r.date,r]));
  return <Card className="panel"><h2>理论触达 · 行情与买卖依据</h2><p>本次参数：{String(job.input.symbol)} · 买入 {entryLabel(job.input)} · 卖出 {exitLabel(job.input)} · 止损 {prices.stopLoss} 元</p>
    <p className="muted">请求区间 {String(job.input.start)} — {String(job.input.end)}；实际数据 {job.result?.period.first} — {job.result?.period.last}。</p>
    {prices.entryMode==='kdj'&&<><p className="notice">KDJ（9,3,3）· 下方 J 曲线为当日收盘值；买卖使用前一交易日的 J 值，在下一交易日开盘执行。</p><details><summary>KDJ 买卖信号依据</summary><div className="table-scroll"><Table><thead><tr>{['买入信号日','信号 J 值','买入执行日','卖出依据日','卖出参考 J 值','卖出执行日','退出方式'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{trades.map((t,i)=><tr key={i}><td>{t.buySignalDate||'—'}</td><td>{t.buyJ?.toFixed(2)??'—'}</td><td>{t.buyDate}</td><td>{t.exitTrigger==='j'?t.exitSignalDate:'—'}</td><td>{t.exitTrigger==='j'?t.exitJ?.toFixed(2):'—'}</td><td>{t.exitDate||'—'}</td><td>{t.exitTrigger==='j'?'J 值卖出':t.exitTrigger==='stop'?'价格止损':'未结束'}</td></tr>)}</tbody></Table></div></details></>}
    {(job.result?.priceBasis||data?.priceBasis)&&<p className="notice">{job.result?.priceBasis||data?.priceBasis}{data?.adjustments?.length?`。已处理 ${data.adjustments.length} 次除权除息：${data.adjustments.map(a=>a.date).join('、')}`:'。'}</p>}
    {data&&<><BacktestPriceChart rows={data.rows} trades={trades} prices={prices}/><p className="data-footnote">{data.source} · {data.rows.length} 根日线{data.collectedAt?` · 采集于 ${new Date(data.collectedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}`:''}</p><details><summary>核对每笔交易当天的行情</summary><div className="table-scroll"><Table><thead><tr>{['日期','动作','开盘','最高','最低','收盘'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{trades.flatMap((t,i)=>[{date:t.buyDate,action:'买入'},{date:t.exitDate,action:t.exitTrigger==='j'?'J 值卖出':t.outcome==='win'?'成功卖出':'止损'}].filter(x=>x.date).map((x,j)=>{const row=byDate.get(x.date!);return <tr key={`${i}-${j}`}><td>{x.date}</td><td>{x.action}</td>{(['open','high','low','close'] as const).map(k=><td key={k}>{row?row[k].toLocaleString('zh-CN',{maximumFractionDigits:4}):'无数据'}</td>)}</tr>;}))}</tbody></Table></div></details></>}
    {!data&&query.isPending&&<p role="status">正在读取本次回测的行情快照…</p>}{query.error&&!data&&<p role="alert">{query.error.message}</p>}
  </Card>;
}
