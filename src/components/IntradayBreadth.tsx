import { Button, Card } from './ui/controls';
import {useEffect, useState, type PointerEvent} from 'react';
import {useQuery} from '@tanstack/react-query';
import './intraday.css';

const labels = {live:'实时', break:'午休', closed:'已收盘', stale:'数据已过期'};
type Tick = {time:string; up:number; down:number; flat:number; sample:number};
type Snapshot = {date:string; asOf:string; validUntil:string; status:keyof typeof labels; records:Tick[]};
const series = ['up', 'down'] as const;
const clock = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', hourCycle:'h23', hour:'2-digit', minute:'2-digit', second:'2-digit'});
const shanghaiDate = (ms:number) => new Date(ms + 8 * 3600000).toISOString().slice(0,10);

function minute(time:string) {
  return Number(time.slice(0,2)) * 60 + Number(time.slice(3,5));
}

function validTick(row:Tick) {
  if (!row || !/^\d\d:[0-5]\d:[0-5]\d$/.test(row.time)) return false;
  const m = minute(row.time);
  return ((m >= 570 && m <= 690) || (m >= 780 && m <= 900)) &&
    [row.up,row.down,row.flat,row.sample].every(n => Number.isSafeInteger(n) && n >= 0);
}

async function load({signal}:{signal:AbortSignal}):Promise<Snapshot> {
  const response = await fetch('/api/breadth/intraday', {
    signal:AbortSignal.any([signal, AbortSignal.timeout(15000)]), cache:'no-store'
  });
  if (response.status === 401 || response.status === 403) throw new Error('权限不足，请登录后重试');
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : '分时服务暂不可用');
  const data:Snapshot = body;
  if (!data || !Object.hasOwn(labels,data.status) || !/^\d{4}-\d\d-\d\d$/.test(data.date) ||
    ![data.asOf,data.validUntil].every(t => /(?:Z|[+-]\d\d:?\d\d)$/.test(t) && Number.isFinite(Date.parse(t))) ||
    !Array.isArray(data.records) || !data.records.every(validTick)) throw new Error('分时数据格式错误');
  data.records.sort((a,b) => a.time.localeCompare(b.time));
  return data;
}

function snapshotTime(value:string) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  const ms = Date.parse(value);
  const day = value.slice(0,10);
  return Number.isFinite(ms) && new Date(day).toISOString().startsWith(day) ? ms : NaN;
}

function dailySnapshot(data:Snapshot, now:number) {
  const {date,status,records} = data;
  if (date !== shanghaiDate(now) || [0,6].includes(new Date(date).getUTCDay())) return;
  const observed = snapshotTime(data.asOf);
  const until = snapshotTime(data.validUntil);
  if (!(observed <= now && until > observed) || shanghaiDate(observed) !== date) return;
  if (!Array.isArray(records) || !records.every(r => typeof r?.time === 'string' && validTick(r) &&
    r.sample > 0 && r.up + r.down + r.flat === r.sample)) return;
  const last = records.at(-1);
  if (!last) return;
  const at = (time:string) => Date.parse(`${date}T${time}+08:00`);
  const sampled = at(last.time);
  if (sampled > observed) return;

  // Lunch and closing snapshots outlive the live feed's validUntil.
  let expiry:number, label:string;
  if (now >= at('15:00:00')) {
    if (status !== 'closed' || sampled < at('14:57:00')) return;
    expiry = at('00:00:00') + 86400000;
    label = '盘后快照';
  } else if (now >= at('11:30:00') && now < at('13:00:00')) {
    if (status !== 'break' || sampled < at('11:27:00')) return;
    expiry = at('13:00:00');
    label = '午休快照';
  } else {
    if (status !== 'live') return;
    expiry = Math.min(until, sampled + 180000, now < at('11:30:00') ? at('11:30:00') : at('15:00:00'));
    if (now >= expiry) return;
    label = '盘中快照';
  }
  return {point:{...last,date,label},expiry};
}

export function useDailySnapshot() {
  // IntradayBreadth owns polling; this observer only reads or manually refreshes the same query.
  const {data,error,refetch} = useQuery({queryKey:['breadth-intraday'],queryFn:load,retry:false,enabled:false});
  const [,setClock] = useState(0);
  const snapshot = data && !error ? dailySnapshot(data,Date.now()) : undefined;
  const expiry = snapshot?.expiry;
  useEffect(() => {
    if (!expiry) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(0,expiry - Date.now()));
    return () => clearTimeout(timer);
  },[expiry]);
  return {point:snapshot?.point,refetch};
}

// Reserve a small visual gap between the two 120-minute sessions.
function x(row:Tick) {
  const m = minute(row.time);
  return (m < 780 ? m - 570 : 132 + m - 780) / 252 * 100;
}

