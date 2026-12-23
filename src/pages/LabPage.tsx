import { Button, Card, Table, Textarea } from '../components/ui/controls';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useAuth} from '../auth';
import './lab.css';

// 「AI 实验室」：纯对话。界面上没有任何参数选择框——参数、口径、代码都在 AI 里面，
// 用户只打字。模型输出只可能是「追问」或「研究方案」；生成脚本与执行是用户点「开始研究」
// 之后才发生的独立动作，代码绝不自动执行。
// 契约见 docs/ai-quant-lab.md 与 server/lab.mjs；类型只描述界面用到的字段，不透传代码。

type Provider='deepseek'|'chatgpt';
type Unit=''|'%'|'%p'|'元'|'倍'|'笔'|'天'|'只'|'次'|'份';
type Plan={market?:{turnoverTop?:number;symbols:string[];start:string;end:string};question:string;universe:string;period:string;methodology:string;outputs:string[];limits:string[];confirmed?:boolean;confirmedAt?:string|null;scriptHash?:string|null;status?:string;snapshotVersion?:string};
type ChartSeries={name?:string|null;x:unknown[];y:unknown[];label?:string|null};
type Chart={title?:string|null;chartType?:string|null;series:ChartSeries[]};
type Run={id?:string;ok:boolean;error?:string;summary?:string;notes?:string[];warnings?:string[];tables:{title:string|null;rows:unknown[][];totalRows?:number}[];charts:Chart[];durationMs?:number;ranAt?:string;plan?:{question?:string}|null;snapshotVersion?:string};
type Step={node:string;step?:number;content?:string|null;questions?:string[];plan?:Plan;run?:Run};
type Conversation={id:string;mandate?:string;plan?:Plan|null;steps:Step[];createdAt?:string};

const storageKey='lab-conversation-v1';

// 与 src/research.ts 的 api() 同一套请求头与 401 跳转，区别只在于非 2xx 时保留响应体：
// /run 的 422 也带 {run:{ok:false,error}}，只读 error 字段会把沙箱报错丢掉。
// 服务返回 HTML 网关页时给出带状态码的提示，而不是「Unexpected token」。
async function call<T>(url:string,body?:unknown):Promise<T>{
  const response=await fetch(url,body===undefined?undefined:{method:'POST',headers:{'Content-Type':'application/json','X-App-Request':'stock-web'},body:JSON.stringify(body)});
  if(response.status===401){window.location.assign('/login?next='+encodeURIComponent(window.location.pathname));throw new Error('登录状态已失效，正在跳转登录。');}
  let data:unknown=null;
  try{data=await response.json();}
  catch{data=null;}
  if(!response.ok){
    const body=data as {error?:unknown}|null;
    const message=typeof body?.error==='string'&&body.error?body.error:'请求失败（HTTP '+response.status+'），服务没有返回错误内容。';
    const error=new Error(message) as Error&{body?:unknown};
    error.body=data??undefined;
    throw error;
  }
  return data as T;
}
const errorText=(error:unknown)=>error instanceof Error&&error.message?error.message:'实验室服务暂不可用，请稍后重试。';

type Stored={id:string;provider:Provider};

