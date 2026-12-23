import { Button, Card, Input, Table } from '../components/ui/controls';
import KdjFields from '../components/KdjFields';
import {useEffect,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useAuth} from '../auth';
import {Header} from '../components/Header';
import JobStatus from '../components/JobStatus';
import ParameterGrid,{type Optimization} from '../components/ParameterGrid';
import BacktestEvidence,{ExecutionReport,type Execution} from '../components/BacktestEvidence';
import EntryConditionFields from '../components/EntryConditionFields';
import BacktestHistory from '../components/BacktestHistory';
import BacktestDateRange from '../components/BacktestDateRange';
import '../backtest.css';
import {api,useJob,today,monthsAgo,type Job} from '../research';
import type {Strategy} from '../strategies';
type WinRate={optimization?:Optimization;execution?:Execution;type:'winrate';name:string;symbol:string;source:string;metrics:{returnPct:number;totalProfit:number;realizedProfit:number;unrealizedProfit:number;wins:number;losses:number;openTrades:number;closedTrades:number;winRatePct:number|null;tradingDays:number};period:{first:string;last:string};trades:{buyDate:string;buyPrice:number;exitDate:string|null;exitPrice:number|null;outcome:'win'|'loss'|'open';reason:string;profit:number;returnPct:number;valuationPrice:number}[];methodology:string[]};
export default function BacktestPage(){
  const [params]=useSearchParams();const strategyId=params.get('strategyId');
  const requestedJob=params.get('jobId');const initialJobId=requestedJob&&/^[\da-f-]{36}$/i.test(requestedJob)?requestedJob:null;
  return <BacktestWorkspace key={`${strategyId||'manual'}:${initialJobId||''}`} strategyId={strategyId} initialJobId={initialJobId}/>;
}
function BacktestWorkspace({strategyId,initialJobId}:{strategyId:string|null;initialJobId:string|null}){
  const client=useQueryClient();const [,setParams]=useSearchParams();
  const [deletingId,setDeletingId]=useState<string|null>(null);const [deleteError,setDeleteError]=useState('');
  const deleteLock=useRef(false);
  const strategy=useQuery({queryKey:['strategy',strategyId],queryFn:()=>api<Strategy>(`/api/strategies/${strategyId}`),enabled:Boolean(strategyId)});
  const storageKey=`winrate-job-${useAuth().data!.user!.id}-${strategyId||'manual'}`;
  const [reportOpen,setReportOpen]=useState(false);
  const reportDialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=reportDialog.current;
    if(!dialog)return;
    if(!reportOpen){dialog.close();return;}
    dialog.showModal();dialog.scrollTop=0;
    const overflow=document.body.style.overflow;document.body.style.overflow='hidden';
    return ()=>{document.body.style.overflow=overflow;dialog.close();};
  },[reportOpen]);
  const strategyHydrated=useRef(false);
  const [form,setForm]=useState({symbol:'',start:monthsAgo(6),end:today(),buyPrice:'',sellPrice:'',stopLoss:'',entryMode:'fixed',maPeriod:'20',jBuy:'0',jSell:'100'});
  const [jobId,setJobId]=useState<string|null>(()=>initialJobId||localStorage.getItem(storageKey));
  useEffect(()=>{if(jobId)localStorage.setItem(storageKey,jobId);},[jobId,storageKey]);
  const {job,result,messages,busy,error:jobError}=useJob<WinRate>(jobId);const [error,setError]=useState('');const [submitting,setSubmitting]=useState(false);
  useEffect(()=>{if(strategy.data&&!strategyHydrated.current){strategyHydrated.current=true;const s=strategy.data;setForm(old=>({...old,symbol:s.symbol,buyPrice:String(s.buyPrice??''),entryMode:s.entryMode||'fixed',jBuy:String(s.jBuy??0),jSell:String(s.jSell??100),maPeriod:String(s.maPeriod??20),sellPrice:String(s.sellPrice??''),stopLoss:String(s.stopLoss)}));}},[strategy.data]);
  const history=useQuery({queryKey:['research-history','winrate'],queryFn:()=>api<{jobs:Job<WinRate>[]}>('/api/research/jobs?kind=backtest'),refetchInterval:busy?2000:false});
  async function submit(e:React.FormEvent){e.preventDefault();if(submitting||busy||strategyId&&!strategy.data)return;setError('');setSubmitting(true);try{const next=await api<Job>('/api/research/backtests',{...form,strategyType:'winrate',jBuy:Number(form.jBuy),jSell:Number(form.jSell),buyPrice:form.entryMode!=='fixed'?null:Number(form.buyPrice),maPeriod:form.entryMode==='ma'?Number(form.maPeriod):undefined,sellPrice:form.entryMode==='kdj'?null:Number(form.sellPrice),stopLoss:Number(form.stopLoss),...(strategyId?{strategyId}:{})});setJobId(next.id);localStorage.setItem(storageKey,next.id);void history.refetch();}catch(e){setError((e as Error).message);}finally{setSubmitting(false);}}
  const records=history.data?.jobs.filter(x=>x.input.strategyType==='winrate'&&(!strategyId||x.input.strategyId===strategyId))||[];
  async function deleteRecord(id:string){
    if(deleteLock.current)return;
    deleteLock.current=true;setDeletingId(id);setDeleteError('');
    try{
      await api(`/api/research/jobs/${id}/delete`,{});
      await client.cancelQueries({queryKey:['research-history','winrate']});
      client.setQueryData<{jobs:Job<WinRate>[]}>(['research-history','winrate'],old=>old?{jobs:old.jobs.filter(x=>x.id!==id)}:old);
      for(const key of Object.keys(localStorage)){if(key.startsWith('winrate-job-')&&localStorage.getItem(key)===id)localStorage.removeItem(key);}
      if(id===jobId){setJobId(null);setReportOpen(false);}
      if(id===initialJobId)setParams(old=>{old.delete('jobId');return old;},{replace:true});
      void client.invalidateQueries({queryKey:['research-history']});
    }catch(e){setDeleteError((e as Error).message);}finally{deleteLock.current=false;setDeletingId(null);}
  }
  const restored=useRef(false);
  useEffect(()=>{if(history.data&&!restored.current){restored.current=true;const latest=history.data.jobs.find(x=>x.input.strategyType==='winrate'&&(!strategyId||x.input.strategyId===strategyId));if(!jobId&&latest){setJobId(latest.id);localStorage.setItem(storageKey,latest.id);}}},[history.data,jobId,strategyId,storageKey]);
  const hydratedForm=useRef(false);
  useEffect(()=>{if(job&&!hydratedForm.current){hydratedForm.current=true;setForm(old=>({...old,...(initialJobId?{start:String(job.input.start),end:String(job.input.end)}:{}),...(!strategyId?{symbol:String(job.input.symbol),buyPrice:String(job.input.buyPrice??''),entryMode:String(job.input.entryMode||'fixed'),jBuy:String(job.input.jBuy??0),jSell:String(job.input.jSell??100),maPeriod:String(job.input.maPeriod||20),sellPrice:String(job.input.sellPrice??''),stopLoss:String(job.input.stopLoss)}:{})}));}},[job?.id,strategyId,initialJobId]);
  return <div className="shell"><Header/><main className="simulation-workspace"><div className="intro"><div><div className="eyebrow">STRATEGY LAB</div><h1>策略胜率回测</h1><p>支持固定价格、均线和 KDJ J 值买卖条件。</p></div></div>
    <div className="research-grid"><aside><form className="panel research-form backtest-form" onSubmit={e=>void submit(e)}><h2>{strategy.data?.title||'设置回测条件'}</h2>{strategyId&&<Link to="/strategies">查看我的策略</Link>}{strategyId&&<small>可直接修改本次回测条件，不会覆盖已保存的策略。</small>}{strategy.error&&<p role="alert">{strategy.error.message}</p>}
      <fieldset className="simulation-group"><legend>标的与区间</legend>
      <label>股票代码<Input required pattern="[0-9]{6}" maxLength={6} value={form.symbol} readOnly={Boolean(strategyId)} onChange={e=>setForm({...form,symbol:e.target.value})} placeholder="沪深主板六位代码"/></label>
      <BacktestDateRange start={form.start} end={form.end} onChange={(start,end)=>setForm({...form,start,end})}/>
      </fieldset>
      <fieldset className="simulation-group"><legend>买卖与风控</legend>
      <EntryConditionFields mode={form.entryMode} period={form.maPeriod} onMode={entryMode=>setForm({...form,entryMode})} onPeriod={maPeriod=>setForm({...form,maPeriod})}/>
      {form.entryMode==='kdj'&&<KdjFields buy={form.jBuy} sell={form.jSell} onBuy={jBuy=>setForm({...form,jBuy})} onSell={jSell=>setForm({...form,jSell})}/>}
      {([['buyPrice','买入价（元）'],['sellPrice','卖出价（元）'],['stopLoss','止损价（元）']] as const).filter(([key])=>(key!=='buyPrice'||!['ma','kdj'].includes(form.entryMode||'fixed'))&&(key!=='sellPrice'||form.entryMode!=='kdj')).map(([key,label])=><label key={key}>{label}<Input type="number" required min={0.01} max={1000000} step={0.01} value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>)}
      </fieldset>
      <p className="badge">净成交：10 万元连续模拟 · 整手 · 含交易成本</p><small>{form.entryMode==='kdj'?'J 值卖出按实际盈亏统计胜负，止损计失败。':form.entryMode==='ma'?'均线价不在止损与卖出价之间时，当日跳过买入。':'止损价 < 买入价 < 卖出价'}</small><Button className="primary" disabled={busy||submitting||Boolean(strategyId&&!strategy.data)}>{busy||submitting?'回测中…':'开始回测'}</Button>{error&&<p className="form-error" role="alert">{error}</p>}
    </form></aside><div className="research-work">
      {deleteError&&<p className="form-error" role="alert">删除失败：{deleteError}</p>}
      <p className="muted">列表展示理论触达胜率及收益率，不计交易成本。查看详情可核对净成交模拟。</p>
      <BacktestHistory records={records} selectedId={jobId} loading={history.isPending} error={history.error?.message} strategyScoped={Boolean(strategyId)} onSelect={id=>{setJobId(id);setReportOpen(true);localStorage.setItem(storageKey,id);}} onRetry={()=>void history.refetch()} onDelete={id=>void deleteRecord(id)} deletingId={deletingId}/>
      <dialog ref={reportDialog} className="backtest-report-dialog" aria-labelledby="backtest-report-title" onCancel={e=>{e.preventDefault();setReportOpen(false);}} onClick={e=>{if(e.target!==e.currentTarget)return;const rect=e.currentTarget.getBoundingClientRect();if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)setReportOpen(false);}}>
      <div className="backtest-report-header"><h2 id="backtest-report-title">胜率与收益明细</h2><Button type="button" className="refresh" aria-label="关闭回测明细" onClick={()=>setReportOpen(false)} autoFocus>关闭 ×</Button></div>
      <div className="backtest-report-content" style={{overflowWrap:'anywhere'}}>
      {job&&<div className="report-selection" role="status"><strong>当前查看：{String(job.input.strategyTitle||job.input.symbol)}</strong><span>运行于 {new Date(job.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</span><small>回测区间 {String(job.input.start)} 至 {String(job.input.end)}</small></div>}
      <JobStatus job={job} messages={messages}/>{jobError&&<p role="alert">{jobError.message}</p>}
      {result?.type==='winrate'&&<>
        <ExecutionReport key={jobId} execution={result.execution}/>
        <ParameterGrid key={`optimization-${jobId}`} optimization={result.optimization}/>
        <Card className="panel"><h2>{result.name} · 理论触达胜率结果</h2><div className="notice">{job?.input.entryMode==='kdj'?'J 值卖出：盈利计成功，亏损或持平计失败；价格止损计失败。未结束交易不计入胜率。':<>胜率 = 成功次数 ÷（成功次数 + 失败次数）。触及买入价后开始统计；未结束交易不计入胜率。</>}</div><p>{result.period.first} — {result.period.last} · {result.metrics.tradingDays} 个交易日 · 每笔固定 10 万元，不计交易成本</p><div className="mini-metrics" style={{gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 120px),1fr))'}}>{[['胜率',result.metrics.winRatePct===null?'—':`${result.metrics.winRatePct}%`],['累计收益率',`${result.metrics.returnPct}%`],['累计盈亏',`${result.metrics.totalProfit.toLocaleString('zh-CN')} 元`],['成功',`${result.metrics.wins} 次`],['失败',`${result.metrics.losses} 次`],['未结束',`${result.metrics.openTrades} 次`]].map(([label,value])=><div key={label}><small>{label}</small><strong className={label==='胜率'?(result.metrics.winRatePct===null?'backtest-value-neutral':'backtest-value-win'):label==='累计收益率'?(result.metrics.returnPct>0?'backtest-value-gain':result.metrics.returnPct<0?'backtest-value-loss':'backtest-value-neutral'):undefined}>{value}</strong></div>)}</div>{result.metrics.closedTrades===0&&<p className="muted">还没有已结束的交易，暂时无法计算胜率。</p>}</Card>
        {job&&<BacktestEvidence job={job}/>}<Card className="panel"><h2>理论触达 · 每次交易结果</h2>{result.trades.length===0?<p className="muted">该区间没有满足买入条件且高于止损价的交易。</p>:<div className="table-scroll"><Table><thead><tr>{['买入日期','买入价','结束日期','触发价','结果','收益率','盈亏（元）','说明'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{result.trades.map((t,i)=><tr key={i}><td>{t.buyDate}</td><td>{t.buyPrice.toLocaleString('zh-CN',{maximumFractionDigits:4})}</td><td>{t.exitDate||'—'}</td><td>{t.exitPrice??'—'}</td><td>{{win:'成功',loss:'失败',open:'未结束'}[t.outcome]}</td><td>{t.returnPct}%</td><td>{t.profit.toLocaleString('zh-CN')}</td><td>{t.reason}</td></tr>)}</tbody></Table></div>}</Card>
        <Card className="panel"><p>已实现盈亏 {result.metrics.realizedProfit.toLocaleString('zh-CN')} 元 · 期末浮动盈亏 {result.metrics.unrealizedProfit.toLocaleString('zh-CN')} 元</p><details><summary>理论触达统计口径</summary><ul>{result.methodology.map(x=><li key={x}>{x}</li>)}</ul><p>数据来源：{result.source}</p></details></Card></>}
      {jobId&&!job&&!jobError&&<p role="status">正在读取回测报告…</p>}
      {!jobId&&<Card className="empty"><h2>三个价格，看清成功与失败</h2><p>填写买入价、卖出价、止损价，选择日期范围后开始回测。</p></Card>}

      </div></dialog>
    </div></div></main></div>;
}