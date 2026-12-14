import {useRef,useState,type PointerEvent} from 'react';
import {useNavigate} from 'react-router-dom';
import {useAuth} from '../auth';
import {api} from '../research';
import ShapeDiscussion from './ShapeDiscussion';
import './shape-pool.css';

const stages={any:'不限',same:'与原型相同',lower:'下沿',middle:'中部',upper:'上沿'};
const modes={logic:'箱体逻辑',path:'价格路径'};
const ranges={days:['交易日数',30,180],limit:['展示上限',1,50],minTouches:['每边最少触碰',1,6],maxDrift:['漂移上限 (%)',1,50],edge:['边缘宽度 (%)',5,30]} as const;
type Params=Record<keyof typeof ranges,number>&{symbol:string;mode:keyof typeof modes;stage:keyof typeof stages};
type Item={symbol:string;name:string;close:number;low:number;high:number;position:number;stage:'lower'|'middle'|'upper';lowerTouches:number;upperTouches:number;drift:number;score:number;passes:boolean;series:number[]};
type Pool={start:string;asOf:string;dates:string[];requestedDays:number;days:number;universe:number;covered:number;matched:number;excluded:Record<string,number>;reference:Item;results:Item[];warnings:string[]};
type Run={params:Params;pool:Pool};
const template:Params={symbol:'603893',days:100,mode:'logic',stage:'any',minTouches:2,maxDrift:15,edge:20,limit:20};
const keys=Object.keys(template) as (keyof Params)[];
const signed=(n:number)=>`${n>0?'+':''}${n.toFixed(1)}%`;
function invalid(p:Params){
  if(!p||typeof p.symbol!=='string'||!/^\d{6}$/.test(p.symbol))return '请输入六位股票代码。';
  if(typeof p.mode!=='string'||typeof p.stage!=='string'||!Object.hasOwn(modes,p.mode)||!Object.hasOwn(stages,p.stage)||Object.keys(p).length!==keys.length)return '研究条件无效，请恢复模板。';
  for(const key of Object.keys(ranges) as (keyof typeof ranges)[]){
    const [label,min,max]=ranges[key];
    if(!Number.isInteger(p[key])||p[key]<min||p[key]>max)return `${label}需为 ${min} 至 ${max} 的整数。`;
  }
  return '';
}
function load(key:string):Params[]{
  try{
    const data=JSON.parse(localStorage.getItem(key)||'[]');
    return Array.isArray(data)?data.filter(p=>!invalid(p)).slice(0,10):[];
  }catch{return [];}
}
function describe(p:Params){
  return `${p.symbol} · ${p.days} 日 · ${modes[p.mode]} · ${stages[p.stage]} · 每沿 ${p.edge}%${p.mode==='logic'?`，各触碰 ≥ ${p.minTouches} 次，绝对漂移 ≤ ${p.maxDrift}%`:''} · 前 ${p.limit} 只`;
}
function facts(s:Item){
  return `${s.name} ${s.symbol}：${stages[s.stage]}，位置 ${s.position.toFixed(1)}%，下沿 ${s.lowerTouches} 次、上沿 ${s.upperTouches} 次，漂移 ${signed(s.drift)}`;
}
function comparison({params, pool}:Run,prev?:Run){
  if(!prev)return '';
  const before=prev.pool.results.map(s=>s.symbol),now=pool.results.map(s=>s.symbol);
  const added=now.filter(code=>!before.includes(code)),left=before.filter(code=>!now.includes(code));
  const labels={symbol:'原型',mode:'模式',stage:'阶段',...Object.fromEntries(Object.entries(ranges).map(([k,[v]])=>[k,v]))} as Record<keyof Params,string>;
  const changed=keys.filter(k=>params[k]!==prev.params[k]).map(k=>labels[k]);
  return `与上轮比较（${prev.pool.start} 至 ${prev.pool.asOf}）：${changed.length?'调整了'+changed.join('、'):'条件未变'}。有效覆盖 ${prev.pool.covered} → ${pool.covered}，匹配 ${prev.pool.matched} → ${pool.matched}。展示名单新增 ${added.length} 只，移出 ${left.length} 只。`;
}