function Chat(){
  const [provider,setProvider]=useState<Provider>(()=>{
    try{const saved=JSON.parse(localStorage.getItem(storageKey)||'null') as Stored|null;return saved?.provider==='chatgpt'?'chatgpt':'deepseek';}
    catch{return 'deepseek';}
  });
  const [id,setId]=useState<string|null>(()=>{
    try{const saved=JSON.parse(localStorage.getItem(storageKey)||'null') as Stored|null;return typeof saved?.id==='string'?saved.id:null;}
    catch{return null;}
  });
  const [steps,setSteps]=useState<Step[]>([]);
  const [plan,setPlan]=useState<Plan|null>(null);
  const [restoring,setRestoring]=useState(false);
  const [restoreError,setRestoreError]=useState('');
  const [question,setQuestion]=useState('');
  const [phase,setPhase]=useState<'idle'|'sending'|'fetching'|'generating'|'running'>('idle');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const toastTimer=useRef<number|undefined>(undefined);
  const scrollRef=useRef<HTMLDivElement>(null);
  const composer=useRef<HTMLTextAreaElement>(null);
  const busy=phase!=='idle';
  const hasConversation=steps.length>0;
  const turnCount=steps.filter(step=>step.node==='user').length;

  // 刷新恢复：按会话 id 读取历史步骤（执行结果来自数据库回放，不调用模型）。
  useEffect(()=>{
    if(!id){setSteps([]);setPlan(null);setRestoring(false);setRestoreError('');return;}
    let alive=true;
    setRestoring(true);setRestoreError('');
    call<{conversation:Conversation}>(`/api/research/lab/conversations/${id}`)
      .then(({conversation})=>{
        if(!alive)return;
        setSteps(Array.isArray(conversation.steps)?conversation.steps:[]);
        setPlan(conversation.plan??null);
      })
      .catch(e=>{
        if(!alive)return;
        const missing=/不存在|无权限|404|invalid/i.test(errorText(e));
        if(missing){localStorage.removeItem(storageKey);setId(null);}
        else setRestoreError(errorText(e));
      })
      .finally(()=>{if(alive)setRestoring(false);});
    return ()=>{alive=false;};
  },[id]);
  useEffect(()=>{
    if(!id)return;
    try{localStorage.setItem(storageKey,JSON.stringify({id,provider}));}
    catch{/* 本机存储不可用时只影响刷新恢复，不影响当前会话。 */}
  },[id,provider]);
  useEffect(()=>{
    const box=scrollRef.current;
    if(box)box.scrollTop=box.scrollHeight;
  },[steps,phase]);
  useEffect(()=>()=>{if(toastTimer.current)window.clearTimeout(toastTimer.current);},[]);
  const toast=(text:string)=>{
    window.clearTimeout(toastTimer.current);
    setNotice(text);
    toastTimer.current=window.setTimeout(()=>setNotice(old=>old===text?'':old),2600);
  };

  async function newConversation(mandate:string){
    const {conversation}=await call<{conversation:Conversation}>('/api/research/lab/conversations',{mandate,modelProvider:provider});
    try{localStorage.setItem(storageKey,JSON.stringify({id:conversation.id,provider}));}catch{/* 同上 */}
    setId(conversation.id);
    setSteps([]);setPlan(null);
    return conversation.id;
  }
  // 新一轮对话：提交一句话，只可能得到追问或方案，绝不触发执行。
  async function converse(text:string){
    setPhase('sending');setError('');setNotice('');
    try{
      const target=id??await newConversation(text);
      const result=await call<Step>(`/api/research/lab/conversations/${target}/messages`,{message:text,messageId:crypto.randomUUID()});
      setSteps(old=>[...old,{node:'user',content:text},result]);
      if(result.node==='plan'&&result.plan)setPlan(result.plan);else setPlan(null);
      setQuestion('');
      if(composer.current){composer.current.style.height='auto';composer.current.focus();}
    }catch(e){setError(errorText(e));}
    finally{setPhase('idle');}
  }
  function send(event:FormEvent){
    event.preventDefault();
    const text=question.trim();
    if(!text||busy||restoring)return;
    void converse(text);
  }
  // 用户点「继续补充」：只聚焦输入框，不发送、不调用任何接口。
  function supplement(){
    setNotice('');setError('');
    composer.current?.focus();
  }
  // 唯一执行入口：confirm → script → run，每一步都要用户先点「开始研究」。
  // 任何一步失败都停在那里并显示接口原文，不跳步、不显示假成功。
  async function startResearch(){
    if(!id||busy)return;
    setPhase(plan?.market&&!plan.confirmed?'fetching':'generating');setError('');setNotice('');
    try{
      const active=plan?.confirmed?plan:(await call<{plan:Plan}>(`/api/research/lab/conversations/${id}/confirm`,{confirm:true})).plan;
      setPlan(active);setPhase('generating');
      const scripted=await call<{step?:number;codeHash:string}>(`/api/research/lab/conversations/${id}/script`,{});
      setPlan({...active,scriptHash:scripted.codeHash});
      setSteps(old=>[...old,{node:'script',step:scripted.step}]);
      setPhase('running');
      // 422 也带 {run:{ok:false,error}}：先把可读的 run 结果取出来，再决定是否当作接口错误。
      let outcome:{run:Run};
      try{outcome=await call<{run:Run}>(`/api/research/lab/conversations/${id}/run`,{});}
      catch(e){
        const run=(e as {body?:{run?:Run}}).body?.run;
        if(!run||typeof run!=='object')throw e;
        outcome={run};
      }
      const run=outcome.run;
      setSteps(old=>[...old,{node:'run',run}]);
      if(!run.ok)setError(run.error?`沙箱执行失败：${run.error}`:'沙箱执行失败（接口没有返回错误详情）');
    }catch(e){
      setError(errorText(e));
      // 失败后尝试刷新真实状态（方案确认时间、脚本是否已生成），刷新失败不覆盖原始错误。
      await call<{conversation:Conversation}>(`/api/research/lab/conversations/${id}`)
        .then(({conversation})=>{setSteps(Array.isArray(conversation.steps)?conversation.steps:[]);setPlan(conversation.plan??null);})
        .catch(()=>{});
    }finally{setPhase('idle');}
  }
  function rerun(){
    if(busy)return;
    setNotice('已保留本轮结果。改写条件再发一句话，就会得到新的研究方案。');
    composer.current?.focus();
  }
  // 只有最新一张方案卡可操作。服务端替换方案时写的是 confirmed:false、scriptHash:null，
  // 所以以卡片自身的状态为准；会话级 plan 只用来补「已确认/已生成脚本」这两种服务端事实。
  const planIndex=steps.map(step=>step.node).lastIndexOf('plan');
  const latestPlan=planIndex>=0?steps[planIndex].plan??null:null;
  const pending=Boolean(id&&latestPlan&&plan&&!plan.scriptHash&&!latestPlan.scriptHash&&!steps.slice(planIndex+1).some(step=>step.node==='script'));

  return <div className="lb">
    <Card className="lb-head">
      <div>
        <h2>AI 实验室</h2>
        <p>说出一个研究想法。AI 会先追问关键条件，给出研究方案；你确认后才写代码并计算。这里没有参数表单。</p>
      </div>
      <div className="lb-head-aside">
        <span className="lb-badge" aria-hidden="true">无参数设置</span>
        {(id||hasConversation)&&<Button type="button" className="lb-ghost" disabled={busy} onClick={()=>{setId(null);setSteps([]);setPlan(null);setError('');setNotice('');setQuestion('');}}>新会话</Button>}
      </div>
    </Card>

    <div className="lb-stream" ref={scrollRef} tabIndex={0} aria-label="实验室对话记录" aria-live="polite" aria-busy={busy}>
      {restoring&&<p className="lb-status" role="status"><span className="lb-pulse" aria-hidden="true"/>正在恢复上次对话…</p>}
      {restoring&&!hasConversation&&<div className="lb-skeleton" aria-hidden="true"><p/><p/><p/></div>}
      {restoreError&&!restoring&&<p className="lb-error" role="alert">无法恢复上次对话：{restoreError}<Button type="button" className="lb-ghost" onClick={()=>{const saved=id;setId(null);window.setTimeout(()=>setId(saved),0);}}>重新加载</Button></p>}
      {!restoring&&!restoreError&&!hasConversation&&<div className="lb-intro">
        <h3>好问题不需要填表。</h3>
        <p>直接描述想验证的规律：什么现象、什么样本、算到什么程度算成功。说得含糊也没关系，AI 会追问。</p>
        <ul>
          <li>比如：涨停后第二天开盘跳空买入，持有一周，胜率和收益分布怎么样？</li>
          <li>比如：成交量连续三天萎缩到均量一半以下，之后十个交易日反弹的概率有多大？</li>
        </ul>
        <p>AI 给出的方案里写清口径、时间范围、样本和局限；你点「开始研究」才会生成脚本并在沙箱里计算，结果附带实际覆盖与运行时长。</p>
      </div>}
      {steps.map((step,index)=><StepView key={`${step.node}-${index}`} step={step} final={index===steps.length-1} index={index} latest={index===planIndex} provider={provider}
        plan={index===planIndex?{value:step.plan??null,pending,confirmed:plan?.confirmed===true||step.plan?.confirmed===true,scripted:Boolean(plan?.scriptHash)}:null}
        busy={busy} onStart={startResearch} onSupplement={supplement} onRerun={rerun}/>)}
      {phase==='sending'&&<p className="lb-status" role="status"><span className="lb-pulse" aria-hidden="true"/>正在阅读你的描述…</p>}
      {phase==='fetching'&&<p className="lb-status" role="status">正在联网获取日线并校验行情…</p>}
      {phase==='generating'&&<p className="lb-status" role="status"><span className="lb-pulse" aria-hidden="true"/>正在按方案生成分析脚本（生成后先在沙箱静态检查，不会直接执行）</p>}
      {phase==='running'&&<p className="lb-status" role="status"><span className="lb-pulse" aria-hidden="true"/>正在计算（沙箱内执行，最长 5 分钟）</p>}
    </div>

    <form className="lb-composer" onSubmit={send}>
      <div className="lb-input-row">
        <label className="lb-sr" htmlFor="lab-message">输入研究想法或回答 AI 的问题</label>
        <Textarea id="lab-message" ref={composer} rows={1} maxLength={2000} value={question} disabled={busy||restoring}
          placeholder={steps.some(step=>step.node==='questions')?'回答 AI 的问题，或补一句条件':'说说你想验证的研究，例如：缩量回踩后多久反弹？'}
          onChange={e=>{setQuestion(e.target.value);e.target.style.height='auto';e.target.style.height=`${Math.min(e.target.scrollHeight,120)}px`;}}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();const text=question.trim();if(text&&!busy&&!restoring)void converse(text);}}}/>
        <Button type="submit" className="lb-send" disabled={!question.trim()||busy||restoring}>{phase==='sending'?'发送中…':'发送'}</Button>
      </div>
      <div className="lb-meta">
        <span>{busy?'执行中，先等这一步结束':`Enter 发送 · Shift + Enter 换行 · 本会话 ${turnCount}/10 轮`}</span>
        <span>{question.length}/2000</span>
      </div>
      {error&&<p className="lb-error" role="alert">{error}</p>}
      {!error&&notice&&<p className="lb-notice" role="status">{notice}</p>}
    </form>

    <aside className="lb-aside" aria-label="实验室说明">
      <details className="lab-guide"><summary>怎么用</summary>
      <ol>
        <li>说清现象、样本、时间和你认为算成功的口径。</li>
        <li>AI 信息不够会先追问，一次最多两个问题。</li>
        <li>方案出来后再点「开始研究」，脚本才会生成并计算。</li>
        <li>结果不满意就继续说话，重新给方案再研究。</li>
      </ol></details>
      <h3>边界</h3>
      <p>确认方案后，系统按清单联网获取行情，生成 Python 脚本并运行回测。脚本计算最长 5 分钟。</p>
      <p>支持沪深 A 股、沪深 300 和中证全指日线。市场广度使用本地数据。</p>
    </aside>
  </div>;
}

