import CreditBalance from '../components/CreditBalance';
import {Link,useLocation,useNavigate} from 'react-router-dom';
import {lazy,useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {useAuth} from '../auth';
import {Header} from '../components/Header';
import ResearchChart from '../components/ResearchChart';
import GenerateStrategy from '../components/GenerateStrategy';
import SaveConversationKnowledge from '../components/SaveConversationKnowledge';
import {api,useJob,today,number,type Analysis,type Job} from '../research';

type Reply=(Analysis|{type:'message';aiMode:'rules'|'deepseek'|'chatgpt';narrative:string})&{toolCalls?:{callId:string;name:string;status:string;arguments?:Record<string,unknown>;result?:{source?:string;actualEnd?:string;asOf?:string};error?:string}[]};
type Conversation={id:string;title:string;context:Record<string,unknown>};
type Thread={conversation:Conversation|null;jobs:Job<Reply>[]};
const pending=(j:Job<Reply>)=>['queued','running','cancel_requested'].includes(j.status);
const ReverseStudyPage=lazy(()=>import('./ReverseStudyPage'));
export default function AnalysisPage(){
  const {search}=useLocation();
  const navigate=useNavigate();
  const userId=useAuth().data!.user!.id;
  const [previous,setPrevious]=useState<{userId:string;id:string}|null>(null);
  function discuss(text:string){
    const key=`research-conversation-${userId}`;
    const saved=localStorage.getItem(key);
    // A fresh conversation keeps existing drafts and unrelated stock context intact.
    setPrevious(saved&&sessionStorage.getItem(`chat-draft-${saved}`)?{userId,id:saved}:null);
    const next=crypto.randomUUID();
    sessionStorage.setItem(`chat-draft-${next}`,text);
    localStorage.setItem(key,next);
    navigate('/analysis');
  }
  if(new URLSearchParams(search).get('lab')==='reverse')return <ReverseStudyPage onDiscuss={discuss}/>;
  return <AnalysisChat previous={previous?.userId===userId?previous.id:null} clearPrevious={()=>setPrevious(null)}/>;
}
function AnalysisChat({previous,clearPrevious}:{previous:string|null;clearPrevious:()=>void}){
  const userId=useAuth().data!.user!.id;const storageKey=`research-conversation-${userId}`;
  const [id,setId]=useState(()=>{const saved=localStorage.getItem(storageKey);return saved&&/^[\da-f-]{36}$/i.test(saved)?saved:crypto.randomUUID();});
  const [showHistory,setShowHistory]=useState(false);
  const [historySearch,setHistorySearch]=useState('');
  const list=useQuery({queryKey:['research-conversations'],queryFn:()=>api<{conversations:Conversation[]}>('/api/research/conversations')});
  useEffect(()=>{if(!showHistory)return;function outside(event:PointerEvent){if(!(event.target instanceof Element)||event.target.closest('#chat-history,[aria-controls="chat-history"]'))return;setShowHistory(false);}function escape(event:KeyboardEvent){if(event.key==='Escape'){setShowHistory(false);document.querySelector<HTMLButtonElement>('[aria-controls="chat-history"]')?.focus();}}document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};},[showHistory]);
  useEffect(()=>localStorage.setItem(storageKey,id),[id,storageKey]);
  const select=(next:string)=>{setId(next);setShowHistory(false);};
  return <div className="shell analysis-shell"><Header/><main className="chat-layout">

    <aside id="chat-history" className={`chat-sidebar ${showHistory?'is-open':''}`}><button className="primary" onClick={()=>select(crypto.randomUUID())}>＋ 新对话</button><p className="muted">你的研究记录</p><input className="history-search" aria-label="搜索历史对话" placeholder="搜索对话…" value={historySearch} onChange={e=>setHistorySearch(e.target.value)}/><div className="history-list">{list.data?.conversations.filter(c=>c.title.toLowerCase().includes(historySearch.toLowerCase())).map(c=><button key={c.id} title={c.title} aria-current={id===c.id?'true':undefined} className={id===c.id?'selected':''} onClick={()=>select(c.id)}>{c.title}</button>)}</div>{list.data&&!list.data.conversations.length&&<p className="muted">开始对话后，记录会保存在这里。</p>}{list.error&&<p role="alert">历史对话加载失败</p>}</aside>
    <ConversationView restoreDraft={previous?()=>{select(previous);clearPrevious();}:undefined} key={id} id={id} historyOpen={showHistory} toggleHistory={()=>setShowHistory(!showHistory)}/>
  </main></div>;
}
function ConversationView({id,historyOpen,toggleHistory,restoreDraft}:{restoreDraft?:()=>void;id:string;historyOpen:boolean;toggleHistory:()=>void}){
  const client=useQueryClient();
  const [modelProvider,setModelProvider]=useState('deepseek');
  const capabilities=useQuery({queryKey:['research-capabilities'],queryFn:()=>api<{knowledge?:boolean;knowledgeIndexing?:boolean;models?:{id:string;label:string;model:string;configured:boolean}[]}>('/api/research/capabilities')});
  const thread=useQuery({queryKey:['research-conversation',id],queryFn:()=>api<Thread>(`/api/research/conversations/${id}`),refetchInterval:q=>q.state.data?.jobs.some(pending)?2000:false});

  const [localJob,setLocalJob]=useState<Job<Reply>|null>(null);
  const jobs=thread.data?.jobs||[];
  const active=jobs.find(pending)||localJob;
  const live=useJob<Reply>(active?.id||null);
  const turns=[...jobs];if(localJob&&!turns.some(j=>j.id===localJob.id))turns.push(localJob);
  const displayed=turns.map(j=>live.job?.id===j.id?live.job:j);
  const busy=displayed.some(pending);
  const [question,setQuestion]=useState(()=>sessionStorage.getItem(`chat-draft-${id}`)||'');const [sending,setSending]=useState(false);const [error,setError]=useState('');const [showLatest,setShowLatest]=useState(false);
  const [symbol,setSymbol]=useState('');const [asOf,setAsOf]=useState(today());const [capital,setCapital]=useState(100000);const [risk,setRisk]=useState(0.5);
  const hydrated=useRef(false);const scroll=useRef<HTMLDivElement>(null);const nearBottom=useRef(true);const composer=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{if(question)sessionStorage.setItem(`chat-draft-${id}`,question);else sessionStorage.removeItem(`chat-draft-${id}`);},[question,id]);
  useEffect(()=>{
    const box=composer.current;
    if(box?.value)box.style.height=`${Math.min(box.scrollHeight,120)}px`;
  },[]);
  function prompt(text:string){setQuestion(text);composer.current?.focus();}
  useEffect(()=>{if(thread.data&&!hydrated.current){const c=thread.data.conversation?.context;setModelProvider(String(c?.modelProvider||'deepseek'));setSymbol(String(c?.symbol||''));setAsOf(String(c?.asOf||today()));setCapital(Number(c?.capital||100000));setRisk(Number(c?.riskPct||0.5));hydrated.current=true;}},[thread.data]);
  useEffect(()=>{if(nearBottom.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[thread.data,localJob,live.stream,live.job]);
  async function send(text=question){
    if(!text.trim()||busy||sending)return;setSending(true);setError('');nearBottom.current=true;
    try{const job=await api<Job<Reply>>('/api/research/chat',{question:text.trim(),conversationId:id,modelProvider,symbol,asOf,capital,riskPct:risk});setLocalJob(job);setQuestion('');if(job.input.symbol)setSymbol(String(job.input.symbol));void client.invalidateQueries({queryKey:['research-conversation',id]});void client.invalidateQueries({queryKey:['research-conversations']});if(composer.current)composer.current.style.height='auto';composer.current?.focus();}catch(e){setError((e as Error).message);}finally{setSending(false);}
  }
  async function cancel(jobId:string){try{await api(`/api/research/jobs/${jobId}/cancel`,{});void client.invalidateQueries({queryKey:['job',jobId]});}catch(e){setError((e as Error).message);}}
  return <section className="chat-main" aria-label="股票研究对话">
    <div className="chat-heading"><div className="chat-title-group"><button className="icon-button" title="历史对话" aria-label="历史对话" aria-expanded={historyOpen} aria-controls="chat-history" onClick={toggleHistory}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M4 5h16v14H4zM9 5v14"/></svg></button><div><h1>股票分析</h1><span className="muted">盘后分析{symbol?` · ${symbol}`:' · 分析、沉淀知识、生成策略'}</span></div></div><div className="rule-selector model-selector"><label htmlFor="model-choice">模型</label><select id="model-choice" value={modelProvider} disabled={busy||sending} onChange={e=>setModelProvider(e.target.value)}>{(capabilities.data?.models||[{id:'deepseek',label:'DeepSeek',model:'deepseek-v4-pro',configured:true}]).map(model=><option key={model.id} value={model.id} disabled={!model.configured}>{model.label} · {model.model}{model.configured?'':'（未配置）'}</option>)}</select></div></div>

    {turns.length>0&&capabilities.data?.knowledge&&<SaveConversationKnowledge conversationId={id} disabled={busy||sending}/>}
    <div className="chat-messages" ref={scroll} tabIndex={0} aria-label="对话记录" onScroll={()=>{const e=scroll.current;if(e){nearBottom.current=e.scrollHeight-e.scrollTop-e.clientHeight<100;setShowLatest(!nearBottom.current);}}}>
      {thread.isPending&&<p className="muted">正在恢复对话…</p>}{thread.error&&<p role="alert" className="form-error">{thread.error.message}<button className="text-button" onClick={()=>void thread.refetch()}>重新加载</button></p>}
      {!thread.isPending&&!turns.length&&<div className="chat-welcome"><div className="research-orb" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 17l5-6 4 3 7-9M15 5h5v5"/><path d="M4 5v15h16" opacity=".35"/></svg></div><div className="eyebrow">A CLEARER VIEW</div><h2>好判断，从好问题开始。</h2><p>聊一只股票，看清趋势，也看清风险。</p><div className="welcome-prompts">{[['看趋势','000338 · 潍柴动力','分析 000338，当前趋势怎么样？'],['找条件','000001 · 平安银行','分析 000001，明天有哪些入场条件？'],['查风险','300308 · 中际旭创','分析 300308，有哪些风险和止损参考？']].map(([title,detail,q])=><button key={title} onClick={()=>prompt(q)}><strong>{title} ↗</strong><span>{detail}</span></button>)}</div><p className="muted">支持自由聊天与研究探讨 · 个股行情来自 AKShare</p></div>}
      {displayed.map(j=>{const isLive=j.id===live.job?.id;const result=j.result;const stream=isLive&&pending(j)?live.stream:'';return <article className="chat-turn" key={j.id}><div className="user-message">{String(j.input.question)}</div><div className="chat-assistant"><span className="chat-role">{result?.aiMode==='chatgpt'||(stream&&j.input.modelProvider==='chatgpt')?'ChatGPT · gpt-6-astra':result?.aiMode==='deepseek'||stream?'DeepSeek':pending(j)?'研究助手 · 回复中':result?.aiMode==='rules'?'研究助手 · 程序提示':'研究助手'}</span><div className="chat-markdown"><Markdown remarkPlugins={[remarkGfm]}>{result?.narrative||stream||(pending(j)?'正在处理你的问题…':j.error||'任务已停止')}</Markdown></div>{pending(j)&&<p className="muted" role="status"><span className="loading-pulse" aria-hidden="true"/>{isLive?live.messages.at(-1):'等待处理'} <button className="text-button" onClick={()=>void cancel(j.id)}>停止生成</button></p>}{['failed','cancelled'].includes(j.status)&&<button className="refresh" disabled={busy||sending} onClick={()=>void send(String(j.input.question))}>重试这条问题</button>}{result&&'checks' in result&&<><AnalysisCard result={result}/><Evidence result={result}/></>}{Boolean(result?.toolCalls?.length)&&<details><summary>数据与工具（{result?.toolCalls?.length}）</summary>{result?.toolCalls?.map(t=><div key={t.callId}><strong>{t.name}</strong> · {t.status==='completed'?'已完成':'未完成'}<p className="muted">{JSON.stringify(t.arguments)}{t.result?.source?' · '+t.result.source:''}{t.result?.actualEnd||t.result?.asOf?' · '+(t.result?.actualEnd||t.result?.asOf):''}{t.error?' · '+t.error:''}</p></div>)}</details>}{capabilities.data?.knowledge&&capabilities.data.knowledgeIndexing!==false&&<Link to={`/task/${j.id}`}>查看执行记录</Link>} {result?.narrative&&<CopyReply text={result.narrative}/>} {capabilities.data?.knowledge&&j.status==='completed'&&result?.narrative?.trim()&&<GenerateStrategy jobId={j.id}/>}</div></article>;})}
      
      {sending&&<p role="status" className="muted">正在发送…</p>}
    </div>
    {showLatest&&<button className="jump-latest" onClick={()=>{nearBottom.current=true;setShowLatest(false);scroll.current?.scrollTo({top:scroll.current.scrollHeight,behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});}}>↓ 返回最新消息</button>}
    <form className="chat-composer" onSubmit={e=>{e.preventDefault();void send();}}>
      {restoreDraft&&<button type="button" style={{background:"transparent",color:"var(--ink)",border:"1px solid var(--line)",padding:"6px 12px",borderRadius:16,marginBottom:6}} onClick={restoreDraft}>返回原草稿</button>}
      {turns.length>0&&!busy&&<div className="chat-suggestions">{['展开讲讲你的判断','有什么反例？','这个想法该怎么验证？'].map(q=><button key={q} type="button" onClick={()=>{setQuestion(q);composer.current?.focus();}}>{q}</button>)}</div>}
      <div className="composer-row"><textarea rows={1} ref={composer} aria-label="聊天消息" placeholder="输入股票代码或研究问题…" value={question} maxLength={2000} onChange={e=>{setQuestion(e.target.value);e.target.style.height="auto";e.target.style.height=`${Math.min(e.target.scrollHeight,120)}px`;}} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();void send();}}}/><button className="primary" disabled={!question.trim()||sending||busy||!thread.data}>发送</button></div>
      <CreditBalance/><div className="composer-help"><span>Enter 发送 · Shift + Enter 换行</span><span>{question.length}/2000</span></div>{error&&<p className="form-error" role="alert">{error}</p>}
    </form>
  </section>;
}
function CopyReply({text}:{text:string}){const [status,setStatus]=useState('复制回复');const timer=useRef<ReturnType<typeof setTimeout>|null>(null);useEffect(()=>()=>{if(timer.current)clearTimeout(timer.current);},[]);async function copy(){try{await navigator.clipboard.writeText(text);setStatus('已复制 ✓');}catch{setStatus('复制失败，请选择文字复制');}if(timer.current)clearTimeout(timer.current);timer.current=setTimeout(()=>setStatus('复制回复'),2500);}return <button className="copy-reply" onClick={()=>void copy()} aria-live="polite">{status}</button>;}
function AnalysisCard({result:r}:{result:Analysis}){return <div className="chat-analysis"><div className="panel-heading"><strong>{r.name} · {r.symbol}</strong><span className="badge">截至 {r.asOf}</span></div><p className="muted">{r.title} · {r.checks.filter(c=>c.passed).length}/{r.checks.length} 项通过</p><details><summary>展开行情与下一交易日条件计划</summary><div className="mini-metrics">{[['收盘',r.metrics.close],['MA20',r.metrics.ma20],['ATR14',r.metrics.atr14],['量能比',r.metrics.volumeRatio]].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div><ResearchChart dates={r.chart.map(x=>x.date)} series={[{name:'调整后收盘',values:r.chart.map(x=>x.close)},{name:'MA20',values:r.chart.map(x=>x.ma20)}]} label="股票收盘走势与20日均线"/><ul className="checks">{r.checks.map(c=><li key={c.label}><span className={c.passed?'check-pass':'check-wait'}>{c.passed?'✓':'○'}</span>{c.label}</li>)}</ul><h2>下一交易日条件计划</h2><p className="muted">不追价上限参考 {r.plan.entryCap} · 止损参考 {r.plan.stopReference} · 参考 {number(r.plan.shares)} 股</p><p className="muted">{r.plan.trigger}</p><p className="muted">{r.plan.invalidation}</p><ul className="limitations">{r.limitations.map(x=><li key={x}>{x}</li>)}</ul><p className="data-footnote">来源：{r.source} · 数据版本 {r.dataVersion.slice(0,12)}</p></details></div>;}

function Evidence({result}:{result:Analysis}){return result.ruleVersion?<details className="rule-evidence"><summary>规则依据 · {result.ruleVersions?.length?`${result.ruleVersions.length} 套已启用规则`:`v${result.ruleVersion.number}`} · {result.references?.length||0} 条证据</summary>{result.evidenceNotice&&<p>{result.evidenceNotice}</p>}{result.evidenceDegraded&&<p>{result.evidenceDegraded}</p>}<ul>{result.constraintChecks?.map(c=><li key={`${c.versionId||''}-${c.rule}`}>{({maxPositionPct:'仓位上限',requireExit:'退出条件',noLossAveraging:'禁止亏损加仓'} as Record<string,string>)[c.rule]||c.rule}：{{passed:'通过',blocked:'未通过',unknown:'无法验证'}[c.status]||c.status}{c.reason&&` · ${c.reason}`}</li>)}</ul>{result.references?.map(r=><div key={r.id}><strong>[{r.label}]</strong><blockquote>{r.content}</blockquote></div>)}</details>:null;}