function Chart({reference,dates,stock}:{reference:Item;dates:string[];stock:Item}){
  const last=dates.length-1;
  const [at,setAt]=useState(last);
  const x=(index:number)=>index/last*600;
  const pos=(s:Item,i:number)=>(s.series[i]-s.low)/(s.high-s.low)*100;
  function inspect(e:PointerEvent<SVGSVGElement>){
    if(e.type==='pointerdown')e.currentTarget.setPointerCapture(e.pointerId);
    const rect=e.currentTarget.getBoundingClientRect();
    setAt(Math.min(last,Math.max(0,Math.round((e.clientX-rect.left)/rect.width*last))));
  }
  const pair=[reference,stock];
  if(last<1||pair.some(s=>s.series.length!==dates.length||s.high<=s.low))return <p role="note">收盘序列不完整或没有振幅，无法归一化对照。</p>;
  return <div className="sp-chart">
    <div className="sp-legend">{pair.map((s,i)=><div key={i} className={i?'sp-stock':'sp-ref'}>
      <strong>{i?'候选':'原型'} · {s.name}</strong><br/>{s.series[at].toFixed(2)} 元 · {pos(s,at).toFixed(1)}%
    </div>)}</div>
    <div className="sp-plot"><div className="sp-axis"><span>100%</span><span>50%</span><span>0%</span></div>
      <svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label={`${reference.name}与${stock.name}归一化收盘走势，左右方向键逐日查看`} tabIndex={0}
        onPointerDown={inspect} onPointerMove={inspect} onKeyDown={e=>{
          if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setAt(Math.min(last,Math.max(0,at+(e.key==='ArrowLeft'?-1:1))));}
        }}>
        {[0,50,100,150,200].map(y=><line key={y} y1={y} y2={y} x2="600" stroke="var(--line)" strokeDasharray={y%100?'4 4':undefined}/>)}
        {pair.map((s,i)=><polyline key={i} className={i?'sp-stock':'sp-ref'} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeDasharray={i?undefined:'5 3'} points={s.series.map((_,j)=>`${x(j)},${200-pos(s,j)*2}`).join(' ')}/>)}
        <line x1={x(at)} x2={x(at)} y2="200" stroke="var(--secondary)"/>
        {pair.map((s,i)=><circle key={i} className={i?'sp-stock':'sp-ref'} cx={x(at)} cy={200-pos(s,at)*2} r="4" fill="currentColor" stroke="var(--surface)"/>)}
      </svg>
    </div>
    <div className="rs-row"><span>{dates[0].slice(5)}</span><strong>{dates[at]}</strong><span>{dates[last].slice(5)}</span></div>
    <p>滑动查看每日复权收盘价。各自窗口最低为 0%，最高为 100%，不代表收益率。</p>
  </div>;
}

function Detail({run,stock}:{run:Run;stock:Item}){
  const navigate=useNavigate();
  const {params:p,pool:{reference:r,dates,asOf}}=run;
  const draft=`研究标的：${stock.name}（${stock.symbol}）。截至 ${asOf} 的观察：${facts(stock)}。\n参照条件：${describe(p)}。请只针对所选标的设计可回测的交易规则，用滚动窗口和当时可见数据验证${p.mode==='logic'?'下沿企稳后入场、上沿或跌破箱体时退出':'相似走势后出现趋势确认再入场、趋势失效则退出'}的假设。明确仓位和止损，不使用今天的价格区间回填历史；不支持的条件请列出并说明替代方案。`;
  return <div className="sp-detail">
    <Chart reference={r} stock={stock} dates={dates}/>
    <div className="sp-metrics">
      <span>量化对照</span><strong>{r.symbol}</strong><strong>{stock.symbol}</strong>
      {(['复权区间','当前位置','下沿 / 上沿触碰','拟合漂移'] as const).map((label,i)=><div className="sp-metric" key={label}><span>{label}</span>{[r,stock].map(s=><span key={s.symbol}>{[`${s.low.toFixed(2)}–${s.high.toFixed(2)}`,`${stages[s.stage]} ${s.position.toFixed(1)}%`,`${s.lowerTouches} / ${s.upperTouches} 次`,signed(s.drift)][i]}</span>)}</div>)}
    </div>
    <p>{stock.name}与原型{stock.stage===r.stage?'处于同一阶段':'所处阶段不同'}，位置相差 {Math.abs(stock.position-r.position).toFixed(1)} 个百分点。{p.mode==='logic'?`两边各至少触碰 ${Math.min(stock.lowerTouches,stock.upperTouches)} 次，绝对漂移 ${Math.abs(stock.drift).toFixed(1)}%（上限 ${p.maxDrift}%）。`:'按相对价格轨迹比较，路径相似不代表触碰次数或趋势一致。'}相似分不是上涨概率。</p>
    <div className="rs-row sp-actions"><p>只预填 {stock.symbol} 的描述，不自动发送。</p><button type="button" className="rs-primary" onClick={()=>navigate('/ai-strategies',{state:{shapeDraft:draft}})}>生成策略草稿</button></div>
  </div>;
}