function StepView({step,final,index,latest,provider,plan,busy,onStart,onSupplement,onRerun}:{
  step:Step;final:boolean;index:number;latest:boolean;provider:Provider;
  plan:{value:Plan|null;pending:boolean;confirmed:boolean;scripted:boolean}|null;busy:boolean;
  onStart:()=>void;onSupplement:()=>void;onRerun:()=>void;
}){
  switch(step.node){
    case 'user':return <article className="lb-turn lb-turn-user">
      <div className="lb-bubble">{step.content}</div>
      <span className="lb-sr">你说</span>
    </article>;
    case 'questions':return <article className="lb-turn lb-turn-ai">
      <Role kind="qa" provider={provider}/>
      <div className="lb-ai-body">
        {step.content&&!step.questions?.length&&<p className="lb-text">{step.content}</p>}
        {(step.questions?.length??0)>0?<ul className="lb-questions">{step.questions!.map((line,index)=><li key={index}>{line}</li>)}</ul>:null}
        {step.questions?.length?<p className="lb-hint">在下方直接回答即可，不用改任何设置。</p>:null}
      </div>
    </article>;
    case 'plan':{
      // 只有最新一张方案卡可能是「当前方案」；历史方案步骤没有 plan 内容，只留一句提示。
      const card=plan??{value:step.plan??null,pending:false,confirmed:false,scripted:Boolean(step.plan?.scriptHash)};
      return <article className="lb-turn lb-turn-ai">
        <Role kind="plan" provider={provider}/>
        {latest
          ?<PlanCard plan={card.value} pending={card.pending} confirmed={card.confirmed} scripted={card.scripted} busy={busy} onStart={onStart} onSupplement={onSupplement}/>
          :<p className="lb-event" role="note"><strong>研究方案</strong>{step.content?String(step.content):'此前的方案已被后续对话替换，以最新方案为准。'}</p>}
      </article>;
    }
    case 'script':return <p className="lb-event" role="note"><strong>脚本已生成并落库</strong>输出只在下一个结果块。代码不展示、不自动运行。</p>;
    case 'confirm':return <p className="lb-event" role="note">{step.content||'已确认研究方案'}</p>;
    case 'run':return step.run?<RunCard run={step.run} canRerun={final&&!busy} onRerun={onRerun}/>:null;
    default:return null;
  }
}

