import { Button, Card } from '../components/ui/controls';
import {entryLabel,exitLabel} from '../strategy-labels';
import {useRef,useState} from 'react';
import {Link,useNavigate} from 'react-router-dom';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Header} from '../components/Header';
import StrategyEditor from '../components/StrategyEditor';
import {api} from '../research';
import type {Strategy} from '../strategies';
export default function StrategiesPage(){
  const [editing,setEditing]=useState<Strategy|'new'|null>(null);const [confirm,setConfirm]=useState<string|null>(null);const [busy,setBusy]=useState(false);const lock=useRef(false);const [error,setError]=useState('');const [notice,setNotice]=useState('');const navigate=useNavigate();const client=useQueryClient();
  const query=useQuery({queryKey:['strategies'],queryFn:()=>api<{strategies:Strategy[]}>('/api/strategies')});
  async function remove(id:string){if(lock.current)return;lock.current=true;setBusy(true);setError('');try{await api(`/api/strategies/${id}/delete`,{});if(editing&&editing!=='new'&&editing.id===id)setEditing(null);setConfirm(null);setNotice('策略已删除，已有回测记录保留。');await client.invalidateQueries({queryKey:['strategies']});void client.invalidateQueries({queryKey:['strategy',id]});}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
  return <div className="shell"><Header/><main className="knowledge-layout"><div className="intro"><div><div className="eyebrow">MY STRATEGIES</div><h1>我的策略</h1><Link className="text-button" to="/analysis?workspace=strategy">AI 策略版本与回测 ↗</Link><p>保存买入价、卖出价和止损价；每笔固定 10 万元、全仓，不计交易成本，回测胜率与收益率。</p></div><Button className="refresh" disabled={busy} onClick={()=>{setEditing('new');setNotice('');}}>新建价格策略</Button></div>
    {editing&&<Card className="panel"><h2>{editing==='new'?'新建交易策略':'编辑交易策略'}</h2><StrategyEditor key={editing==='new'?'new':editing.id} strategyId={editing==='new'?undefined:editing.id} draft={editing==='new'?{title:'',symbol:'',buyPrice:null,sellPrice:null,stopLoss:null,rationale:''}:editing} onCancel={()=>setEditing(null)} onSaved={()=>{setEditing(null);setNotice('策略已保存。');}}/></Card>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}{query.isPending&&<p role="status">正在读取策略…</p>}{query.error&&<p role="alert">{query.error.message} <Button className="refresh" onClick={()=>void query.refetch()}>重试</Button></p>}
    {query.data?.strategies.length===0&&<Card className="empty"><h2>暂无价格策略</h2><Link to="/analysis">去 AI 对话</Link></Card>}
    <div className="strategy-list">{query.data?.strategies.map(s=><article className="panel strategy-card" key={s.id} aria-label={s.title}><div className="panel-heading"><h2>{s.title}</h2><span className="badge">{s.symbol} · 日线</span></div><dl className="strategy-fields">{[['买入条件',entryLabel(s)],['卖出条件',exitLabel(s)],['止损价',`${s.stopLoss} 元`]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>{s.rationale&&<p className="strategy-rationale">{s.rationale}</p>}<p className="muted">{new Date(s.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} · {s.sourceJobId?'来自分析记录':'手动创建'}</p><div className="strategy-actions"><Button className="refresh" disabled={busy} onClick={()=>{setEditing(s);setConfirm(null);setNotice('');window.scrollTo({top:0,behavior:'smooth'});}}>编辑</Button><Button className="refresh" disabled={busy} onClick={()=>setConfirm(s.id)}>删除</Button><Button className="primary" disabled={busy} onClick={()=>navigate(`/backtest?strategyId=${s.id}`)}>去回测</Button></div>{confirm===s.id&&<div role="alert"><p>确认删除“{s.title}”？已有回测记录会保留。</p><Button className="refresh" disabled={busy} onClick={()=>void remove(s.id)}>{busy?'正在删除…':'确认删除'}</Button><Button className="refresh" disabled={busy} onClick={()=>setConfirm(null)}>取消删除</Button></div>}</article>)}</div>
  </main></div>;
}