function Results({run,stock,select,diff}:{run:Run;stock?:Item;select:(s:Item)=>void;diff:string}){
  const {pool:r}=run;
  const excluded=Object.entries(r.excluded).filter(([,v])=>v).map(([k,v])=>`${k} ${v}`).join(' · ');
  return <section className="rs-panel sp-results">
    <div className="rs-row"><h2>相似股票池</h2><span>{r.dates.length} 个交易日</span></div>
    <p>{r.start} 至 {r.asOf} · 原型 {r.reference.name} {r.reference.symbol} · {stages[r.reference.stage]}</p>
    <div className="rs-counts"><div>{r.days===r.requestedDays?`窗口 ${r.days} 日`:`窗口 ${r.requestedDays}→${r.days} 日`}<strong>{r.covered} / {r.universe}</strong></div><div>匹配<strong>{r.matched}</strong></div><div>展示<strong>{r.results.length}</strong></div></div>
    <p>剔除 {r.universe-r.covered} 只{excluded&&`：${excluded}`}</p>
    {diff&&<p className="sp-diff">{diff}</p>}
    <div className="sp-notes">{r.warnings.map((w,i)=><p role="note" key={i}>{w}</p>)}</div>
    <div className="sp-pair"><div data-testid="shape-results" className="sp-list">
      {r.results.length>0&&<div className="sp-row"><span>股票</span><span>阶段</span><span>相似分</span></div>}
      {r.results.map(s=><button type="button" data-symbol={s.symbol} aria-pressed={stock===s} className="sp-row" key={s.symbol} onClick={()=>select(s)}>
        <span>{s.name}<small>{s.symbol}</small></span><span>{stages[s.stage]}</span><strong>{s.score.toFixed(1)}</strong>
      </button>)}
    </div>
    {stock&&<Detail key={stock.symbol} run={run} stock={stock}/>}</div>
    {!stock&&<p role="status">没有符合条件的候选。可尝试不限阶段、调整窗口或放宽箱体条件。</p>}
  </section>;
}