function Role({kind,provider}:{kind:'qa'|'plan'|'result';provider:Provider}){
  const label={qa:'追问',plan:'研究方案',result:'研究结果'}[kind];
  const model=provider==='chatgpt'?'ChatGPT':'DeepSeek';
  return <p className="lb-role"><span className="lb-role-dot" aria-hidden="true">{label[0]}</span>{`AI · ${label}`}<small>{kind==='result'?'沙箱计算':model}</small></p>;
}

function PlanCard({plan,pending,confirmed,scripted,busy,onStart,onSupplement}:{plan:Plan|null;pending:boolean;confirmed:boolean;scripted:boolean;busy:boolean;onStart:()=>void;onSupplement:()=>void}){
  if(!plan)return <div className="lb-plan"><p className="lb-hint">这张方案缺少内容，无法显示。请在下方让 AI 重新给出方案。</p></div>;
  const facts:[string,string][]=[['研究问题',plan.question],['样本范围',plan.universe],['时间范围',plan.period],['口径与方法',plan.methodology]];
  if(plan.market)facts.push(['联网日线',[plan.market.turnoverTop?'沪深最新成交额前'+plan.market.turnoverTop+'只':'',...plan.market.symbols].filter(Boolean).join('、')+'（'+plan.market.start+' 至 '+plan.market.end+'）']);
  const shownConfirmed=confirmed||plan.confirmed===true;
  const shownScripted=scripted||Boolean(plan.scriptHash);
  return <div className="lb-plan" data-testid="lab-plan">
    <dl>{facts.map(([label,value])=>value?<div key={label}><dt>{label}</dt><dd>{value}</dd></div>:null)}</dl>
    {plan.outputs?.length?<div className="lb-plan-list"><h4>产出</h4><ul>{plan.outputs.map((item,index)=><li key={index}>{item}</li>)}</ul></div>:null}
    {plan.limits?.length?<div className="lb-plan-list lb-plan-limits"><h4>已知局限</h4><ul>{plan.limits.map((item,index)=><li key={index}>{item}</li>)}</ul></div>:null}
    {pending?<div className="lb-plan-actions">
      <Button type="button" className="lb-primary" disabled={busy} onClick={onStart}>{shownConfirmed&&!busy?'重新生成并运行':'开始研究'}</Button>
      <Button type="button" className="lb-ghost" disabled={busy} onClick={onSupplement}>继续补充</Button>
      <p className="lb-hint">{busy?'正在执行，请等待这一步结束。':'点「开始研究」后按方案取数、生成脚本并执行。'}</p>
    </div>:<p className="lb-flag">{shownScripted?'这张方案的脚本已执行过，结果在下方。你可以继续说话，让 AI 基于新条件给出方案。':shownConfirmed?'这张方案已确认，正在执行。':'这张方案已被新一轮对话替换，以最新方案为准。'}</p>}
  </div>;
}

