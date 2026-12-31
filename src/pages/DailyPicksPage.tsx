import { Button, Card, NativeSelect, Table } from '../components/ui/controls';
import {Fragment, lazy, Suspense, useLayoutEffect, useRef, useMemo, useState, type ReactNode} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Header} from '../components/Header';
import {useAuth} from '../auth';
import {api} from '../research';
import './daily-picks.css';

const DailyPickChart = lazy(()=>import('../components/DailyPickChart'));
const strategies = {trend:'主升浪', range:'震荡低吸', pullback:'突破回踩', engulf:'小阳反包'};
const five = {pullback:'大阳线回踩到位', kline:'反包/母子线次数', engulf_flow:'反包+主力净流入', kdj:'KDJ横盘超卖金叉', trend:'强趋势股'};
const direction = (strategy:Strategy) => strategy==='trend'?'追涨':'低吸';
const modes = {manual:'手动', '1430':'尾盘', close:'收盘', now:'实时'};
const horizons = [1,3,5,10,20];
type Strategy = keyof typeof strategies | keyof typeof five;
type Tab = 'all' | Strategy | 'joint';
type Summary = {
  version?:number; flowSource?:string; id:string; date:string; at:string; mode:keyof typeof modes;
  total:number; valid:number; count:number; warnings:string[];
};
type PickRow = {
  code:string; name:string; quoteAt?:string; strategy:Strategy; version:string; price:number; changePct?:number|null; amount:number;
  sortKey?:number[]; compositeScore?:number; reason?:string; score:number; tradeScore:number|null; stop:number|null; target:number|null; rr:number|null;
  reasons:string[]; streak:number; times20:number; returns:Record<string,number|null>; exitPct:number|null;
};
type Stat = {strategy:Strategy; n:number; winRate:number|null; payoff:number|null; expectancy:number|null};
type Board = {runs:Summary[]; run:Summary|null; items:PickRow[]; stats:Stat[]; busy:boolean; notice?:string};
type SortKey = 'compositeScore'|'reason'|'code'|'strategy'|'score'|'tradeScore'|'price'|'changePct'|'amount'|'stop'|'target'|'rr'|'streak'|'times20'|'t1'|'t3'|'t5'|'t10'|'t20'|'exitPct';
type Sort = {key:SortKey; dir:'asc'|'desc'};
type Column = {
  key:SortKey; label:string; value:(row:PickRow)=>number|string|null;
  render:(row:PickRow, rows:PickRow[], selected:boolean, select:(code:string)=>void)=>ReactNode; sortable?:boolean;
  tone?:(row:PickRow)=>string;
};
const endpoint = '/api/daily-picks';
const zone = 'Asia/Shanghai';
const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:zone,timeStyle:'medium',hour12:false});
const batch = (run:Summary) => `${run.date} ${clock.format(new Date(run.at))} · ${modes[run.mode]}`;
const num = (n:number|null|undefined) => n == null ? '—' : n.toFixed(2);
const pct = (n:number|null|undefined) => n == null ? '—' : `${num(n)}%`;
const amount = (n:number) => n >= 1e8 ? `${num(n/1e8)} 亿` : `${num(n/1e4)} 万`;
const deltaTone = (n:number|null|undefined) => (n ?? 0)>0 ? 'dp-up' : (n ?? 0)<0 ? 'dp-down' : '';
const strategyLabel = (row:PickRow) => row.compositeScore!=null
  ? five[row.strategy as keyof typeof five] : row.version === 'engulf-yesterday-1.0' ? '反包昨日' : strategies[row.strategy as keyof typeof strategies];
