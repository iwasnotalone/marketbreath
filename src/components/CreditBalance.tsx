import { Button, Table } from './ui/controls';
import {useQuery} from '@tanstack/react-query';
import {api} from '../research';
import '../credits.css';
type Balance={remaining:number;daily:number;bonus:number;dailyLimit:number;taskLimit:number;disabled:boolean;unlimited?:boolean;models:Record<string,boolean>;records:{id:string;kind:string;model:string;status:string;reserved:number;credits:number;created_at:string}[]};
const labels:Record<string,string>={analysis:'股票分析 / 对话',strategy:'生成交易策略',summary:'提炼知识库'};
export function usePlatformBilling(){
  const capabilities=useQuery({queryKey:['research-capabilities'],queryFn:()=>api<{stack?:string}>('/api/research/capabilities')});
  return capabilities.data?.stack==='postgres';
}
export default function CreditBalance({details=false}:{details?:boolean}){
  const enabled=usePlatformBilling();
  const q=useQuery({enabled,queryKey:['credits'],queryFn:()=>api<Balance>('/api/credits'),refetchInterval:10000,retry:1});
  if(!enabled)return null;
  if(q.isPending)return <p className="muted">正在读取 AI 额度…</p>;
  if(q.error)return <p className="form-error" role="alert">AI 额度暂不可用 <Button type="button" className="text-button" onClick={()=>void q.refetch()}>重试</Button></p>;
  const d=q.data!;
  return <div className="credit-balance"><p className="credit-note">{d.disabled?'此账号的 AI 调用已暂停':d.unlimited?'个人每日次数及单任务模型调用次数不限，仍受全站及安全保护，历史使用记录保留':<>AI 剩余 <strong>{d.remaining}</strong> 次 · 每次分析、生成策略或提炼内容占用 1 次额度</>}</p>{details&&<>{!d.unlimited&&<p className="muted">每日可用 {d.dailyLimit} 次，北京时间 0 点重置，不累积；今日剩余 {d.daily} 次，额外额度 {d.bonus} 次。仅用于防止滥用，不涉及收费。开始调用模型后即计 1 次；未调用或被明确拒绝则返还额度，不因缺少 Token 用量而长期冻结。保存、浏览不占用次数，普通回测单独限制。</p>}<h3>最近使用记录</h3><div className="table-scroll"><Table><thead><tr>{['时间','功能','模型','使用次数','状态'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{d.records.map(r=><tr key={r.id}><td>{new Date(r.created_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</td><td>{labels[r.kind]||r.kind}</td><td>{r.model}</td><td>{r.status==='settled'?r.credits:`占用 ${r.reserved}`}</td><td>{{reserved:'处理中',settled:'已记录',review:'历史用量待核对'}[r.status]||r.status}</td></tr>)}</tbody></Table></div>{!d.records.length&&<p className="muted">暂无使用记录</p>}</>}</div>;
}