function formatValue(value:unknown,unit:Unit){
  if(value===null||value===undefined||value==='')return '—';
  if(typeof value==='boolean')return value?'是':'否';
  const n=typeof value==='number'?value:Number(value);
  if(typeof value==='string'&&value.trim()!==''&&!Number.isFinite(n))return value;
  if(!Number.isFinite(n))return '—';
  const decimals=unit==='%'||unit==='%p'?2:Math.abs(n)>=1000?0:2;
  const text=n.toLocaleString('zh-CN',{maximumFractionDigits:decimals});
  return unit===''?text:unit==='元'||unit==='倍'||unit==='笔'||unit==='天'||unit==='只'||unit==='次'||unit==='份'?`${text} ${unit}`:`${text}${unit}`;
}
// 统计输出常见的键名 → 展示单位；键名里的下划线换成空格。不认识就按原值显示。
function unitOf(header:string):Unit{
  const text=header.toLowerCase();
  if(/pct|percent|percentile|_p_?value|p_?value/.test(text))return '%';
  if(/rate|ratio|share|prob/.test(text)&&!/ratio_?avg|avg_?ratio/.test(text))return '%';
  if(/count|n$|trades|scale_?in|scale_?out|samples?/.test(text))return '笔';
  if(/days|holding/.test(text))return '天';
  if(/close|open|high|low|price/.test(text))return '元';
  if(/volume/.test(text))return '倍';
  return '';
}
function header(value:unknown,index:number){
  if(value!==null&&value!==undefined&&String(value).trim())return String(value).trim();
  return `第 ${index+1} 列`;
}
function cellText(value:unknown){return value===null||value===undefined?'':typeof value==='object'?JSON.stringify(value):String(value);}