const returnValue = (day:number) => (row:PickRow) => row.returns[day] ?? null;
const stockColumns:Column[] = [
  {key:'code', label:'股票', value:row=>row.code, render:(row,_,selected,select)=>
    <button type="button" className="dp-stock" aria-label={`查看${row.name} ${row.code} 日 K 线`}
      aria-pressed={selected} onClick={()=>select(row.code)}>
      <strong>{row.name}</strong><small>{row.code}</small>
    </button>},
  {key:'price', label:'参考价', value:row=>row.price, render:row=>num(row.price)},
  {key:'changePct', label:'今日涨跌幅', value:row=>row.changePct ?? null,
    render:row=>((row.changePct ?? 0)>0 ? '+' : '') + pct(row.changePct), tone:row=>deltaTone(row.changePct)},
  {key:'amount', label:'成交额', value:row=>row.amount, render:row=>`${amount(row.amount)}元`},
];
const strategyColumn:Column = {key:'strategy', label:'策略', value:row=>strategyLabel(row), render:(row,rows)=>rows.length>1
    ? <span className="dp-badge">{rows.length} 策略共振</span> : strategyLabel(row), sortable:false};
const tradeColumns:Column[] = [
  {key:'tradeScore', label:'交易分', value:row=>row.tradeScore, render:row=>row.tradeScore ?? '—'},
  {key:'stop', label:'止损', value:row=>row.stop, render:row=>num(row.stop)},
  {key:'target', label:'目标', value:row=>row.target, render:row=>num(row.target)},
  {key:'rr', label:'RR', value:row=>row.rr, render:row=>num(row.rr)},
  {key:'streak', label:'连续', value:row=>row.streak, render:row=>String(row.streak)},
  {key:'times20', label:'近20日', value:row=>row.times20, render:row=>String(row.times20)},
  ...horizons.map((day):Column=>({key:`t${day}` as SortKey, label:`T+${day}`, value:returnValue(day),
    render:row=>pct(row.returns[day]), tone:row=>deltaTone(row.returns[day])})),
  {key:'exitPct', label:'模拟退出', value:row=>row.exitPct, render:row=>pct(row.exitPct), tone:row=>deltaTone(row.exitPct)},
];
const legacyColumns:Column[] = [
  ...stockColumns,
  strategyColumn,
  {key:'score', label:'评分', value:row=>row.score, render:row=>String(row.score)},
  ...tradeColumns,
];
function metric({strategy,score}:PickRow) {
  switch (strategy) {
    case 'pullback': return `回踩 ${score}/100 分`;
    case 'kline': return `宽松反包 ${score} 次`;
    case 'engulf_flow': return `主力净流入 ${num(score)} 亿元`;
    case 'kdj': return score===1 ? '横盘' : '下跌';
    case 'trend': return `趋势 ${score}/13 分`;
    default: return '—';
  }
}

function compareStrategy(a:PickRow,b:PickRow) {
  const left = a.sortKey ?? [a.score], right = b.sortKey ?? [b.score];
  for (let i=0;i<Math.min(left.length,right.length);i++) {
    if (left[i]!==right[i]) return left[i]-right[i];
  }
  return left.length-right.length;
}

const fiveColumns = (single:boolean):Column[] => [
  ...stockColumns,
  {key:'compositeScore',label:'综合分',value:row=>row.compositeScore ?? null,render:row=>row.compositeScore ?? '—'},
  {...strategyColumn, render:(_,rows)=><div className="dp-matches">
    {rows.length>1 && <span className="dp-badge">{rows.length} 策略共振</span>}
    {rows.map(row=><span key={row.strategy}>{direction(row.strategy)} · {strategyLabel(row)}</span>)}
  </div>},
  {key:'score', label:'策略指标', sortable:single, value:row=>row.score,
    render:(_,rows)=><div className="dp-matches">{rows.map(row=><span key={row.strategy}>{metric(row)}</span>)}</div>},
  {key:'reason', label:'入选理由', sortable:false, value:row=>row.reason ?? null,
    render:(_,rows)=><div className="dp-reasons">{rows.map(row=><span key={row.strategy}>{row.reason || '暂无说明'}</span>)}</div>},
  ...tradeColumns,
];
const columnByKey = new Map(fiveColumns(true).map(column=>[column.key,column]));
function compareRows(a:PickRow, b:PickRow, sort:Sort) {
  const get = (row:PickRow) => columnByKey.get(sort.key)!.value(row);
  const left = get(a), right = get(b);
  if (left == null && right == null) return a.code.localeCompare(b.code);
  if (left == null) return 1;
  if (right == null) return -1;
  const result = sort.key==='score' && a.compositeScore!=null ? compareStrategy(a,b)
    : typeof left === 'string' || typeof right === 'string'
    ? String(left).localeCompare(String(right),'zh-CN') : left-right;
  if (!result && sort.key==='compositeScore' && a.amount!==b.amount) return b.amount-a.amount;
  return (result || a.code.localeCompare(b.code) || a.strategy.localeCompare(b.strategy)) * (sort.dir==='asc'?1:-1);
}

