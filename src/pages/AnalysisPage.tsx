import { Button, Input, NativeSelect, Textarea } from '../components/ui/controls';
import AnswerRating from '../components/AnswerRating';
import ResearchMemory from '../components/ResearchMemory';
import {ArrowUp,Check,Copy,Ellipsis,PanelLeft,Plus,RotateCcw,Square,SquarePen,WandSparkles,X} from 'lucide-react';
import {DropdownMenu} from 'radix-ui';
import {Conversation,ConversationContent,ConversationScrollButton} from '../components/ai-elements/conversation';
import {localStrategies,useChatStrategy} from '../components/ChatStrategy';
import '../components/chat-minimal.css';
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
type HistoryItem={id:string;title:string;context:Record<string,unknown>};
type Thread={conversation:HistoryItem|null;jobs:Job<Reply>[]};
const pending=(j:Job<Reply>)=>['queued','running','cancel_requested'].includes(j.status);
const LabPage=lazy(()=>import('./LabPage'));
export default function AnalysisPage(){
  const {search}=useLocation();
  if(new URLSearchParams(search).get('lab')==='reverse'){
    return <div className="shell"><Header/><main className="research-lab">
      <h1>AI 量化研究室</h1>
      <LabPage/>
    </main></div>;
  }
  return <AnalysisChat/>;
}
function AnalysisChat(){
  const userId=useAuth().data!.user!.id;const storageKey=`research-conversation-${userId}`;
  const [id,setId]=useState(()=>{const saved=localStorage.getItem(storageKey);return saved&&/^[\da-f-]{36}$/i.test(saved)?saved:crypto.randomUUID();});
  const [showHistory,setShowHistory]=useState(false);
  const [historySearch,setHistorySearch]=useState('');
  const list=useQuery({queryKey:['research-conversations'],queryFn:()=>api<{conversations:HistoryItem[]}>('/api/research/conversations')});
  useEffect(()=>{if(!showHistory)return;function outside(event:PointerEvent){if(!(event.target instanceof Element)||event.target.closest('#chat-history,[aria-controls="chat-history"]'))return;setShowHistory(false);}function escape(event:KeyboardEvent){if(event.key==='Escape'){setShowHistory(false);document.querySelector<HTMLButtonElement>('[aria-controls="chat-history"]')?.focus();}}document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};},[showHistory]);
  useEffect(()=>localStorage.setItem(storageKey,id),[id,storageKey]);
  const navigate=useNavigate();
  const {search}=useLocation();
  const [strategyBusy,setStrategyBusy]=useState(false);
  const drafts=showHistory?localStrategies(userId):[];
  const select=(next:string,resume=false)=>{
    if(strategyBusy)return;
    const params=new URLSearchParams(search);
    params.delete('sourceJobId');params.delete('strategy');
    if(resume)params.set('strategy','1');
    if(search||resume)void navigate({search:params.toString()},{replace:true});
    setId(next);setShowHistory(false);};
  const newChat=()=>select(crypto.randomUUID());
  return <div className="shell analysis-shell"><Header/><main className="chat-layout minimal-chat">
    <div className="chat-nav">
      <Button className="chat-icon" title="历史对话" aria-label="历史对话" aria-expanded={showHistory} aria-controls="chat-history" onClick={()=>setShowHistory(!showHistory)}><PanelLeft/></Button>
      <Button className="chat-icon" title="新对话" aria-label="新对话" disabled={strategyBusy} onClick={newChat}><SquarePen/></Button>
    </div>
    {showHistory&&<aside id="chat-history" className="chat-sidebar is-open" aria-label="历史对话">
      <Input autoFocus className="history-search" aria-label="搜索历史对话" placeholder="搜索对话…" value={historySearch} onChange={e=>setHistorySearch(e.target.value)}/>
      <div className="history-list">{drafts.filter(c=>c.title.toLowerCase().includes(historySearch.toLowerCase())).map(c=><Button key={'draft-'+c.id} onClick={()=>select(c.id,true)}>{c.title}</Button>)}{list.data?.conversations.filter(c=>c.title.toLowerCase().includes(historySearch.toLowerCase())).map(c=><Button key={c.id} title={c.title} aria-current={id===c.id?'true':undefined} className={id===c.id?'selected':''} onClick={()=>select(c.id)}>{c.title}</Button>)}</div>{list.data&&!list.data.conversations.length&&<p className="muted">开始对话后，记录会保存在这里。</p>}{list.error&&<p role="alert">历史对话加载失败</p>}</aside>}
    <ConversationView key={id} id={id} onBusy={setStrategyBusy}/>
  </main></div>;
}
import {pricePlan} from '../pricePlan';
function requestsStrategy(text:string){
  if(pricePlan(text))return true;
  // 否定生成动作和描述策略约束是两回事；问句也可以是明确的请求。
  if (/(?:不要|不必|不用|无需|别|禁止|不想|不需要|暂不|先不|不能)(?:再|直接|帮我|给我|为我|去|继续|自动|\s)*(?:生成|编写|写|制定|创建|设计|做)/.test(text.replace(/能不能/g, '能否'))) return false;
  if (/怎么|如何|为什么|为何|怎样|教程|原理/.test(text)) return false;
  text = text.replace(/^(?:请问)?(?:能不能|能否|可否|可不可以|可以|能)\s*/, '');
  return /(?:^|[，。；,;\s]|帮我|给我|为我|请|我要|我想)(?:帮我|给我|为我)?(?:生成|编写|写|制定|创建|设计|做)(?:一?[个套份条])?[^，。；,;]{0,36}策略/.test(text);
}
function sourceText(job:Job<Reply>){
  return `请根据以下分析提取策略。股票代码：${job.input.symbol||'待确定'}。\n${job.result?.narrative||job.input.question||''}`.slice(0,6000);
}
function ConversationView({id,onBusy}:{id:string;onBusy:(value:boolean)=>void}){
  const client=useQueryClient();
  const [modelProvider,setModelProvider]=useState('deepseek');
  const userId=useAuth().data!.user!.id;
  const capabilities=useQuery({queryKey:['research-capabilities',userId],queryFn:()=>api<{researchMemory?:boolean;recall?:boolean;answerRating?:boolean;knowledge?:boolean;knowledgeIndexing?:boolean;models?:{id:string;label:string;model:string;configured:boolean}[]}>('/api/research/capabilities')});
  const thread=useQuery({queryKey:['research-conversation',id],queryFn:()=>api<Thread>(`/api/research/conversations/${id}`),refetchInterval:q=>q.state.data?.jobs.some(pending)?2000:false});

  const [localJob,setLocalJob]=useState<Job<Reply>|null>(null);
  const jobs=thread.data?.jobs||[];
  const active=jobs.find(pending)||localJob;
  const live=useJob<Reply>(active?.id||null);
  const turns=[...jobs];if(localJob&&!turns.some(j=>j.id===localJob.id))turns.push(localJob);
  const displayed=turns.map(j=>live.job?.id===j.id?live.job:j);
  const busy=displayed.some(pending);
  const [question,setQuestion]=useState(()=>sessionStorage.getItem(`chat-draft-${id}`)||'');const [sending,setSending]=useState(false);const [error,setError]=useState('');
  const [symbol,setSymbol]=useState('');const [asOf,setAsOf]=useState(today());const [capital,setCapital]=useState(100000);const [risk,setRisk]=useState(0.5);
  const hydrated=useRef(false);const composer=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{if(question)sessionStorage.setItem(`chat-draft-${id}`,question);else sessionStorage.removeItem(`chat-draft-${id}`);},[question,id]);
  useEffect(()=>{
    const box=composer.current;
    if(box?.value)box.style.height=`${Math.min(box.scrollHeight,120)}px`;
  },[]);
  useEffect(()=>{if(thread.data&&!hydrated.current){const c=thread.data.conversation?.context;setModelProvider(String(c?.modelProvider||'deepseek'));setSymbol(String(c?.symbol||''));setAsOf(String(c?.asOf||today()));setCapital(Number(c?.capital||100000));setRisk(Number(c?.riskPct||0.5));hydrated.current=true;}},[thread.data]);
  const strategy=useChatStrategy({userId,conversationId:id,modelProvider,symbol,context:turns.map(j=>String(j.input.question)).join('\n')});
  useEffect(()=>onBusy(strategy.busy),[strategy.busy,onBusy]);
  const {search}=useLocation();
  const params=new URLSearchParams(search);
  const source=params.get('sourceJobId');
  const draft=params.get('strategy')==='1';
  const sourceJob=useQuery({queryKey:['strategy-source',userId,source],enabled:Boolean(source),retry:false,
    queryFn:()=>api<Job<Reply>>(`/api/research/jobs/${encodeURIComponent(source!)}`)});
  const {key:locationKey}=useLocation();
  const opened=useRef('');
  useEffect(()=>{
    if(!thread.data||opened.current===locationKey||(!draft&&!source)||(source&&!sourceJob.data))return;
    opened.current=locationKey;
    strategy.start();
    if(source&&sourceJob.data)setQuestion(old=>old||sourceText(sourceJob.data).slice(0,2000));
  },[thread.data,locationKey,draft,source,sourceJob.data,strategy]);
  const empty=!turns.length&&!strategy.active&&!thread.error&&!sourceJob.error;
  const locked=busy||sending||strategy.busy||!thread.data||Boolean(source&&sourceJob.isLoading);
  async function send(text=question){
    if(!text.trim()||locked)return;
    setSending(true);setError('');
    try{
      if(strategy.active||requestsStrategy(text.trim()))await strategy.submit(text.trim());
      else{
        const job=await api<Job<Reply>>('/api/research/chat',{question:text.trim(),conversationId:id,modelProvider,symbol,asOf,capital,riskPct:risk});
        setLocalJob(job);
        if(job.input.symbol)setSymbol(String(job.input.symbol));
        void client.invalidateQueries({queryKey:['research-conversation',id]});
        void client.invalidateQueries({queryKey:['research-conversations']});
      }
      if(text===question){setQuestion('');if(composer.current)composer.current.style.height='auto';}
      composer.current?.focus();
    }catch(e){setError((e as Error).message);}finally{setSending(false);}
  }
  async function cancel(jobId:string){try{await api(`/api/research/jobs/${jobId}/cancel`,{});void client.invalidateQueries({queryKey:['job',jobId]});}catch(e){setError((e as Error).message);}}
  return <section className={`chat-main ${empty?'is-empty':''}`} aria-label="AI 对话">
    {!empty&&<Conversation className="chat-flow" aria-label="对话记录">
      <ConversationContent className="chat-feed">
        {sourceJob.error&&<p role="alert">{sourceJob.error.message}</p>}
      {thread.isPending&&<p className="muted">正在恢复对话…</p>}{thread.error&&<p role="alert" className="form-error">{thread.error.message}<Button className="text-button" onClick={()=>void thread.refetch()}>重新加载</Button></p>}
      {displayed.map(j=>{const isLive=j.id===live.job?.id;const result=j.result;const stream=isLive&&pending(j)?live.stream:'';return <article className="chat-turn" key={j.id}><div className="user-message">{String(j.input.question)}</div><div className="chat-assistant"><span className="chat-role">{result?.aiMode==='chatgpt'||(stream&&j.input.modelProvider==='chatgpt')?'ChatGPT · gpt-6-astra':result?.aiMode==='deepseek'||stream?'DeepSeek':pending(j)?'研究助手 · 回复中':result?.aiMode==='rules'?'研究助手 · 程序提示':'研究助手'}</span><div className="chat-markdown"><Markdown remarkPlugins={[remarkGfm]}>{result?.narrative||stream||(pending(j)?'正在处理你的问题…':j.error||'任务已停止')}</Markdown></div>
        {pending(j)&&<p className="muted" role="status"><span className="loading-pulse" aria-hidden="true"/>{isLive?live.messages.at(-1):'等待处理'}</p>}
        {result&&'checks' in result&&<><AnalysisCard result={result}/><Evidence result={result}/></>}
        {!pending(j)&&<div className="reply-tools">
          {result?.narrative&&<CopyReply text={result.narrative}/>}
          <Button className="chat-icon" aria-label="重试这条问题" title="重试这条问题" disabled={locked||strategy.active} onClick={()=>void send(String(j.input.question))}><RotateCcw/></Button>
          {result?.narrative&&<Button className="chat-icon" aria-label="生成策略" title="生成策略" disabled={locked||strategy.active} onClick={()=>strategy.start(sourceText(j))}><WandSparkles/></Button>}
          {(capabilities.data?.knowledge||Boolean(result?.toolCalls?.length))&&<details className="reply-more">
            <summary aria-label="更多操作" title="更多操作"><Ellipsis/></summary>
            {Boolean(result?.toolCalls?.length)&&<details><summary>数据与工具（{result?.toolCalls?.length}）</summary>{result?.toolCalls?.map(t=><div key={t.callId}><strong>{t.name}</strong> · {t.status==='completed'?'已完成':'未完成'}<p className="muted">{JSON.stringify(t.arguments)}{t.result?.source?' · '+t.result.source:''}{t.result?.actualEnd||t.result?.asOf?' · '+(t.result?.actualEnd||t.result?.asOf):''}{t.error?' · '+t.error:''}</p></div>)}</details>}{capabilities.data?.knowledge&&capabilities.data.knowledgeIndexing!==false&&<Link to={`/task/${j.id}`}>查看执行记录</Link>}
            {capabilities.data?.knowledge&&j.status==='completed'&&result?.narrative?.trim()&&<GenerateStrategy jobId={j.id}/>}
          </details>}
        </div>}
        {capabilities.data?.answerRating===true&&j.status==='completed'&&result?.narrative?.trim()&&<AnswerRating key={userId} userId={userId} jobId={j.id} hasTools={Boolean(result.toolCalls?.length)}/>}
      </div></article>;})}
        {strategy.content}
        {sending&&!strategy.busy&&<p role="status" className="muted">正在发送…</p>}
      </ConversationContent>
      <ConversationScrollButton/>
    </Conversation>}
    {empty&&<h1>今天有什么交易想法？</h1>}
    <form className="minimal-composer composer-row" onSubmit={e=>{e.preventDefault();void send();}}>
      <Textarea rows={1} ref={composer} aria-label="聊天消息" placeholder="输入消息…" value={question} maxLength={2000} onChange={e=>{setQuestion(e.target.value);e.target.style.height="auto";e.target.style.height=`${Math.min(e.target.scrollHeight,120)}px`;}} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();void send();}}}/>
      <div className="composer-tools">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild><Button type="button" className="chat-icon" title="添加" aria-label="添加"><Plus/></Button></DropdownMenu.Trigger>
          <DropdownMenu.Portal><DropdownMenu.Content className="chat-options" side="top" align="start" sideOffset={8}>
            <DropdownMenu.Item disabled={locked||strategy.active} onSelect={()=>strategy.start()}><WandSparkles size={16}/>生成策略</DropdownMenu.Item>
          </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>
        <NativeSelect id="model-choice" aria-label="模型" value={modelProvider} disabled={locked} onChange={e=>setModelProvider(e.target.value)}>{(capabilities.data?.models||[{id:'deepseek',label:'DeepSeek',model:'deepseek-v4-pro',configured:true}]).map(model=><option key={model.id} value={model.id} disabled={!model.configured}>{model.label}{model.configured?'':'（未配置）'}</option>)}</NativeSelect>
        {strategy.active&&<Button type="button" className="chat-icon" title="退出策略" aria-label="退出策略" disabled={strategy.busy} onClick={strategy.exit}><X/></Button>}
        {busy?<Button type="button" className="chat-icon chat-send" aria-label="停止生成" title="停止生成" onClick={()=>void cancel(displayed.find(pending)!.id)}><Square fill="currentColor"/></Button>:
          <Button type="submit" className="chat-icon chat-send" title="发送" aria-label="发送" disabled={!question.trim()||locked}><ArrowUp/></Button>}
      </div>
      {error&&<p className="form-error" role="alert">{error}</p>}
    </form>
    {(capabilities.data?.researchMemory||Boolean(turns.length&&capabilities.data?.knowledge))&&<details className="chat-utilities">
      <summary aria-label="对话选项" title="对话选项"><Ellipsis/></summary>
      <div className="chat-options">
      {turns.length>0&&capabilities.data?.knowledge&&<SaveConversationKnowledge conversationId={id} disabled={locked}/>}
      {capabilities.data?.researchMemory===true&&<ResearchMemory key={userId} userId={userId} recall={capabilities.data.recall===true}/>}
    </div></details>}
  </section>;
}
function CopyReply({text}:{text:string}){const [status,setStatus]=useState('复制回复');const timer=useRef<ReturnType<typeof setTimeout>|null>(null);useEffect(()=>()=>{if(timer.current)clearTimeout(timer.current);},[]);async function copy(){try{await navigator.clipboard.writeText(text);setStatus('已复制 ✓');}catch{setStatus('复制失败，请选择文字复制');}if(timer.current)clearTimeout(timer.current);timer.current=setTimeout(()=>setStatus('复制回复'),2500);}return <Button className="chat-icon" title={status} aria-label={status} onClick={()=>void copy()} aria-live="polite">{status.startsWith('已')?<Check/>:<Copy/>}{status.startsWith('复制失败')&&status}</Button>;}
function AnalysisCard({result:r}:{result:Analysis}){return <div className="chat-analysis"><div className="panel-heading"><strong>{r.name} · {r.symbol}</strong><span className="badge">截至 {r.asOf}</span></div><p className="muted">{r.title} · {r.checks.filter(c=>c.passed).length}/{r.checks.length} 项通过</p><details><summary>展开行情与下一交易日条件计划</summary><div className="mini-metrics">{[['收盘',r.metrics.close],['MA20',r.metrics.ma20],['ATR14',r.metrics.atr14],['量能比',r.metrics.volumeRatio]].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div><ResearchChart dates={r.chart.map(x=>x.date)} series={[{name:'调整后收盘',values:r.chart.map(x=>x.close)},{name:'MA20',values:r.chart.map(x=>x.ma20)}]} label="股票收盘走势与20日均线"/><ul className="checks">{r.checks.map(c=><li key={c.label}><span className={c.passed?'check-pass':'check-wait'}>{c.passed?'✓':'○'}</span>{c.label}</li>)}</ul><h2>下一交易日条件计划</h2><p className="muted">不追价上限参考 {r.plan.entryCap} · 止损参考 {r.plan.stopReference} · 参考 {number(r.plan.shares)} 股</p><p className="muted">{r.plan.trigger}</p><p className="muted">{r.plan.invalidation}</p><ul className="limitations">{r.limitations.map(x=><li key={x}>{x}</li>)}</ul><p className="data-footnote">来源：{r.source} · 数据版本 {r.dataVersion.slice(0,12)}</p></details></div>;}

function Evidence({result}:{result:Analysis}){return result.ruleVersion?<details className="rule-evidence"><summary>规则依据 · {result.ruleVersions?.length?`${result.ruleVersions.length} 套已启用规则`:`v${result.ruleVersion.number}`} · {result.references?.length||0} 条证据</summary>{result.evidenceNotice&&<p>{result.evidenceNotice}</p>}{result.evidenceDegraded&&<p>{result.evidenceDegraded}</p>}<ul>{result.constraintChecks?.map(c=><li key={`${c.versionId||''}-${c.rule}`}>{({maxPositionPct:'仓位上限',requireExit:'退出条件',noLossAveraging:'禁止亏损加仓'} as Record<string,string>)[c.rule]||c.rule}：{{passed:'通过',blocked:'未通过',unknown:'无法验证'}[c.status]||c.status}{c.reason&&` · ${c.reason}`}</li>)}</ul>{result.references?.map(r=><div key={r.id}><strong>[{r.label}]</strong><blockquote>{r.content}</blockquote></div>)}</details>:null;}
