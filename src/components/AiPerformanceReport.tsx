import { Button, Card, Table } from './ui/controls';
import {useMemo} from 'react';
import {annualReturns,tradePerformance,type EquityPoint} from '../ai-performance';
import type {AiVisualization} from './AiBacktestChart';

const amount=(v:number)=>v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const pct=(v:number|null)=>v===null?'—':`${v.toFixed(2)}%`;
function downloadCsv(name:string,rows:(string|number|null)[][]){
  const csv='\uFEFF'+rows.map(row=>row.map(v=>'"'+(typeof v==='string'?v.replace(/^[=+@\-]/,"'$&"):String(v??'')).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function AiPerformanceReport({data,curve,capital}:{data?:AiVisualization;curve:EquityPoint[];capital:number}){
  const annual=useMemo(()=>annualReturns(curve,capital),[curve,capital]);
  const report=useMemo(()=>{
    if(!data)return {value:null,error:'历史报告缺少完整成交快照，重新回测后可计算含分红的逐笔收益与胜率。'};
    try{const value=tradePerformance(data.fills,data.corporateActions,data.bars.at(-1)?.close||0);
      const delta=value.netProfit-((curve.at(-1)?.equity??capital)-capital);
      if(Math.abs(delta)>.05)return {value:null,error:`成交现金流与账户权益存在 ${amount(Math.abs(delta))} 元差异，暂不展示未经核对的逐笔收益和胜率；年度收益仍按账户权益展示。`};
      return {value,error:''};
    }catch(e){return {value:null,error:(e as Error).message};}
  },[data,curve,capital]);
  const stats=report.value;
  return <Card aria-label="收益分析报告"><h3>收益分析报告</h3>
    <div className="cards">{[['胜率（净收益）',pct(stats?.winRate??null)],['已完成买卖',stats?.closed??'—'],['盈利 / 亏损 / 持平',stats?`${stats.wins} / ${stats.losses} / ${stats.flat}`:'—'],['未平仓交易',stats?stats.trades.length-stats.closed:'—']].map(([label,value])=><div className="card" key={label}><div className="card-title">{label}</div><div className="metric">{value}</div></div>)}</div>
    <p className="muted">一笔交易从建仓到全部卖出，部分成交合并统计。胜率＝盈利的已平仓交易数÷全部已平仓交易数；持平计入分母，未平仓不参与。逐笔净收益已扣成交记录中的费用并计入税前现金分红，股份调整计入持仓数量；买入投入含买入费用。盈亏按分计数。</p>
    {report.error&&<p className="notice">{report.error}</p>}
    <h4>每次买卖的收益率</h4>{stats&&<><Button className="refresh" disabled={!stats.trades.length} onClick={()=>downloadCsv('逐笔交易收益.csv', [['序号','买入日期','卖出日期','买入数量','卖出数量','买入金额','卖出金额','全部费用','税前分红','剩余数量','期末市值','净收益','收益率%','卖出原因'],...stats.trades.map(t=>[t.number,t.buyDate,t.sellDate,t.buyQuantity,t.sellQuantity,t.buyValue,t.sellValue,t.fees,t.dividends,t.remainingQuantity,t.marketValue,t.netProfit,t.returnPct,t.exitReason])])}>下载逐笔收益 CSV</Button>{!stats.trades.length?<p>暂无实际买卖，胜率显示为“—”。</p>:<div className="table-scroll" style={{maxHeight:420,overflow:'auto'}}><Table><thead><tr><th>序号</th><th>买入日</th><th>卖出日</th><th>买入 / 卖出数量</th><th>买入均价</th><th>卖出均价</th><th>费用</th><th>分红</th><th>净收益（元）</th><th>收益率</th><th>卖出原因</th></tr></thead><tbody>{stats.trades.map(t=><tr key={t.number}><td>{t.number}</td><td>{t.buyDate}</td><td>{t.sellDate||'未平仓'}</td><td>{t.buyQuantity} / {t.sellQuantity}</td><td>{amount(t.buyValue/t.buyQuantity)}</td><td>{t.sellQuantity?amount(t.sellValue/t.sellQuantity):'—'}</td><td>{amount(t.fees)}</td><td>{amount(t.dividends)}</td><td>{amount(t.netProfit)}{!t.sellDate?'（含浮盈亏）':''}</td><td>{pct(t.returnPct)}</td><td>{t.exitReason||'持有中'}</td></tr>)}</tbody></Table></div>}</>}
    <h4>每年收益</h4><p className="muted">年度收益＝本年最后交易日权益÷上年最后交易日权益−1；首年以初始资金为基准，包含费用、已计入分红和未平仓浮动盈亏。首尾年份只统计下表实际覆盖日期，不外推为完整年度或年化收益。</p>
    <Button className="refresh" onClick={()=>downloadCsv('分年度收益.csv',[['年份','开始日期','结束日期','期初权益','期末权益','收益金额','收益率%'],...annual.map(y=>[y.year,y.first,y.last,y.startEquity,y.endEquity,y.profit,y.returnPct])])}>下载年度收益 CSV</Button>
    <div className="table-scroll"><Table aria-label="分年度收益"><thead><tr><th>年份</th><th>实际覆盖区间</th><th>期初权益</th><th>期末权益</th><th>收益金额</th><th>收益率</th></tr></thead><tbody>{annual.map(y=><tr key={y.year}><td>{y.year}</td><td>{y.first} — {y.last}</td><td>{amount(y.startEquity)}</td><td>{amount(y.endEquity)}</td><td>{amount(y.profit)}</td><td>{pct(y.returnPct)}</td></tr>)}</tbody></Table></div>
  </Card>;
}
