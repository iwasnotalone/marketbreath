import { Button, Card, NativeSelect, Table } from '../components/ui/controls';
import {Fragment, useMemo, useState, type ReactNode} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Header} from '../components/Header';
import {useAuth} from '../auth';
import {api} from '../research';
import './daily-picks.css';

const strategies = {trend:'主升浪', range:'震荡低吸', pullback:'突破回踩', engulf:'小阳反包'};
const tabs = {all:'综合', ...strategies, joint:'共振'};
const modes = {manual:'手动', '1430':'尾盘', close:'收盘', now:'实时'};
const horizons = [1,3,5,10,20];
type Strategy = keyof typeof strategies;
type Tab = keyof typeof tabs;
type Summary = {
  id:string; date:string; at:string; mode:keyof typeof modes;
  total:number; valid:number; count:number; warnings:string[];
};
type PickRow = {
  code:string; name:string; quoteAt?:string; strategy:Strategy; version:string; price:number; amount:number;
  score:number; tradeScore:number|null; stop:number|null; target:number|null; rr:number|null;
  reasons:string[]; streak:number; times20:number; returns:Record<string,number|null>; exitPct:number|null;
};
type Stat = {strategy:Strategy; n:number; winRate:number|null; payoff:number|null; expectancy:number|null};
type Board = {runs:Summary[]; run:Summary|null; items:PickRow[]; stats:Stat[]; busy:boolean; notice?:string};
type SortKey = 'code'|'strategy'|'score'|'tradeScore'|'price'|'amount'|'stop'|'target'|'rr'|'streak'|'times20'|'t1'|'t3'|'t5'|'t10'|'t20'|'exitPct';
type Sort = {key:SortKey; dir:'asc'|'desc'};
type Column = {
  key:SortKey; label:string; value:(row:PickRow)=>number|string|null;
  render:(row:PickRow, rows:PickRow[])=>ReactNode; sortable?:boolean;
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
const strategyLabel = (row:PickRow) => row.version === 'engulf-yesterday-1.0' ? '反包昨日' : strategies[row.strategy];
const returnValue = (day:number) => (row:PickRow) => row.returns[day] ?? null;
const columns:Column[] = [
  {key:'code', label:'股票', value:row=>row.code, render:row=><span className="dp-stock"><strong>{row.name}</strong><small>{row.code}</small></span>},
  {key:'strategy', label:'策略', value:row=>strategyLabel(row), render:(row,rows)=>rows.length>1
    ? <span className="dp-badge">{rows.length} 策略共振</span> : strategyLabel(row), sortable:false},
  {key:'score', label:'评分', value:row=>row.score, render:row=>String(row.score)},
  {key:'tradeScore', label:'交易分', value:row=>row.tradeScore, render:row=>row.tradeScore ?? '—'},
  {key:'price', label:'参考价', value:row=>row.price, render:row=>num(row.price)},
  {key:'amount', label:'成交额', value:row=>row.amount, render:row=>`${amount(row.amount)}元`},
  {key:'stop', label:'止损', value:row=>row.stop, render:row=>num(row.stop)},
  {key:'target', label:'目标', value:row=>row.target, render:row=>num(row.target)},
  {key:'rr', label:'RR', value:row=>row.rr, render:row=>num(row.rr)},
  {key:'streak', label:'连续', value:row=>row.streak, render:row=>String(row.streak)},
  {key:'times20', label:'近20日', value:row=>row.times20, render:row=>String(row.times20)},
  ...horizons.map((day):Column=>({key:`t${day}` as SortKey, label:`T+${day}`, value:returnValue(day),
    render:row=>pct(row.returns[day]), tone:row=>deltaTone(row.returns[day])})),
  {key:'exitPct', label:'模拟退出', value:row=>row.exitPct, render:row=>pct(row.exitPct), tone:row=>deltaTone(row.exitPct)},
];
const columnByKey = new Map(columns.map(column=>[column.key,column]));
function compareRows(a:PickRow, b:PickRow, sort:Sort) {
  const get = (row:PickRow) => columnByKey.get(sort.key)!.value(row);
  const left = get(a), right = get(b);
  if (left == null && right == null) return a.code.localeCompare(b.code);
  if (left == null) return 1;
  if (right == null) return -1;
  const result = typeof left === 'string' || typeof right === 'string'
    ? String(left).localeCompare(String(right),'zh-CN') : left-right;
  return (result || a.code.localeCompare(b.code) || a.strategy.localeCompare(b.strategy)) * (sort.dir==='asc'?1:-1);
}

function Signals({row}:{row:PickRow}) {
  const {price, stop, target, returns} = row;
  const risk = stop != null && price > 0 ? (price-stop)/price*100 : null;
  const room = target != null && price > 0 ? (target-price)/price*100 : null;
  return <div className="dp-signal">
    <div className="dp-line">
      <strong>{strategyLabel(row)} · {row.score} 分</strong>
      <span>交易分 {row.tradeScore ?? '—'}</span>
      <span>连续 {row.streak} 日 · 近20日 {row.times20} 次</span>
    </div>
    <div className="dp-levels">
      <span>结构止损 <b>{num(stop)}</b>风险 {pct(risk)}</span>
      <span>目标 <b>{num(target)}</b>空间 {pct(room)}</span>
      <span>盈亏比 RR <b>{num(row.rr)}</b>模拟退出 {pct(row.exitPct)}</span>
    </div>
    <div className="dp-returns">{horizons.map(day=><span key={day}>T+{day}
      <b className={(returns[day] ?? 0)>0?'dp-up':(returns[day] ?? 0)<0?'dp-down':''}>{pct(returns[day])}</b>
    </span>)}</div>
    <details><summary>入选理由 · {row.version}</summary>{row.reasons.join('；') || '暂无说明'}</details>
  </div>;
}

function History({stats}:{stats:Stat[]}) {
  return <Card className="dp-panel">
    <h2>模拟历史统计</h2>
    <p>仅统计同模式、同版本已闭合样本。历史表现不代表未来收益。</p>
    {!stats.some(s=>s.n>0) ? <p>暂无已闭合样本</p> : <div className="dp-stats">
      {stats.map(s=><div key={s.strategy}>
        <strong>{strategies[s.strategy]} · {s.n} 笔</strong>
        <div>胜率 {pct(s.winRate)} · 盈亏比 {num(s.payoff)}</div>
        <div>单笔期望 {pct(s.expectancy)}</div>
      </div>)}
    </div>}
  </Card>;
}

function Candidates({items}:{items:PickRow[]}) {
  const [tab,setTab] = useState<Tab>('all');
  const [sort,setSort] = useState<Sort>({key:'amount',dir:'desc'});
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
        {(Object.keys(tabs) as Tab[]).map(key=><Button key={key} aria-pressed={key===tab} onClick={()=>setTab(key)}>{tabs[key]}</Button>)}
      </div>
      <div className="dp-line"><span>{visible.length} 只</span><span className="dp-hint">点击表头按指标排序 · 默认成交额从高到低</span></div>
    </div>
    {!visible.length && <div className="dp-panel dp-empty">{items.length?'当前筛选暂无匹配股票':'本批次无股票入选'}</div>}
    {!!visible.length && <div className="dp-table-wrap"><Table className="dp-table">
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
            {column.render(first,rows)}
          </td>)}<td><Button type="button" aria-expanded={open} aria-label={`${open?'收起':'展开'}${first.name}详情`}
            onClick={()=>toggleDetail(first.code)}>{open?'收起':'详情'}</Button></td></tr>
          {open && <tr className="dp-detail-row"><td colSpan={columns.length+1}><div className="dp-detail">
            <p>{first.quoteAt ? clock.format(new Date(first.quoteAt)) : '报价时间未知'} · 模拟参考价 {num(first.price)} 元 · 成交额 {amount(first.amount)}元</p>
            {rows.map(row=><Signals key={row.strategy} row={row}/>)}
          </div></td></tr>}
        </Fragment>;
      })}</tbody>
    </Table></div>}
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
        <Button className="dp-now" disabled={busy || !data} onClick={()=>fetchNow.mutate()}>立即获取</Button>
        {admin && <Button disabled={busy || !data} onClick={()=>scan.mutate()}>手动扫描</Button>}
      </div>
    </div>
    {busy && <p role="status" className={runningMode==='now'?'dp-now-status':''}>{runningMode==='now'
      ? '正在按当前价格筛选反包昨日的股票，完成后自动更新…'
      : runningMode==='scan' ? '扫描中，完成后自动更新…' : '处理中，完成后自动更新…'}</p>}
    {data?.notice && <p className="dp-note" role="status">{data.notice}</p>}
    {scan.error && <p role="alert">扫描请求失败：{scan.error.message}</p>}
    {fetchNow.error && <p role="alert">实时获取失败：{/运行中|已有任务/.test(fetchNow.error.message) ? '已有任务运行中，请稍后重试' : fetchNow.error.message} <Button className="dp-now" onClick={()=>fetchNow.mutate()}>重试</Button></p>}
    {error && <p role="alert">更新失败，{data?'保留上次结果。':''}{error.message} <Button onClick={()=>void query.refetch()}>重试</Button></p>}
    {query.isPending && <div className="dp-panel dp-empty" role="status">正在读取批次…</div>}
    {data && !run && <div className="dp-panel dp-empty">暂无扫描记录，等待下一次扫描。</div>}
    {data && run && <>
      <Card className="dp-panel">
        <div className="dp-line"><strong>{batch(run)}</strong><span>有效 {run.valid} / {run.total}</span><span>入选信号 {run.count}</span></div>
        {run.date!==today && <p className="dp-note">非今日数据 · 交易日 {run.date}，请留意时效。</p>}
        {run.warnings.length>0 && <details><summary>数据提示 · {run.warnings.length} 条（点击展开）</summary>{run.warnings.map((warning,i)=><p key={i} className="dp-note">{warning}</p>)}</details>}
        <details><summary>指标说明</summary>
          评分衡量策略匹配度，不是胜率。综合按个股最高分排序，共振指同时入选多个策略。交易分用于评估交易条件。
          风险与空间按参考价到止损、目标的距离计算，RR 为收益风险比。连续和近20日记录入选频次。
          T+N 为后续第 N 个交易日相对参考价的涨跌幅。缺失或未到期显示 —。
          模拟交易每次往返固定扣除0.20个百分点，持有期最长20个交易日。
          盘中尚未收盘，日内成交量仅累计至采样时点。14:30窗口按逐股实际报价时间取价，并非所有股票都在同一秒采样。
        </details>
      </Card>
      <History stats={data.stats}/>
      <Candidates items={data.items}/>
    </>}
  </main></div>;
}