function Signals({row}:{row:PickRow}) {
  const {price, stop, target, returns} = row;
  const risk = stop != null && price > 0 ? (price-stop)/price*100 : null;
  const room = target != null && price > 0 ? (target-price)/price*100 : null;
  return <div className="dp-signal">
    <div className="dp-line">
      <strong>{strategyLabel(row)} · {row.compositeScore!=null ? metric(row) : `${row.score} 分`}</strong>
      {row.compositeScore!=null && <span>{direction(row.strategy)}</span>}
      <span>交易分 {row.tradeScore ?? '—'}</span>
      <span>连续 {row.streak} 日 · 近20日 {row.times20} 次</span>
    </div>
    {row.reason && <p>{row.reason}</p>}
    <div className="dp-levels">
      <span>结构止损 <b>{num(stop)}</b>风险 {pct(risk)}</span>
      <span>目标 <b>{num(target)}</b>空间 {pct(room)}</span>
      <span>盈亏比 RR <b>{num(row.rr)}</b>模拟退出 {pct(row.exitPct)}</span>
    </div>
    <div className="dp-returns">{horizons.map(day=><span key={day}>T+{day}
      <b className={(returns[day] ?? 0)>0?'dp-up':(returns[day] ?? 0)<0?'dp-down':''}>{pct(returns[day])}</b>
    </span>)}</div>
    {!row.reason && <details><summary>入选理由 · {row.version}</summary>{row.reasons.join('；') || '暂无说明'}</details>}
  </div>;
}

