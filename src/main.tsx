import {RefreshCw,ArrowUpDown,ArrowUp,ArrowDown} from 'lucide-react';
import {useReactTable,getCoreRowModel,getSortedRowModel} from '@tanstack/react-table';
import {Button,Card,Table} from './components/ui/controls';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import BreadthChart, {type Candle} from './components/BreadthChart';
import IntradayBreadth, {useDailySnapshot} from './components/IntradayBreadth';

import './styles.css';
import './apple-theme.css';
import './account.css';
import './workspace.css';
import './analysis-layout.css';
import './knowledge.css';
import './strategies.css';
import './breadth.css';
import './experience.css';
import './backtest.css';
import './components/ui/design.css';
import './components/surfaces.css';
import './components/navigation.css';
import {BrowserRouter,Routes,Route,Navigate,useLocation} from 'react-router-dom';
import {Header} from './components/Header';
import {RequireAuth} from './auth';
const FeedbackPage=React.lazy(()=>import('./pages/FeedbackPage'));
const DailyPicksPage=React.lazy(()=>import('./pages/DailyPicksPage'));
const AuthPage=React.lazy(()=>import('./pages/AuthPage'));
const AccountPage=React.lazy(()=>import('./pages/AccountPage'));
const AdminPage=React.lazy(()=>import('./pages/AdminPage'));
const AnalysisPage=React.lazy(()=>import('./pages/AnalysisPage'));
const AiStrategyPage=React.lazy(()=>import('./pages/AiStrategyPage'));
const BacktestPage=React.lazy(()=>import('./pages/BacktestPage'));
const StrategiesPage=React.lazy(()=>import('./pages/StrategiesPage'));
const KnowledgePage=React.lazy(()=>import('./pages/KnowledgePage'));
const RuntimePage=React.lazy(()=>import('./pages/RuntimePage'));
const TaskPage=React.lazy(()=>import('./pages/RuntimePage').then(m=>({default:m.TaskPage})));

type Row = {date:string; sourceTime:string; up:number; down:number; total:number; covered:number;excluded:number;collectedAt:string};
type Payload = {records:Row[]; metadata?:{provider:'akshare';universeSize:number;start:string;end:string;source:string;sourceUrl:string;scope:string;methodology:string;historyNote:string;verification:{latestMatched:boolean;snapshotCompared:boolean;calendarMatched?:boolean;date?:string;snapshotUp?:number;snapshotDown?:number;upDifference?:number;downDifference?:number};collectedAt:string}};
const EMPTY_CANDLES:Candle[]=[];
const format = (n:number)=>n.toLocaleString('zh-CN');
const ranges=[['7','近 7 日'],['15','近 15 日'],['1m','最近一个月'],['3m','近三个月'],['6m','近六个月'],['12m','近一年']];
function monthsBefore(date:string, months:number){
  const [year,month,day]=date.split('-').map(Number);
  const first=new Date(Date.UTC(year,month-1-months,1));
  const lastDay=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  first.setUTCDate(Math.min(day,lastDay));
  return first.toISOString().slice(0,10);
}

