import {useEffect,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import CreditBalance from '../components/CreditBalance';
import {api,useJob,type Job} from '../research';
import './shape-discussion.css';

const changes=z.strictObject({
  symbol:z.string().regex(/^(?:000|001|002|003|300|301|600|601|603|605|688)\d{3}$/),
  days:z.int().min(30).max(180), mode:z.enum(['logic','path']),
  stage:z.enum(['any','same','lower','middle','upper']), minTouches:z.int().min(1).max(6),
  maxDrift:z.int().min(1).max(50), edge:z.int().min(5).max(30),
}).partial();
type Patch=z.infer<typeof changes>;
type Props={context:string;onApply:(patch:Patch)=>void};
type Model={id:string;label:string;model:string;configured:boolean};
type Turn={question:string;answer:string};
type Reply={narrative:string};
const stages={下沿:'lower',上沿:'upper',中部:'middle',中间:'middle',同位置:'same',全部:'any'} as const;
const labels={symbol:'原型股票',days:'交易日数',stage:'当前位置',mode:'匹配方式',minTouches:'每边最少触碰次数',maxDrift:'最大趋势漂移',edge:'上下沿各占'};
const values:Record<string,string>={lower:'下沿',upper:'上沿',middle:'中部',same:'与原型相同',any:'不限',logic:'箱体逻辑',path:'价格形状'};

export function quickAdjustment(text:string):Patch|null {
  const patch:Patch={};
  for(const part of text.trim().replace(/\s+/g,'').replace(/[。！]$/,'').split(/[，,、；;]|并且/)){
    const days=part.match(/^(?:最近|近|改为|改成|看最近)(\d{1,3})(?:个)?(?:交易日|天|日)$/);
    const stage=part.match(/^(?:只看|仅看|筛选|看)?(下沿|上沿|中部|中间|同位置|全部)$/);
    if(days&&patch.days===undefined)patch.days=Number(days[1]);
    else if(stage&&!patch.stage)patch.stage=stages[stage[1] as keyof typeof stages];
    else return null;
  }
  return changes.safeParse(patch).data??null;
}

function readSuggestion(answer:string){
  // Only complete, trailing JSON is actionable. Never parse streamed tokens.
  const match=answer.match(/```json\s*([^`]+)```\s*$/i)??answer.match(/(?:^|\n)\s*(\{[^{}]+\})\s*$/);
  if(!match)return {answer};
  try{
    const patch=changes.parse(JSON.parse(match[1]));
    if(Object.keys(patch).length)return {answer:answer.slice(0,match.index).trim()||'建议调整筛选条件。',patch};
  }catch{/* Invalid content is inert text. */}
  return {answer:answer+'\n条件建议未通过校验，未应用。'};
}

function prompt(question:string,context:string){
  // The chat resolver treats multiple six-digit codes as a request for clarification.
  let first=true;
  const summary=context.slice(0,900).replace(/(?<!\d)\d{6}(?!\d)/g,code=>{
    if(first){first=false;return code;}
    return code.slice(0,3)+' '+code.slice(3);
  });
  return `${question}\n以形选股，当前条件和扫描摘要（候选代码可能分组显示）：${summary}\n请用自然语言讨论依据和局限，不编造行情，不执行代码。如需调整，可在末尾附一个 json 代码块（用三个反引号加 json 标记），只写变更字段的扁平对象，不要注释。可选字段：symbol 沪深六位代码字符串，days 交易日整数30-180，mode logic箱体逻辑/path归一化形状，stage any不限/same同位置/lower下沿/middle中部/upper上沿，minTouches 每边触碰次数整数1-6，maxDrift 最大绝对漂移百分数1-50，edge 每侧边缘百分数5-30。`;
}

export default function ShapeDiscussion({context,onApply}:Props){
  const client=useQueryClient();
  const [conversationId]=useState(()=>crypto.randomUUID?.());
  const [choice,setChoice]=useState('deepseek');
  const capabilities=useQuery({queryKey:['research-capabilities'],queryFn:()=>api<{models?:Model[]}>('/api/research/capabilities')});
  const models=capabilities.data?.models??[];
  const provider=models.find(m=>m.configured&&m.id===choice)??models.find(m=>m.configured);
  const [text,setText]=useState('');
  const [turns,setTurns]=useState<Turn[]>([]);
  const [sending,setSending]=useState(false);
  const [active,setActive]=useState<{id:string;question:string;context:string}|null>(null);
  const [preview,setPreview]=useState<{patch:Patch;context:string}|null>(null);
  const [notice,setNotice]=useState('');
  const live=useJob<Reply>(active?.id??null);
  const busy=sending||!!active;
  useEffect(()=>{
    const job=live.job;
    if(!active||job?.id!==active.id||live.busy)return;
    const {answer,patch}=job.status==='completed'&&job.result?.narrative
      ?readSuggestion(job.result.narrative):{answer:job.error||'未收到有效回复，请重新提问。'};
    setTurns(old=>[...old,{question:active.question,answer}]);
    if(patch)setPreview({patch,context:active.context});
    setActive(null);
    void client.invalidateQueries({queryKey:['credits']});
    void client.invalidateQueries({queryKey:['research-conversations']});
    void client.invalidateQueries({queryKey:['research-conversation',conversationId]});
  },[active,live.job,live.busy,client,conversationId]);

  async function send(){
    const question=text.trim();
    if(!question||busy||!provider)return;
    if(!conversationId){setNotice('请使用 HTTPS 或本机地址开启 AI 会话。');return;}
    setSending(true);setNotice('');setPreview(null);
    try{
      const job=await api<Job<Reply>>('/api/research/chat',{conversationId,modelProvider:provider.id,question:prompt(question,context)});
      setActive({id:job.id,question,context});setText('');
    }catch(e){setNotice((e as Error).message);}
    finally{setSending(false);}
  }
  function offline(){
    const patch=quickAdjustment(text);
    setPreview(patch?{patch,context}:null);
    setNotice(patch?'':'未识别快捷条件。试试“只看下沿，最近60天”（30–180 个交易日）。');
  }
  return <section className="panel shape-discussion" aria-label="形态讨论">
    <h2>讨论选股条件</h2>
    <p className="muted">本地调整不调用模型。发送给 AI 时会附上当前条件和扫描摘要，并使用股票分析额度。</p>
    {turns.map(({question,answer},index)=><article key={index}><strong>{question}</strong><p>{answer}</p></article>)}
    {sending&&<p role="status">正在发送…</p>}
    {active&&<article><strong>{active.question}</strong>{live.error?<p role="alert">{live.error.message} <button type="button" onClick={()=>void client.invalidateQueries({queryKey:['job',active.id]})}>重新读取回复</button></p>:<p role="status">{live.stream||live.messages.at(-1)||'正在讨论…'}</p>}</article>}
    {preview&&(preview.context!==context?<p role="status">条件或结果已变化，请重新提出调整。</p>:<div className="shape-preview">
      <strong>待确认的条件变更</strong>
      <ul>{Object.entries(preview.patch).map(([key,value])=><li key={key}>{labels[key as keyof Patch]}改为：{values[value]??value}{key==='edge'||key==='maxDrift'?'%':''}</li>)}</ul>
      <div className="shape-controls"><button type="button" className="primary" onClick={()=>{onApply(preview.patch);setPreview(null);setNotice('条件已更新，请重新扫描股票池。');}}>确认应用</button>
      <button type="button" className="refresh" onClick={()=>setPreview(null)}>放弃修改</button></div>
    </div>)}
    <textarea aria-label="讨论选股条件" rows={3} maxLength={750} placeholder="只看下沿，最近60天；或向 AI 提问" value={text} disabled={busy} onChange={e=>{setText(e.target.value);setPreview(null);setNotice('');}}/>
    <div className="shape-controls">
      <button type="button" className="refresh" disabled={busy||!text.trim()} onClick={offline}>本地快捷调整</button>
      <select aria-label="讨论模型" disabled={busy||!provider} value={provider?.id??''} onChange={e=>setChoice(e.target.value)}>
        {!provider&&<option value="">{capabilities.isPending?'读取模型中…':'暂无可用模型'}</option>}
        {models.map(m=><option key={m.id} value={m.id} disabled={!m.configured}>{m.label} · {m.model}{!m.configured?'（未配置）':''}</option>)}
      </select>
      <button type="button" className="primary" disabled={!provider||busy||!text.trim()} onClick={()=>void send()}>发送给 AI</button>
    </div>
    {notice&&<p role="status">{notice}</p>}
    {capabilities.error&&<p role="alert">{capabilities.error.message} <button type="button" onClick={()=>void capabilities.refetch()}>重试加载模型</button></p>}
    <CreditBalance/>
  </section>;
}
