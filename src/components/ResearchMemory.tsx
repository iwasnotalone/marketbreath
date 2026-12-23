import { Button, Textarea } from './ui/controls';
import {useEffect,useRef,useState} from 'react';
import RecallPanel from './RecallPanel';
import {useIsMutating,useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import '../pages/agent-insights.css';

type Memory={text:string;updatedAt:string|null};
async function request(method:'GET'|'PUT'|'DELETE',text?:string,signal?:AbortSignal):Promise<Memory>{
  const response=await fetch('/api/research/memory',{
    method,signal,cache:'no-store',headers:{'X-App-Request':'stock-web',...(method==='PUT'?{'Content-Type':'application/json'}:{})},
    body:method==='PUT'?JSON.stringify({text}):undefined,
  });
  if(response.status===401)throw new Error('登录已失效，请重新登录');
  if(response.status===403)throw new Error('当前账号没有研究记忆权限');
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'请求失败，请重试');
  return data;
}

export default function ResearchMemory({userId,recall}:{userId:string;recall?:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  const client=useQueryClient();
  const queryKey=['research-memory',userId];
  const [open,setOpen]=useState(false);
  const [draft,setDraft]=useState<string>();
  const memory=useQuery({queryKey,enabled:open,retry:false,gcTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false,
    queryFn:({signal})=>request('GET',undefined,signal)});
  const update=useMutation({
    mutationFn:(value:string|null)=>value===null?request('DELETE'):request('PUT',value),
    onSuccess:data=>{client.setQueryData(queryKey,data);setDraft(undefined);},
  });
  const text=draft??memory.data?.text??'';
  const count=Array.from(text).length;
  const savingRecall=useIsMutating({mutationKey:['research-recall',userId]});
  const busy=update.isPending||savingRecall>0;
  useEffect(()=>{if(open)dialog.current?.showModal();},[open]);
  return <>
    <Button className="memory-trigger" aria-haspopup="dialog" onClick={()=>setOpen(true)}>研究记忆</Button>
    {open&&<dialog className="memory-editor" aria-label="研究记忆" ref={dialog} onCancel={e=>{if(busy)e.preventDefault();}} onClose={()=>{setOpen(false);setDraft(undefined);update.reset();}}>
      <div className="memory-row"><h2>研究记忆</h2><Button className="refresh" disabled={busy} onClick={()=>dialog.current?.close()}>关闭</Button></div>
      <p>写下希望在后续研究中沿用的偏好，例如关注周期或风险偏好。请勿填写敏感信息。</p>
      {open&&(memory.isFetching?<p role="status">正在读取记忆…</p>:memory.error?<p role="alert">{memory.error.message} <Button className="refresh" onClick={()=>void memory.refetch()}>重试</Button></p>:memory.data&&<>
        <Textarea aria-label="研究记忆" placeholder="暂无记忆，输入 1–500 字" value={text} disabled={busy} onChange={e=>{setDraft(e.target.value);update.reset();}}/>
        <div className="memory-row muted"><span>{memory.data.updatedAt?`更新于 ${new Date(memory.data.updatedAt).toLocaleString('zh-CN')}`:'暂无记忆'}</span><span>{count}/500</span></div>
        {count>500&&<p role="alert">研究记忆不能超过 500 字</p>}
        {update.error&&<p role="alert">{update.error.message}</p>}
        {update.isSuccess&&<p role="status">{update.data.text?'记忆已保存':'记忆已清除'}</p>}
        <div className="memory-row">
          <Button className="refresh" disabled={busy||!memory.data.text} onClick={()=>{if(window.confirm('确定清除研究记忆？此操作无法撤销。'))update.mutate(null);}}>清除记忆</Button>
          <Button className="primary" disabled={busy||!text.trim()||count>500||text.trim()===memory.data.text} onClick={()=>update.mutate(text.trim())}>保存记忆</Button>
        </div>
      </>)}
      {recall&&<RecallPanel userId={userId}/>}
    </dialog>}
  </>;
}
