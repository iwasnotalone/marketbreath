import {useState, type FormEvent} from 'react';
import {Header} from '../components/Header';
import {api} from '../research';
import './reverse-study.css';
import ShapePool from './ShapePool';
import LabPage from './LabPage';

type Sample={symbol:string;date:string;name:string;source:string;endDate:string;returnPct:number;hit:boolean;features:number[]};
type Feature={label:string;unit:string;mean:number;min:number;max:number;hitMean:number|null;missMean:number|null};
type Study={samples:Sample[];controls:Sample[];features:Feature[];warnings:string[]};
type Result=Study & {horizon:number;threshold:number};
const example='000001 2026-10-12\n600519 2026-10-12';
const fmt=(n:number|null,unit:string)=>n===null?'—':`${n.toFixed(2)}${unit}`;
const hits=(rows:Sample[])=>rows.filter(row=>row.hit).length;
const sources=(r:Study)=>[...new Set([...r.samples,...r.controls].map(row=>row.source))].join('、');
function parseCases(text:string){
  const rows=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(!rows.length||rows.length>12)throw new Error('请填写 1 至 12 个观察案例。');
  return rows.map((line,index)=>{
    const [symbol,date,...extra]=line.split(/\s+/);
    if(!/^\d{6}$/.test(symbol)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||extra.length||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
      throw new Error(`第 ${index+1} 个案例格式有误，请填写六位代码和有效日期，例如 000001 2026-10-12。`);
    return {symbol,date};
  });
}
function discussion(r:Result){
  const count=hits(r.controls);
  const lines=[`AI 量化研究室｜请解释样本共同点和历史对照差异，指出反例、选择偏差和下一步验证方法，不作因果推断。`,
    `以观察日收盘为基准，之后第 ${r.horizon} 根有效日线收盘收益 ≥ ${r.threshold}% 为达标。观察样本达标 ${hits(r.samples)}/${r.samples.length}。`,
    ...r.samples.map(s=>`${s.symbol} ${s.date} → ${s.endDate} ${fmt(s.returnPct,'%')} ${s.hit?'达标':'未达标'}`),
    `同股、早于最早案例的历史近邻（不含输入）：达标 ${count} 次，未达标 ${r.controls.length-count} 次。来源：${sources(r)}。`,
    '特征对比：样本均值 [范围] / 对照达标均值 / 对照未达标均值（— 为无样本）',
    ...r.features.map(f=>`${f.label}：${fmt(f.mean,f.unit)} [${fmt(f.min,f.unit)}, ${fmt(f.max,f.unit)}] / ${fmt(f.hitMean,f.unit)} / ${fmt(f.missMean,f.unit)}`),
    ...r.warnings];
  const text=lines.join('\n');
  return text.length<=2000?text:text.slice(0,1960).split('\n').slice(0,-1).join('\n')+'\n（部分内容省略，详见研究室）';
}
function Details({title,rows,features,open}:{title:string;rows:Sample[];features:Feature[];open?:boolean}){
  return <details open={open}>
    <summary>{title} · {rows.length} 次</summary>
    {rows.length>0?<div className="rs-scroll" tabIndex={0}><table>
      <thead><tr><th>股票</th><th>观察日</th><th>到期日</th><th>收盘收益</th><th>结果</th><th>来源</th>{features.map(f=><th key={f.label}>{f.label}</th>)}</tr></thead>
      <tbody>{rows.map((s,i)=><tr key={i}><th scope="row">{s.name} {s.symbol}</th><td>{s.date}</td><td>{s.endDate}</td><td>{fmt(s.returnPct,'%')}</td><td className={s.hit?'rs-hit':''}>{s.hit?'达标':'未达标'}</td><td>{s.source}</td>{s.features.map((value,j)=><td key={j}>{fmt(value,features[j].unit)}</td>)}</tr>)}</tbody>
    </table></div>:<p>没有可用的历史近邻。</p>}
  </details>;
}
function Results({result:r,onDiscuss}:{result:Result;onDiscuss:(text:string)=>void}){
  const count=hits(r.controls);
  const common=r.features.flatMap(f=>{
    if(f.unit==='倍')return f.min>1?['成交量均高于前5日均量']:f.max<1?['成交量均低于前5日均量']:[];
    // 振幅非负是定义决定的，不是样本特征。
    if(f.label.includes('振幅'))return [];
    return f.min>0||f.max<0?[`${f.label}均为${f.min>0?'正':'负'}`]:[];
  });
  return <section className="rs-panel">
    <div className="rs-row"><h2>特征对比</h2><button type="button" className="rs-primary" onClick={()=>onDiscuss(discussion(r))}>与 AI 讨论</button></div>
    <p>第 {r.horizon} 根有效日线收盘收益 ≥ {r.threshold}% · 讨论仅预填新对话，确认后才发送。</p>
    <div className="rs-counts">{[['观察达标',`${hits(r.samples)} / ${r.samples.length}`],['对照达标',`${count} 次`],['对照未达标',`${r.controls.length-count} 次`]].map(([key,value])=><div key={key}>{key}<strong>{value}</strong></div>)}</div>
    <h3>样本共同点</h3>
    <p>{r.samples.length===1?'仅有一个案例，不能判断共同点。':common.length?common.join('；')+'。':'未发现一致的涨跌、均线偏离或放缩量方向。'} 样本范围只统计输入案例。</p>
    <div className="rs-scroll" tabIndex={0}><table aria-label="特征对比">
      <thead><tr><th>特征</th><th>样本均值</th><th>样本范围</th><th>达标均值</th><th>未达标均值</th><th>对照差值</th></tr></thead>
      <tbody>{r.features.map(f=>{
        const diff=f.hitMean===null||f.missMean===null?null:f.hitMean-f.missMean;
        return <tr key={f.label}><th scope="row">{f.label}</th><td>{fmt(f.mean,f.unit)}</td><td>{fmt(f.min,f.unit)} 至 {fmt(f.max,f.unit)}</td><td>{fmt(f.hitMean,f.unit)}</td><td>{fmt(f.missMean,f.unit)}</td><td className="rs-hit">{diff!==null&&diff>0?'+':''}{fmt(diff,f.unit==='%'?' 个百分点':f.unit)}</td></tr>;
      })}</tbody>
    </table></div>
    <p>对照差值 = 达标均值 − 未达标均值。{!count||count===r.controls.length?'缺少可比组，无法计算差值（—）。':''}左右滑动可查看全部列。</p>
    <Details title="观察样本明细" rows={r.samples} features={r.features} open/>
    <Details title="历史相似对照明细" rows={r.controls} features={r.features}/>
    <h3>来源与限制</h3><p>{sources(r)}。仅比较同股、早于最早案例的历史近邻，不含输入案例。人工选样可能有偏，近邻并非独立试验，达标次数不代表未来概率。</p>
    {r.warnings.map((warning,i)=><p role="note" key={i}>{warning}</p>)}
  </section>;
}
// 三个页签：案例反推（null）、以形选股（true）、AI 实验室（'lab'）。前两个的取值与行为保持不变，e2e 依赖它们。
type View=boolean|null|'lab';
export default function ReverseStudyPage({onDiscuss}:{onDiscuss:(text:string)=>void}){
  const [shape,setShape]=useState<View>(null);
  const [text,setText]=useState('');
  const [horizon,setHorizon]=useState(10);
  const [threshold,setThreshold]=useState('5');
  const [result,setResult]=useState<Result|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  function reset(){setResult(null);setError('');}
  async function submit(event:FormEvent){
    event.preventDefault();
    if(loading)return;
    reset();
    try{
      const cases=parseCases(text);
      const target=Number(threshold);
      if(!threshold||!Number.isFinite(target)||target<0||target>50)throw new Error('请输入 0 至 50 的收益阈值。');
      setLoading(true);
      const study=await api<Study>('/api/research/reverse-study',{cases,horizon,threshold:target});
      if(study.samples.length!==cases.length||!study.features.length)throw new Error('没有完整的研究数据，请检查观察日或稍后重试。');
      setResult({...study,horizon,threshold:target});
    }catch(e){setError(e instanceof Error&&!(e instanceof TypeError||e instanceof SyntaxError)?e.message:'研究服务暂不可用，请稍后重试。');}
    finally{setLoading(false);}
  }
  const lab=shape==='lab';
  return <div className="shell"><Header/><main className="reverse-study">
    <h1>AI 量化研究室</h1>
    <div className="lab-switch" role="group" aria-label="研究方式">
      <button type="button" aria-pressed={shape===null} onClick={()=>setShape(null)}>案例反推</button>
      <button type="button" aria-pressed={shape===true} onClick={()=>setShape(true)}>以形选股</button>
      <button type="button" aria-pressed={lab} onClick={()=>setShape('lab')}>AI 实验室</button>
    </div>
    {shape!==null&&shape!=='lab'&&<div><ShapePool/></div>}
    {lab&&<LabPage/>}
    <div hidden={shape!==null}>
    <p>从观察案例反推特征，再用同股早于最早案例的历史近邻做对照。</p>
    <form className="rs-panel" onSubmit={submit} onChange={reset} noValidate>
      <fieldset disabled={loading}>
        <div className="rs-row"><label htmlFor="rs-cases">观察案例</label><button type="button" onClick={()=>{reset();setText(example);}}>填入示例</button></div>
        <textarea id="rs-cases" aria-label="观察案例" rows={3} value={text} onChange={e=>setText(e.target.value)} placeholder="000001 2026-10-12"/>
        <p>每行填写「股票代码 日期」，以空格分隔，最多 12 例。日期格式 YYYY-MM-DD。</p>
        <div className="rs-settings">
          <label>观察周期<select value={horizon} onChange={e=>setHorizon(Number(e.target.value))}>{[5,10,20].map(n=><option key={n} value={n}>{n} 根日线</option>)}</select></label>
          <label>收益阈值（%）<input type="number" inputMode="decimal" min="0" max="50" step="any" value={threshold} onChange={e=>setThreshold(e.target.value)}/></label>
          <button type="submit" className="rs-primary">{loading?'研究中…':'开始研究'}</button>
        </div>
        <p>以观察日收盘为基准，之后第 {horizon} 根有效日线收盘收益 ≥ {threshold||'—'}% 即达标。</p>
      </fieldset>
      {loading&&<p role="status">正在核对日线并查找历史近邻…</p>}
      {error&&<p role="alert">{error}</p>}
    </form>
    {result&&<Results result={result} onDiscuss={onDiscuss}/>}
    </div>
  </main></div>;
}