function Chart({records}:{records:Tick[]}) {
  const [selected,setSelected] = useState<string>();
  const index = records.findIndex(row => row.time === selected);
  const current = records[index < 0 ? records.length - 1 : index];
  const max = Math.ceil(Math.max(1,...records.map(r => Math.max(r.up,r.down))) / 400) * 400;
  const y = (value:number) => 100 - value / max * 100;
  const runs:Tick[][] = [];
  records.forEach((row,i) => {
    if (!i || minute(row.time) - minute(records[i-1].time) > 1) runs.push([]);
    runs[runs.length-1].push(row);
  });
  function inspect(event:PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const target = (event.clientX - bounds.left) / bounds.width * 100;
    const nearest = records.reduce((a,b) => Math.abs(x(a)-target) <= Math.abs(x(b)-target) ? a : b);
    setSelected(nearest.time);
  }
  return <>
    <div className="id-values" aria-live="polite">
      <strong>{current.time}</strong>
      <span className="id-up">上涨 <b>{current.up}</b></span>
      <span className="id-down">下跌 <b>{current.down}</b></span>
      <span>平盘 <b>{current.flat}</b></span><span>样本 <b>{current.sample}</b></span>
    </div>
    <div className="id-plot">
      <svg role="img" aria-label="盘中涨跌家数分时图，滑动或用左右方向键查看采样值" tabIndex={0}
        onPointerDown={inspect} onPointerMove={inspect}
        onPointerLeave={e => {if (e.pointerType === 'mouse') setSelected(undefined);}}
        onPointerCancel={() => setSelected(undefined)} onBlur={() => setSelected(undefined)}
        onKeyDown={e => {
          if (e.key === 'Escape') setSelected(undefined);
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const next = (index < 0 ? records.length-1 : index) + (e.key === 'ArrowLeft' ? -1 : 1);
          if (records[next]) setSelected(records[next].time);
        }}>
        {[0,25,50,75,100].map(p => <g key={p}>
          <line y1={`${p}%`} y2={`${p}%`} x2="100%" stroke="var(--line)"/>
          <text x="-7" y={`${p}%`} textAnchor="end" dominantBaseline="middle">{max*(100-p)/100}</text>
        </g>)}
        <rect x="47.62%" width="4.76%" height="100%" fill="var(--line)" opacity=".38"/>
        <line x1={`${x(current)}%`} x2={`${x(current)}%`} y2="100%" stroke="currentColor" strokeDasharray="3 3"/>
        {series.map(key => <g key={key} className={`id-${key}`}>
          <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible">
            {runs.filter(run => run.length > 1).map(run => <polyline key={run[0].time}
              points={run.map(r => `${x(r)},${y(r[key])}`).join(' ')} fill="none" stroke="currentColor"
              strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>)}
          </svg>
          {runs.filter(run => run.length === 1).map(([r]) => <circle key={r.time} cx={`${x(r)}%`} cy={`${y(r[key])}%`} r="2.5" fill="currentColor"/>)}
          <circle cx={`${x(current)}%`} cy={`${y(current[key])}%`} r="4" fill="currentColor" stroke="var(--surface)" strokeWidth="1.5"/>
        </g>)}
      </svg>
      <div className="id-axis"><span>09:30</span><span>11:30 / 13:00</span><span>15:00</span></div>
    </div>
  </>;
}

export default function IntradayBreadth() {
  const {data,error,isFetching,refetch} = useQuery({queryKey:['breadth-intraday'],queryFn:load,retry:false,refetchInterval:60000});
  const [,setClock] = useState(0);
  const last = data?.records.at(-1);
  const sampled = data && last ? Date.parse(`${data.date}T${last.time}+08:00`) : 0;
  // Mirror the API's three-minute freshness limit even if the envelope is renewed.
  const expiry = data?.status === 'live' ? Math.min(Date.parse(data.validUntil), sampled + 180000) : 0;
  useEffect(() => {
    const delay = expiry - Date.now();
    if (delay > 0 && delay < 2147483647) {
      const timer = window.setTimeout(() => setClock(Date.now()), delay + 1);
      return () => clearTimeout(timer);
    }
  },[expiry]);
  const now = Date.now();
  const asOf = data ? Date.parse(data.asOf) : 0;
  const stale = error || data?.date !== shanghaiDate(now) || (data.status === 'live' &&
    (now >= expiry || sampled > asOf || asOf > now || data.date !== shanghaiDate(asOf)));
  const status = stale ? 'stale' : data?.status;
  return <Card className="intraday-panel" aria-busy={isFetching}>
    <div className="id-head">
      <h2>盘中涨跌家数</h2>
      <Button type="button" disabled={isFetching} onClick={() => void refetch()}>刷新分时</Button>
    </div>
    {data && status && <div className="id-meta">
      <strong data-status={status}>{labels[status]}</strong>
      <span>{data.date}</span><span>更新于 {data.date !== shanghaiDate(asOf) && shanghaiDate(asOf)+' '}{clock.format(asOf)}（北京时间）</span>
    </div>}
    {error && <p role="alert">{data ? '刷新失败，保留上次数据' : '分时加载失败'}：{error.message}。请点击刷新分时重试。</p>}
    {!data && !error && <p role="status">正在加载分时数据…</p>}
    {data && (data.records.length ? <Chart key={data.date} records={data.records}/> : <p role="status">暂无分时数据</p>)}
    <div className="id-note">来源：恢恢量化 · 剔除 ST，仅统计有成交的股票 · 每 60 秒刷新</div>
  </Card>;
}