// 表格按列推断单位：每列独立，百分比/收益列用红绿双色，正文保持墨色。
function ResultTable({table,index}:{table:Run['tables'][number];index:number}){
  const rows=Array.isArray(table.rows)?table.rows:[];
  const width=rows.reduce((max,row)=>Math.max(max,Array.isArray(row)?row.length:0),0);
  if(!rows.length||!width)return <div className="lb-table"><h4>{table.title||`表 ${index+1}`}</h4><p className="lb-hint">这张表没有数据行。</p></div>;
  const head=rows[0];
  const body=rows.slice(1);
  const units=Array.from({length:width},(_,column)=>unitOf(header(head[column],column)));
  return <div className="lb-table">
    <h4>{table.title||`表 ${index+1}`}{typeof table.totalRows==='number'&&table.totalRows>rows.length?<small>（共 {table.totalRows} 行，显示前 {rows.length} 行）</small>:null}</h4>
    <div className="lb-scroll" tabIndex={0} role="region" aria-label={`${table.title||`表 ${index+1}`} 可横向滚动`}>
      <Table>
        <thead><tr>{Array.from({length:width},(_,column)=><th key={column} scope="col">{header(head[column],column)}</th>)}</tr></thead>
        <tbody>{body.map((row,rowIndex)=>{
          const cells=Array.isArray(row)?row:[];
          return <tr key={rowIndex}>{Array.from({length:width},(_,column)=>{
            const value=cells[column];
            const unit=units[column];
            return column===0
              ?<th key={column} scope="row">{cellText(value)||'—'}</th>
              :<td key={column} className={unit==='%'?'lb-num':undefined}>{formatValue(value,unit)}</td>;
          })}</tr>;
        })}</tbody>
      </Table>
    </div>
  </div>;
}

