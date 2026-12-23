import { Button, Card, Table } from './ui/controls';
import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {api} from '../research';
import '../pages/agent-insights.css';

type Metric = number | null;
type Usage = {tokens:Metric; costMicros:Metric};
type Trace = Usage & {traceId:string; status:string; durationMs:Metric; steps:{kind:string; name:string; status:string}[]};
type Report = Usage & {
  tasks:number; successRate:Metric; p50Ms:Metric; p95Ms:Metric; settled:number;
  rated:number; usefulRate:Metric; toolRated:number; toolApprovalRate:Metric;
  models:(Usage & {name:string; calls:number; failed:number})[];
  users:(Usage & {name:string; tasks:number})[];
  tools:{name:string; calls:number; failed:number; cached:number}[];
  recent:Trace[];
};
const labels = {models:'按模型', users:'按用户', tools:'按工具'};
const count = (n:Metric) => n?.toLocaleString('zh-CN') ?? '—';
const rate = (n:Metric) => n == null ? '—' : `${count(n)}%`;
const cost = (n:Metric) => n == null ? '—' : `¥${(n/1e6).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6})}`;
const time = (n:Metric) => n == null ? '—' : n < 1000 ? `${count(n)} ms` : `${count(n/1000)} 秒`;
const states:Record<string,string> = {succeeded:'成功',completed:'已完成',failed:'失败',running:'运行中',queued:'排队中',cancelled:'已取消',needs_review:'待复核',pending:'等待中',cached:'命中缓存'};

function Breakdown({data}:{data:Report}) {
  const [tab,setTab] = useState<keyof typeof labels>('models');
  const headings = {models:['模型','调用','失败','Token','结算费用'],users:['用户代号','任务','Token','结算费用'],tools:['工具','调用','失败','缓存命中']};
  const rows = tab==='models' ? data.models.map(m=>[m.name,count(m.calls),count(m.failed),count(m.tokens),cost(m.costMicros)])
    : tab==='users' ? data.users.map(u=>[u.name,count(u.tasks),count(u.tokens),cost(u.costMicros)])
    : data.tools.map(t=>[t.name,count(t.calls),count(t.failed),count(t.cached)]);
  return <Card className="effect-box">
    <div className="agent-period"><h3>使用明细</h3><div role="group" aria-label="统计维度">
      {(Object.keys(labels) as (keyof typeof labels)[]).map(k=><Button key={k} aria-pressed={tab===k} onClick={()=>setTab(k)}>{labels[k]}</Button>)}
    </div></div>
    {rows.length ? <div className="effect-scroll"><Table aria-label={labels[tab]}>
      <thead><tr>{headings[tab].map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j}>{v ?? '—'}</td>)}</tr>)}</tbody>
    </Table></div> : <p className="muted">暂无{headings[tab][0]}记录</p>}
  </Card>;
}

function Traces({items}:{items:Trace[]}) {
  return <Card className="effect-box"><h3>最近任务</h3>
    <p className="muted">展开追踪编号，查看执行步骤</p>
    {!items.length && <p>暂无追踪记录</p>}
    {items.map(t=><details key={t.traceId}>
      <summary><code>{t.traceId}</code><span>{states[t.status] ?? t.status} · {time(t.durationMs)}</span></summary>
      <div className="effect-path">Token：{count(t.tokens)}　结算费用：{cost(t.costMicros)}
        {t.steps.length ? <ol>{t.steps.map((s,i)=><li key={i}>{s.kind} · {s.name}　{states[s.status] ?? s.status}</li>)}</ol> : <p>暂无执行步骤</p>}
      </div>
    </details>)}
  </Card>;
}

export function Effectiveness({userId}:{userId:string}) {
  const [days,setDays] = useState(7);
  const {data:d,isPending,isFetching,error,refetch} = useQuery({
    queryKey:['agent-effectiveness',userId,days],
    queryFn:()=>api<Report>(`/api/admin/agent-effectiveness?days=${days}`),retry:false,
  });
  const metrics = d && [
    ['研究任务',count(d.tasks),`成功率 ${rate(d.successRate)}`],
    ['响应耗时 · P50',time(d.p50Ms),`P95 ${time(d.p95Ms)}`],
    ['已结算费用',cost(d.costMicros),`结算覆盖 ${count(d.settled)} / ${count(d.tasks)} 个任务`],
    ['Token 用量',count(d.tokens),'仅统计已上报用量'],
    ['回答有帮助率',rate(d.usefulRate),`已评价 ${count(d.rated)} 个任务`],
    ['工具认可率',rate(d.toolApprovalRate),`${count(d.toolRated)} 条主观评价，非准确率`],
  ];
  return <Card className="agent-metrics effectiveness" aria-label="研究效果">
    <div className="agent-period"><div><h1>研究效果</h1><span className="muted">仅统计股票分析任务 · 上海时间</span></div>
      <div role="group" aria-label="统计周期">{[1,7,30].map(n=><Button key={n} aria-pressed={days===n} onClick={()=>setDays(n)}>近 {n} 天</Button>)}</div>
    </div>
    {isPending && <p role="status">正在加载研究效果…</p>}
    {error && <p role="alert">研究效果加载失败。<Button disabled={isFetching} onClick={()=>void refetch()}>重试</Button></p>}
    {!error && d && (d.tasks===0 ? <p className="effect-box" role="status">所选时段暂无研究任务，可切换统计周期查看。</p> : <>
      <div className="agent-summary">{metrics?.map(([label,value,note])=><article key={label}>{label}<strong>{value}</strong>{note}</article>)}</div>
      <div className="effect-columns"><Breakdown data={d}/><Traces key={days} items={d.recent}/></div>
      <span className="muted">费用仅计已结算的人民币金额。— 表示未上报或无可用样本，不代表零。</span>
    </>)}
  </Card>;
}
