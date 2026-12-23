import { Button, Card, Table } from './ui/controls';
import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {useAuth} from '../auth';
import {api} from '../research';
import '../pages/agent-insights.css';

type Metrics={
  days:number;generatedAt:string;
  tasks:{total:number;completed:number;failed:number;needsReview:number;cancelled:number;pending:number;successRate:number|null;p50Ms:number|null;p95Ms:number|null};
  models:{calls:number;failed:number;tokens:number|null;meteredCalls:number};
  tools:{calls:number;failed:number;cached:number};
  daily:{date:string;total:number;completed:number;failed:number}[];
  recent:{traceId:string|null;kind:string;status:string;durationMs:number|null;createdAt:string}[];
};
const shanghai=(value:string)=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const elapsed=(ms:number|null)=>ms==null?'—':`${ms.toLocaleString('zh-CN')} ms`;

export default function AgentMetrics(){
  const userId=useAuth().data!.user!.id;
  const [days,setDays]=useState(7);
  const query=useQuery({queryKey:['admin-agent-metrics',userId,days],retry:false,
    queryFn:()=>api<Metrics>(`/api/admin/agent-metrics?days=${days}`)});
  return <Card className="agent-metrics" aria-label="Agent 监控">
    <div className="agent-period">
      <div className="ranges" aria-label="统计范围">{[1,7,30].map(n=><Button key={n} aria-pressed={days===n} className={days===n?'active':''} onClick={()=>setDays(n)}>{n===1?'今天':`近 ${n} 天`}</Button>)}</div>
      <span className="muted">上海自然日{query.data&&` · 更新于 ${shanghai(query.data.generatedAt)}`}</span>
    </div>
    {query.isPending?<p role="status">正在加载监控数据…</p>:query.error?<p role="alert">监控加载失败：{query.error.message} <Button className="refresh" onClick={()=>void query.refetch()}>重试</Button></p>:<Report {...query.data}/>}
  </Card>;
}

function Report({tasks,models,tools,daily,recent}:Metrics){
  const peak=Math.max(1,...daily.map(day=>day.total));
  return <>
    <div className="agent-summary">
      <article>任务成功率<strong>{tasks.successRate==null?'—':`${tasks.successRate}%`}</strong>共 {tasks.total} · 完成 {tasks.completed} · 失败 {tasks.failed}</article>
      <article>P95 耗时<strong>{elapsed(tasks.p95Ms)}</strong>P50 {elapsed(tasks.p50Ms)}</article>
      <article>已计量 Token<strong>{models.tokens==null?'未知':models.tokens.toLocaleString('zh-CN')}</strong>已计量 {models.meteredCalls}/{models.calls} 次 · 模型失败 {models.failed}</article>
      <article>工具调用<strong>{tools.calls}</strong>缓存命中 {tools.cached} · 失败 {tools.failed}</article>
    </div>
    <div className="muted">待处理 {tasks.pending} · 待复核 {tasks.needsReview} · 已取消 {tasks.cancelled}</div>
    <h3>每日任务趋势</h3>
    {!tasks.total||!daily.length?<p className="muted">所选时段暂无任务</p>:<div className="agent-trend">
      <div><span>日期</span><span>总量</span><span>完成</span><span>失败</span></div>
      {daily.map(day=><div key={day.date}><time dateTime={day.date}>{day.date.slice(5)}</time><span><i style={{width:`${100*day.total/peak}%`}}/>{day.total}</span><span>{day.completed}</span><span>{day.failed}</span></div>)}
    </div>}
    <h3>最近任务追踪</h3>
    {recent.length?<div className="table-scroll"><Table><thead><tr><th>追踪 ID</th><th>类型</th><th>状态</th><th>耗时</th><th>创建时间（上海）</th></tr></thead>
      <tbody>{recent.map((row,i)=><tr key={row.traceId??i}><td><code>{row.traceId??'—'}</code></td><td>{row.kind}</td><td>{row.status}</td><td>{elapsed(row.durationMs)}</td><td>{shanghai(row.createdAt)}</td></tr>)}</tbody>
    </Table></div>:<p className="muted">暂无追踪记录</p>}
  </>;
}