function App(){
  const [range,setRange]=useState('1m');
  const [custom,setCustom]=useState<[string,string]|null>(null);
  const indexQuery=useQuery<{records:Candle[];metadata:{source:string}}>({queryKey:['csi-all-share'],queryFn:async()=>{
    const response=await fetch('/api/index/csi-all-share');
    if(!response.ok)throw new Error((await response.json()).error||'指数行情读取失败');
    return response.json();
  },refetchInterval:60_000,retry:1});
  const query=useQuery<Payload>({queryKey:['breadth-year'],queryFn:async()=>{
    const response=await fetch('/api/breadth/year');
    if(!response.ok)throw new Error((await response.json()).error || '服务暂时不可用');
    return response.json();
  },refetchInterval:60_000,retry:1});
  const history=query.data?.records ?? [];const meta=query.data?.metadata;
  const {point,refetch:refreshSnapshot}=useDailySnapshot();

  const snapshot=point && point.date>(history.at(-1)?.date??'') && point.up+point.down>0
    ? {...point,total:point.up+point.down,covered:point.sample,excluded:null} : null;
  const all=snapshot?[...history,snapshot]:history;
  const cutoff=range.endsWith('m')&&all.length?monthsBefore(all.at(-1)!.date,parseInt(range)):null;
  const records=custom?all.filter(row=>row.date>=custom[0]&&row.date<=custom[1]):cutoff?all.filter(row=>row.date>=cutoff):all.slice(-Number(range));const latest=records.at(-1);
  const rangeLabel=custom?'自定义时间':ranges.find(([value])=>value===range)?.[1];
  const partial=!custom&&!!(cutoff&&meta&&meta.start>cutoff);
  const ratio=latest?latest.up/latest.total*100:0;
  const daily = useReactTable({
    data: records,
    columns: React.useMemo(() => [
      ...['日期','上涨家数','下跌家数','涨跌合计','有效覆盖','剔除数量'].map((header,i)=>({header,accessorKey:['date','up','down','total','covered','excluded'][i]})),
      {header:'上涨占比',id:'ratio',accessorFn:(row:typeof records[number])=>row.up/row.total},
    ],[]),
    getCoreRowModel:getCoreRowModel(), getSortedRowModel:getSortedRowModel(),
    initialState:{sorting:[{id:'date',desc:true}]}, enableSortingRemoval:false,autoResetPageIndex:false,
  });
  const visibleSnapshot=snapshot && latest===snapshot?snapshot:null;

  return <div className="shell">
    <Header/>
    <main><div className="intro"><div><div className="eyebrow">沪深 A 股 · {rangeLabel}</div><h1>市场广度</h1><p>盘中每分钟刷新 · 收盘后以正式日线为准</p></div><Button className="refresh" disabled={query.isFetching} onClick={()=>{void query.refetch();void indexQuery.refetch();void refreshSnapshot();}}>{query.isFetching?'读取中…':<> <RefreshCw size={15} aria-hidden/>刷新已采集数据</>}</Button></div>

      <IntradayBreadth/>
      <div className="status"><span className="status-dot"/>{latest?`${records[0].date} — ${latest.date}`:'等待数据'}<span className="divider">/</span>{records.length} 个交易日<span className="badge">历史仅 AKShare 数据</span></div>
      {partial&&<div className="notice coverage" role="status">{rangeLabel}数据尚未覆盖完整区间：目前已采集 {all[0].date} 至 {all.at(-1)!.date}，仅展示已有交易日，不补零。</div>}
      {meta&&<div className="notice coverage">当前沪深股票池 {format(meta.universeSize)} 只的历史回溯统计。每日有效覆盖及剔除数量见明细；不含北交所、已退市股票及无法可靠判断的记录，不等同于官方全市场家数。</div>}
      {query.isError&&<div className="notice error" role="alert">读取失败：{query.error.message}<Button onClick={()=>{void query.refetch();void indexQuery.refetch();}}>重试</Button></div>}
      {query.isPending?<div className="empty">正在读取历史统计…</div>:!latest?<div className="empty"><h2>暂无通过校验的历史数据</h2><p>未采集、未通过校验或只含测试样本的数据不会用于绘制市场走势。</p></div>:<>
        {visibleSnapshot&&<p className="linked-range">{visibleSnapshot.date} · {visibleSnapshot.label} {visibleSnapshot.time}（北京时间） · 恢恢量化，剔除 ST、仅计有成交股票，正式日线到达后替换。</p>}
        <Card className="cards" aria-label="最新交易日统计">{[
          {label:'上涨家数',value:format(latest.up),kind:'up',hint:latest.date,icon:'↗'},
          {label:'下跌家数',value:format(latest.down),kind:'down',hint:latest.date,icon:'↘'},
          {label:'涨跌合计',value:format(latest.total),kind:'flat',hint:'上涨 + 下跌，不含平盘',icon:'Σ'},
          {label:'上涨占比',value:ratio.toFixed(1),kind:'ratio',hint:'上涨 ÷ 涨跌合计',icon:'◔'}
        ].map(card=><article className={`card ${card.kind}`} key={card.kind}><div className="card-title">{card.label}<span>{card.icon}</span></div><div className="metric">{card.value}<small>{card.kind==='ratio'?'%':'家'}</small></div><div className="card-hint">{card.hint}</div></article>)}</Card>
        <Card className="panel"><div className="panel-heading breadth-heading"><div><h2>每日涨跌家数走势</h2><p>沪深 A 股 · 当前展示 {records.length} 个交易日 · 非交易日不补零</p></div><div className="ranges" aria-label="记录范围">{ranges.map(([value,label])=><Button key={value} aria-pressed={!custom&&range===value} className={!custom&&range===value?'active':''} onClick={()=>{setRange(value);setCustom(null);}}>{label}</Button>)}</div></div><p className="linked-range">同步时间：{records[0].date} — {latest.date} · 拖动底部滑块两端调整区间，拖动选中区域平移</p>
          {indexQuery.isError&&<div className="notice error" role="alert">{indexQuery.error.message}<Button onClick={()=>indexQuery.refetch()}>重试指数行情</Button></div>}
          {visibleSnapshot&&<p className="linked-range">末点：{visibleSnapshot.label} {visibleSnapshot.time} · 与历史日线口径不同</p>}
          {indexQuery.isPending&&<p role="status">正在读取中证全指行情…</p>}
          <BreadthChart records={all} candles={indexQuery.data?.records??EMPTY_CANDLES} start={records[0].date} end={latest.date} onRange={(start,end)=>setCustom([start,end])}/>
          {indexQuery.data&&<p className="linked-range">指数来源：{indexQuery.data.metadata.source} · 日 K 线 · 红涨绿跌</p>}</Card>
        {meta?.verification.snapshotCompared&&<div className="notice coverage">最新日对照（{meta.verification.date}）：AKShare / 乐咕乐股快照上涨 {format(meta.verification.snapshotUp!)}、下跌 {format(meta.verification.snapshotDown!)} 家。{meta.verification.latestMatched?'本次日线汇总与快照一致。':`本次日线汇总差异：上涨 ${meta.verification.upDifference}、下跌 ${meta.verification.downDifference} 家；保留差异，不用快照覆盖历史统计。`}{meta.verification.calendarMatched?'交易日期集合已核对。':''}</div>}
        <Card className="panel details"><div className="panel-heading"><div><h2>每日数据明细</h2><p>有效覆盖包含平盘；剔除项包括除权日、停牌、无参考价和缺失数据</p></div><span className="badge">{records.length} 条记录</span></div><div className="table-scroll"><Table><thead><tr>{daily.getFlatHeaders().map(({column})=>{
          const order=column.getIsSorted();
          const Icon=order==='desc'?ArrowDown:order==='asc'?ArrowUp:ArrowUpDown;
          return <th key={column.id} aria-sort={order==='desc'?'descending':order?'ascending':'none'}><Button type="button" style={{background:'transparent',color:'inherit',boxShadow:'none',border:0,padding:'0 4px'}} onClick={column.getToggleSortingHandler()}>{String(column.columnDef.header)}<Icon size={14} aria-hidden/></Button></th>;
        })}</tr></thead><tbody>{daily.getRowModel().rows.map(({original:row})=><tr key={row.date}><td>{row.date}{row===snapshot&&` · ${snapshot.label}`}</td><td className="up-text">{format(row.up)}</td><td className="down-text">{format(row.down)}</td><td>{format(row.total)}</td><td>{format(row.covered)}</td><td>{row.excluded===null?'—':format(row.excluded)}</td><td>{(row.up/row.total*100).toFixed(1)}%</td></tr>)}</tbody></Table></div></Card>
      </>}
      <details className="source"><summary className="cursor-pointer py-3 font-medium">数据来源与统计口径</summary><p>{meta?.scope}</p><p>{meta?.methodology}</p><p>{meta?.historyNote}</p><p>历史数据来源：{meta?<a href={meta.sourceUrl} target="_blank" rel="noreferrer">{meta.source} ↗</a>:'等待导入'}{meta&&` · 导入时间 ${new Date(meta.collectedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}（北京时间）`}</p><p>刷新会读取已导入日线及当日分时快照。快照失效后仅展示已采集的日线。</p></details>
    </main><footer><span>复盘啦 · 用数据记录市场</span><span>DAILY BREADTH / V0.2</span></footer>
  </div>;
}
function ChatEntry(){
  const {search}=useLocation();
  const q=new URLSearchParams(search);
  return q.get('workspace')==='strategy' ? <AiStrategyPage/> : <AnalysisPage/>;
}
function LegacyStrategy(){
  const {search,state}=useLocation();
  const q=new URLSearchParams(search);
  if(q.has('version')||q.has('job')||state)q.set('workspace','strategy');
  else q.set('strategy','1');
  return <Navigate replace state={state} to={'/analysis?'+q.toString()}/>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><QueryClientProvider client={new QueryClient()}><BrowserRouter><React.Suspense fallback={<div className="empty">正在打开研究页面…</div>}><Routes><Route path="/" element={<App/>}/><Route path="/daily-picks" element={<RequireAuth><DailyPicksPage/></RequireAuth>}/><Route path="/strategies" element={<RequireAuth><StrategiesPage/></RequireAuth>}/><Route path="/knowledge" element={<RequireAuth><KnowledgePage/></RequireAuth>}/><Route path="/operations" element={<RequireAuth><RuntimePage/></RequireAuth>}/><Route path="/task/:id" element={<RequireAuth><TaskPage/></RequireAuth>}/><Route path="/analysis" element={<RequireAuth><ChatEntry/></RequireAuth>}/><Route path="/ai-strategies" element={<LegacyStrategy/>}/><Route path="/backtest" element={<RequireAuth><BacktestPage/></RequireAuth>}/><Route path="/login" element={<AuthPage key="login"/>}/><Route path="/register" element={<AuthPage key="register" register/>}/><Route path="/feedback" element={<RequireAuth><FeedbackPage/></RequireAuth>}/><Route path="/account" element={<RequireAuth><AccountPage/></RequireAuth>}/><Route path="/admin" element={<RequireAuth><AdminPage/></RequireAuth>}/><Route path="*" element={<div className="shell"><Header/><div className="empty">页面不存在</div></div>}/></Routes></React.Suspense></BrowserRouter></QueryClientProvider></React.StrictMode>);