function Candidates({items,run}:{items:PickRow[];run?:Summary}) {
  const current = !run || run.version===2;
  const tabs = {all:'综合', ...(current ? five : strategies), joint:'共振'};
  const [tab,setTab] = useState<Tab>('all');
  const single = tab!=='all' && tab!=='joint';
  const columns = current ? fiveColumns(single) : legacyColumns;
  const [sort,setSort] = useState<Sort>({key:current?'compositeScore':'amount',dir:'desc'});
  const [expanded,setExpanded] = useState<Set<string>>(()=>new Set());
  const groups = useMemo(()=>{
    const grouped = new Map<string,PickRow[]>();
    for (const row of items) {
      const rows = grouped.get(row.code) ?? [];
      rows.push(row);
      grouped.set(row.code,rows);
    }
    return Array.from(grouped.values(),rows=>rows.sort((a,b)=>b.score-a.score));
  },[items]);
  const visible = groups.map(rows=>tab==='all' ? rows : tab==='joint'
    ? (rows.length>1 ? rows : []) : rows.filter(row=>row.strategy===tab))
    .filter(rows=>rows.length).sort(([a],[b])=>compareRows(a,b,sort));
  const [code,setCode] = useState<string|null>(null);
  const selected = visible.find(rows=>rows[0].code===code)?.[0];
  const results = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if (!code || !results.current) return;
    results.current.querySelector('.dp-stock[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
    results.current.scrollIntoView({block:'start'});
  },[code]);
  const selectTab = (next:Tab) => {
    setCode(null);
    setTab(next);
    if (current) setSort({key:next==='all'||next==='joint'?'compositeScore':'score',dir:'desc'});
  };
  const toggleSort = (key:SortKey) => setSort(prev=>prev.key===key
    ? {key,dir:prev.dir==='desc'?'asc':'desc'}
    : {key,dir:key==='code'||key==='strategy'?'asc':'desc'});
  const toggleDetail = (code:string) => setExpanded(prev=>{
    const next = new Set(prev);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  });
  return <Card>
    <div className="dp-toolbar">
      <div className="dp-tabs" role="group" aria-label="策略筛选">
        {Object.entries(tabs).map(([key,label])=><Button key={key} aria-pressed={key===tab} onClick={()=>selectTab(key as Tab)}>{label}</Button>)}
      </div>
      <div className="dp-line"><span>{visible.length} 只</span><span className="dp-hint">{current && single?'默认按该策略的指标优先级排序':current?'每命中一项加 20 分，满分 100 分 · 默认按综合分降序，同分按成交额降序':'点击表头按指标排序 · 默认成交额从高到低'}</span></div>
    </div>
    {!!items.length && !visible.length && <div className="dp-panel dp-empty">当前筛选暂无匹配股票</div>}
    {run && !!visible.length && <div ref={results} className={selected?'dp-results has-chart':'dp-results'}>
      {selected && <section className="dp-chart-panel" aria-labelledby="dp-chart-title">
        <div className="dp-chart-header">
          <h2 id="dp-chart-title">{selected.name} {selected.code} · 日 K 线</h2>
          <Button type="button" onClick={()=>setCode(null)}>关闭</Button>
        </div>
        <p>选股批次 {batch(run)}
          {clock.format(new Date(run.at))<'15:00:00' && ' · 盘中快照的最后一根 K 线可能未收盘'}
        </p>
        <Suspense fallback={<p>正在加载日 K 线…</p>}>
          <DailyPickChart id={run.id} code={selected.code}/>
        </Suspense>
      </section>}
      <div className="dp-table-wrap"><Table className="dp-table">
      <thead><tr>{columns.map(column=><th key={column.key}
        aria-sort={column.sortable===false?'none':sort.key===column.key?(sort.dir==='asc'?'ascending':'descending'):'none'}>
        {column.sortable===false ? <span>{column.label}</span> : <Button type="button"
          className={sort.key===column.key?'is-sorted':''} aria-label={`按${column.label}排序`}
          onClick={()=>toggleSort(column.key)}>{column.label}
          <span aria-hidden="true" className="dp-sort-mark">{sort.key===column.key?(sort.dir==='asc'?' ↑':' ↓'):''}</span>
        </Button>}
      </th>)}<th><span className="dp-sr-only">操作</span></th></tr></thead>
      <tbody>{visible.map(rows=>{
        const first = rows[0];
        const open = expanded.has(first.code);
        return <Fragment key={first.code}>
          <tr className="dp-pick-row">{columns.map(column=><td key={column.key} className={column.tone?.(first) ?? ''}>
            {column.render(first,rows,code===first.code,setCode)}
          </td>)}<td><Button type="button" aria-expanded={open} aria-label={`${open?'收起':'展开'}${first.name}详情`}
            onClick={()=>toggleDetail(first.code)}>{open?'收起':'详情'}</Button></td></tr>
          {open && <tr className="dp-detail-row"><td colSpan={columns.length+1}><div className="dp-detail">
            <p>{first.quoteAt ? clock.format(new Date(first.quoteAt)) : '报价时间未知'} · 模拟参考价 {num(first.price)} 元 · 成交额 {amount(first.amount)}元</p>
            {rows.map(row=><Signals key={row.strategy} row={row}/>)}
          </div></td></tr>}
        </Fragment>;
      })}</tbody>
    </Table></div></div>}
  </Card>;
}