// 图表：结果里有 chart 数据才画，没有就不画。只描点，不做平滑与补值。
function ChartView({chart,index}:{chart:Chart;index:number}){
  const series=(chart.series??[]).filter(item=>Array.isArray(item.x)&&Array.isArray(item.y)).map(item=>{
    const points=item.x.map((x,position)=>({x:Number(x),y:Number(item.y[position])})).filter(point=>Number.isFinite(point.x)&&Number.isFinite(point.y));
    return {name:item.name||item.label||null,points};
  }).filter(item=>item.points.length>0);
  if(!series.length)return <div className="lb-chart"><h4>{chart.title||`图 ${index+1}`}</h4><p className="lb-hint">图表数据为空或不是数值，无法绘制。</p></div>;
  const all=series.flatMap(item=>item.points);
  const minX=Math.min(...all.map(point=>point.x)),maxX=Math.max(...all.map(point=>point.x));
  const minY=Math.min(...all.map(point=>point.y),0),maxY=Math.max(...all.map(point=>point.y),0);
  const W=600,H=220,P=6;
  const sx=(value:number)=>maxX===minX?W/2:P+(value-minX)/(maxX-minX)*(W-P*2);
  const sy=(value:number)=>maxY===minY?H/2:H-P-(value-minY)/(maxY-minY)*(H-P*2);
  const labels=[maxY,(maxY+minY)/2,minY];
  const kind=chart.chartType||'line';
  return <figure className="lb-chart">
    <figcaption>{chart.title||`图 ${index+1}`}<small>{kind==='line'?'折线':'数列'} · {series.reduce((sum,item)=>sum+item.points.length,0)} 个点 · 数值轴含 0 基准</small></figcaption>
    <div className="lb-plot"><div className="lb-axis" aria-hidden="true">{labels.map((value,i)=><span key={i}>{formatValue(Math.round(value*100)/100,'')}</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${chart.title||'结果图表'}，${series.map(item=>item.name||'数值').join('、')}`}>
        <line x1="0" x2={W} y1={sy(0)} y2={sy(0)} className="lb-zero"/>
        {series.map((item,seriesIndex)=>item.points.length===1
          ?<circle key={seriesIndex} className={`lb-series s${seriesIndex%4}`} cx={sx(item.points[0].x)} cy={sy(item.points[0].y)} r="4"/>
          :<polyline key={seriesIndex} className={`lb-series s${seriesIndex%4}`} fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" points={item.points.map(point=>`${sx(point.x)},${sy(point.y)}`).join(' ')}/>)}
      </svg>
    </div>
    {series.length>1&&<div className="lb-legend">{series.map((item,seriesIndex)=><span key={seriesIndex} className={`lb-series s${seriesIndex%4}`}>{item.name||`序列 ${seriesIndex+1}`}</span>)}</div>}
    <p className="lb-hint">横轴 {formatValue(minX,'')} 至 {formatValue(maxX,'')}，纵轴 {formatValue(minY,'')} 至 {formatValue(maxY,'')}。点数超过上限时服务端等间隔抽样，图只反映返回的数据。</p>
  </figure>;
}

function RunCard({run,canRerun,onRerun}:{run:Run;canRerun:boolean;onRerun:()=>void}){
  if(!run.ok)return <div className="lb-result lb-failed" role="alert">
    <Role kind="result" provider="deepseek"/>
    <h4>执行失败，以下为沙箱返回的错误原文</h4>
    <pre>{run.error||'（沙箱没有返回错误内容）'}</pre>
    <p className="lb-hint">失败不兜底：没有换数据、没有补值，也没有生成「完成」结果。</p>
    {run.durationMs!==undefined&&<p className="lb-foot">耗时 {(run.durationMs/1000).toFixed(1)} 秒{run.ranAt?` · ${new Date(run.ranAt).toLocaleString('zh-CN')}`:''}</p>}
  </div>;
  const tables=Array.isArray(run.tables)?run.tables:[];
  const charts=Array.isArray(run.charts)?run.charts:[];
  return <div className="lb-result" data-testid="lab-result">
    <Role kind="result" provider="deepseek"/>
    {run.summary?<p className="lb-summary">{run.summary}</p>:<p className="lb-hint">脚本没有输出摘要（output.summary）。</p>}
    {charts.length>0&&charts.map((chart,index)=><ChartView key={index} chart={chart} index={index}/>)}
    {tables.length>0&&tables.map((table,index)=><ResultTable key={index} table={table} index={index}/>)}
    {run.notes?.length?<ul className="lb-notes">{run.notes.map((note,index)=><li key={index}>{note}</li>)}</ul>:null}
    {run.warnings?.length?<div className="lb-warnings">{run.warnings.map((warning,index)=><p key={index} role="note">{warning}</p>)}</div>:null}
    <div className="lb-foot">
      <span>{run.durationMs!==undefined?`耗时 ${(run.durationMs/1000).toFixed(1)} 秒`:'耗时未知'}{run.ranAt?` · ${new Date(run.ranAt).toLocaleString('zh-CN')}`:''}{run.snapshotVersion?` · 数据快照 ${run.snapshotVersion.slice(0,8)}`:''}</span>
      <Button type="button" className="lb-ghost" disabled={!canRerun} onClick={onRerun}>重新研究</Button>
    </div>
    <p className="lb-hint">结果来自沙箱对已绑定代码与数据快照的实际计算，绑定不一致时服务端会拒绝执行。结论不代表未来收益。</p>
  </div>;
}

export default function LabPage(){
  const user=useAuth().data?.user;
  return user?<Chat key={user.id}/>:<p role="alert" className="lb-error">请先登录后再使用 AI 实验室。</p>;
}