function Workspace({storageKey}:{storageKey:string}){
  const [saved,setSaved]=useState(()=>load(storageKey));
  const [params,setParams]=useState(template);
  const [run,setRun]=useState<Run>();
  const [stock,setStock]=useState<Item>();
  const [diff,setDiff]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const prior=useRef<Run|undefined>(undefined);
  const revision=useRef(0);
  function edit(p:Partial<Params>){
    revision.current++;
    setParams(old=>{
      const next={...old,...p};
      // 路径模式隐藏箱体约束，但请求仍须携带有效字段。
      if(next.mode==='path')for(const key of ['minTouches','maxDrift'] as const){
        const [,min,max]=ranges[key];
        if(!Number.isInteger(next[key])||next[key]<min||next[key]>max)next[key]=template[key];
      }
      return next;
    });
    setRun(undefined);setStock(undefined);setBusy(false);setError('');
    setNotice(prior.current?'条件已变更，请重新扫描。':'');
  }
  function save(list:Params[],message:string){
    setError('');setNotice('');
    try{localStorage.setItem(storageKey,JSON.stringify(list));setSaved(list);setNotice(message);}
    catch{setError('浏览器无法写入本机存储，请检查隐私设置。');}
  }
  async function scan(p:Params){
    edit(p);
    const id=revision.current;
    const message=invalid(p);
    if(message){setError(message);return;}
    setNotice('');setBusy(true);
    try{
      const pool=await api<Pool>('/api/research/shape-pool',p);
      if(id!==revision.current)return;
      if(pool.reference?.symbol!==p.symbol||!pool.dates?.length||!Array.isArray(pool.results))throw new Error('扫描结果不完整，请重新扫描。');
      const next={params:p,pool};
      setDiff(comparison(next,prior.current));prior.current=next;setRun(next);setStock(pool.results[0]);
    }catch(e){
      if(id===revision.current)setError(e instanceof Error&&!(e instanceof TypeError||e instanceof SyntaxError)?e.message:'扫描服务暂不可用，请稍后重试。');
    }finally{if(id===revision.current)setBusy(false);}
  }
  function field(key:keyof typeof ranges){
    const [label,min,max]=ranges[key];
    return <label>{label}<input type="number" inputMode="numeric" min={min} max={max} placeholder={`${min}–${max}`} value={Number.isNaN(params[key])?'':params[key]} onChange={e=>edit({[key]:e.target.valueAsNumber})}/></label>;
  }
  const context=[`当前研究卡片：${JSON.stringify(params)}`,run?`${run.pool.start} 至 ${run.pool.asOf}，覆盖 ${run.pool.covered}/${run.pool.universe}，匹配 ${run.pool.matched}。原型 ${facts(run.pool.reference)}。${stock?`选中 ${facts(stock)}，相似分 ${stock.score.toFixed(1)}。`:'无候选。'}${diff}${run.pool.warnings.join('；')}`:'当前条件尚无有效扫描结果。'].join('\n');
  return <div className="sp-workspace">
    <p>以一只股票为原型，在沪深 A 股中找结构或走势相近的候选。</p>
    <form className="rs-panel" noValidate onSubmit={e=>{e.preventDefault();if(!busy)void scan(params);}}>
      <fieldset disabled={busy}>
        <div className="rs-row"><h2>研究卡片</h2><button type="button" onClick={()=>edit(template)}>瑞芯微模板</button></div>
        <div className="sp-fields">
          <label>原型代码<input inputMode="numeric" maxLength={6} value={params.symbol} onChange={e=>edit({symbol:e.target.value.trim()})}/></label>
          {field('days')}
          <label>匹配方式<select value={params.mode} onChange={e=>edit({mode:e.target.value as Params['mode']})}>{Object.entries(modes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
          <label>所处阶段<select aria-label="所处阶段" value={params.stage} onChange={e=>edit({stage:e.target.value as Params['stage']})}>{Object.entries(stages).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
          {params.mode==='logic'&&<>{field('minTouches')}{field('maxDrift')}</>}
          {field('edge')}{field('limit')}
        </div>
        <details className="sp-help"><summary>指标怎么算</summary><p>{params.mode==='logic'?'上下沿分别统计独立触碰次数，限制窗口首尾拟合趋势的绝对漂移。相似分比较箱体宽度、漂移、触碰次数和当前位置。':'按归一化收盘路径的均方根距离排序，不限制触碰次数和漂移。'}边缘宽度按收盘区间的上下两端分别计算。</p></details>
        <div className="sp-actions"><button type="button" onClick={()=>{
          const message=invalid(params);
          if(message){setNotice('');setError(message);return;}
          save([params,...saved.filter(s=>keys.some(k=>s[k]!==params[k]))].slice(0,10),'条件已保存到本机。');
        }}>保存条件</button><button type="submit" className="rs-primary">{busy?'扫描中…':'扫描股票池'}</button></div>
        {saved.length>0&&<details><summary>本机已保存 · {saved.length} / 10</summary>{saved.map((s,i)=><div className="sp-saved" key={i}>
          <span>{describe(s)}</span><button type="button" onClick={()=>edit(s)}>载入</button><button type="button" onClick={()=>void scan(s)}>重新扫描</button><button type="button" onClick={()=>save(saved.filter(v=>v!==s),'已删除本机条件。')}>删除</button>
        </div>)}</details>}
      </fieldset>
      {(busy||notice)&&<p role="status">{busy?'正在核对交易日和有效样本，扫描不调用模型…':notice}</p>}
      {error&&<p role="alert">{error}</p>}
    </form>
    {run&&<Results run={run} stock={stock} select={setStock} diff={diff}/>}
    <ShapeDiscussion context={context} onApply={edit}/>
  </div>;
}

export default function ShapePool(){
  const user=useAuth().data?.user;
  return user?<Workspace key={user.id} storageKey={`shape-pool-v1:${user.id}`}/>:<p role="alert">请先登录后再使用研究室。</p>;
}