export default function DailyPicksPage() {
  const admin = useAuth().data?.user?.role==='admin';
  const client = useQueryClient();
  const [id,setId] = useState('');
  const query = useQuery({
    queryKey:['daily-picks',id],
    queryFn:()=>api<Board>(endpoint+(id?'?id='+encodeURIComponent(id):'')),
    refetchInterval:q=>q.state.data?.busy ? 2500 : id ? false : 60_000,
    retry:1,
  });
  const scan = useMutation({
    mutationFn:()=>api(endpoint+'/scan',{}),
    onSuccess:()=>setId(''),
    onSettled:()=>client.invalidateQueries({queryKey:['daily-picks']}),
  });
  const fetchNow = useMutation({
    mutationFn:()=>api(endpoint+'/now',{}),
    onSuccess:()=>setId(''),
    onSettled:()=>client.invalidateQueries({queryKey:['daily-picks']}),
  });
  const {data,error} = query;
  const run = data?.run;
  const busy = scan.isPending || fetchNow.isPending || !!data?.busy;
  const runningMode = fetchNow.isPending ? 'now' : scan.isPending ? 'scan' : null;
  const today = new Date().toLocaleDateString('sv-SE',{timeZone:zone});
  return <div className="shell"><Header/><main className="dp-board">
    <div className="dp-toolbar">
      <div><h1>每日选股</h1><p>沪深 A 股 · 北京时间 · 仅供研究，不下单</p></div>
      <div className="dp-actions">
        <label className="batch-picker">历史批次<NativeSelect aria-label="历史批次" value={id} onChange={e=>setId(e.target.value)} disabled={busy}>
          <option value="">最新批次</option>
          {data?.runs.map(r=><option key={r.id} value={r.id}>{batch(r)}</option>)}
          {id && !data?.runs.some(r=>r.id===id) && <option value={id}>历史批次</option>}
        </NativeSelect></label>
        <Button className="dp-now" disabled={busy || !data} onClick={()=>fetchNow.mutate()}>立即选股</Button>
        {admin && <Button disabled={busy || !data} onClick={()=>scan.mutate()}>手动扫描</Button>}
      </div>
    </div>
    <p>盘中立即选股一次运行五项策略，交易日 15:15 自动扫描。</p>
    <p>新批次剔除科创板、北交所、ST 和退市股票，成交额至少 3 亿元，总市值至少 10 亿元。历史批次保留原筛选结果。</p>
    {busy && <p role="status" className={runningMode==='now'?'dp-now-status':''}>{runningMode==='now'
      ? '正在按当前价格运行五项策略，完成后自动更新…'
      : runningMode==='scan' ? '扫描中，完成后自动更新…' : '处理中，完成后自动更新…'}</p>}
    {data?.notice && <p className="dp-note" role="status">{data.notice}</p>}
    {scan.error && <p role="alert">扫描请求失败：{scan.error.message}</p>}
    {fetchNow.error && <p role="alert">实时选股失败：{/运行中|已有任务/.test(fetchNow.error.message) ? '已有任务运行中，请稍后重试' : fetchNow.error.message} <Button className="dp-now" onClick={()=>fetchNow.mutate()}>重试</Button></p>}
    {error && <p role="alert">更新失败，{data?'保留上次结果。':''}{error.message} <Button onClick={()=>void query.refetch()}>重试</Button></p>}
    {query.isPending && <div className="dp-panel dp-empty" role="status">正在读取批次…</div>}
    {data && !run && <div className="dp-panel dp-empty">暂无扫描记录，等待下一次扫描。</div>}
    {data && !run && <Candidates items={[]}/>}
    {data && run && <>
      <Card className="dp-panel dp-meta">
        <div className="dp-line"><strong>{batch(run)}</strong><span>有效 {run.valid} / {run.total}</span><span>入选信号 {run.count}</span>
        {run.version===2 && <span>反包+主力净流入 · 资金来源 {run.flowSource || '未知'}</span>}
        {run.date!==today && <span className="dp-note">非今日数据 · 交易日 {run.date}</span>}</div>
        {run.version===2 && run.warnings.length>0 && <details>
          <summary>行情与数据源提示（{run.warnings.length}）</summary>
          <ul className="dp-warnings">{run.warnings.map((warning,i)=><li key={i}>{warning}</li>)}</ul>
        </details>}
      </Card>
      {!data.items.length && <div className="dp-panel dp-empty">本批次无股票入选</div>}
      <Candidates key={run.id} run={run} items={data.items}/>
    </>}
  </main></div>;
}
