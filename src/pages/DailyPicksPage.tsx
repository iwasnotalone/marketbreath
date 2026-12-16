import {useMemo, useState} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Header} from '../components/Header';
import {useAuth} from '../auth';
import {api} from '../research';
import './daily-picks.css';

const strategies = {trend:'主升浪', range:'震荡低吸', pullback:'突破回踩', engulf:'小阳反包'};
const tabs = {all:'综合', ...strategies, joint:'共振'};
const modes = {manual:'手动', '1430':'尾盘', close:'收盘'};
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
const endpoint = '/api/daily-picks';
const zone = 'Asia/Shanghai';
const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:zone,timeStyle:'medium',hour12:false});
const batch = (run:Summary) => `${run.date} ${clock.format(new Date(run.at))} · ${modes[run.mode]}`;
const num = (n:number|null|undefined) => n == null ? '—' : n.toFixed(2);
const pct = (n:number|null|undefined) => n == null ? '—' : `${num(n)}%`;
const amount = (n:number) => n >= 1e8 ? `${num(n/1e8)} 亿` : `${num(n/1e4)} 万`;

function Signals({row}:{row:PickRow}) {
  const {price, stop, target, returns} = row;
  const risk = stop != null && price > 0 ? (price-stop)/price*100 : null;
  const room = target != null && price > 0 ? (target-price)/price*100 : null;
  return <div className="dp-signal">
    <div className="dp-line">
      <strong>{strategies[row.strategy]} · {row.score} 分</strong>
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
  return <section className="dp-panel">
    <h2>模拟历史统计</h2>
    <p>仅统计同模式、同版本已闭合样本。历史表现不代表未来收益。</p>
    {!stats.some(s=>s.n>0) ? <p>暂无已闭合样本</p> : <div className="dp-stats">
      {stats.map(s=><div key={s.strategy}>
        <strong>{strategies[s.strategy]} · {s.n} 笔</strong>
        <div>胜率 {pct(s.winRate)} · 盈亏比 {num(s.payoff)}</div>
        <div>单笔期望 {pct(s.expectancy)}</div>
      </div>)}
    </div>}
  </section>;
}

function Candidates({items}:{items:PickRow[]}) {
  const [tab,setTab] = useState<Tab>('all');
  const [sort,setSort] = useState<'score'|'amount'>('score');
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
    .filter(rows=>rows.length).sort(([a],[b])=>b[sort]-a[sort] || a.code.localeCompare(b.code));
  return <section>
    <div className="dp-toolbar">
      <div className="dp-tabs" role="group" aria-label="策略筛选">
        {(Object.keys(tabs) as Tab[]).map(key=><button key={key} aria-pressed={key===tab} onClick={()=>setTab(key)}>{tabs[key]}</button>)}
      </div>
      <div className="dp-line"><span>{visible.length} 只</span>
        <select aria-label="排序" value={sort} onChange={e=>setSort(e.target.value==='score'?'score':'amount')}>
          <option value="score">评分从高到低</option><option value="amount">成交额从高到低</option>
        </select>
      </div>
    </div>
    {!visible.length && <div className="dp-panel dp-empty">{items.length?'当前筛选暂无匹配股票':'本批次无股票入选'}</div>}
    <div className="dp-grid">{visible.map(rows=>{
      const first = rows[0];
      return <article className="dp-panel" key={first.code}>
        <div className="dp-line"><h2>{first.name}</h2><span>{first.code}</span>
          {rows.length>1 && <strong>{rows.length} 策略共振</strong>}
        </div>
        <p>{first.quoteAt && clock.format(new Date(first.quoteAt))} 模拟参考价 {num(first.price)} 元 · 成交额 {amount(first.amount)}元</p>
        {rows.map(row=><Signals key={row.strategy} row={row}/>)}
      </article>;
    })}</div>
  </section>;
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
  const {data,error} = query;
  const run = data?.run;
  const busy = scan.isPending || data?.busy;
  const today = new Date().toLocaleDateString('sv-SE',{timeZone:zone});
  return <div className="shell"><Header/><main className="dp-board">
    <div className="dp-toolbar">
      <div><h1>每日选股</h1><p>沪深 A 股 · 北京时间 · 仅供研究，不下单</p></div>
      <div className="dp-actions">
        <select aria-label="历史批次" value={id} onChange={e=>setId(e.target.value)} disabled={scan.isPending}>
          <option value="">最新批次</option>
          {data?.runs.map(r=><option key={r.id} value={r.id}>{batch(r)}</option>)}
          {id && !data?.runs.some(r=>r.id===id) && <option value={id}>历史批次</option>}
        </select>
        {admin && <button disabled={busy || !data} onClick={()=>scan.mutate()}>手动扫描</button>}
      </div>
    </div>
    {busy && <p role="status">扫描中，完成后自动更新…</p>}
    {data?.notice && <p className="dp-note" role="status">{data.notice}</p>}
    {scan.error && <p role="alert">扫描请求失败：{scan.error.message}</p>}
    {error && <p role="alert">更新失败，{data?'保留上次结果。':''}{error.message} <button onClick={()=>void query.refetch()}>重试</button></p>}
    {query.isPending && <div className="dp-panel dp-empty" role="status">正在读取批次…</div>}
    {data && !run && <div className="dp-panel dp-empty">暂无扫描记录，等待下一次扫描。</div>}
    {data && run && <>
      <section className="dp-panel">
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
      </section>
      <History stats={data.stats}/>
      <Candidates items={data.items}/>
    </>}
  </main></div>;
}
