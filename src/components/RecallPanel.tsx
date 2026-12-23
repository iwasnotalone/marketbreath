import { Button, Card, Input, Textarea } from './ui/controls';
import {useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import '../pages/recall.css';

type Item={id:string;kind:'preference'|'episode';text:string;updatedAt:string;expiresAt:string|null};
type Recall={enabled:boolean;items:Item[]};
export async function researchRequest<T>(path:string,method:'GET'|'PUT'|'DELETE',body?:object,signal?:AbortSignal):Promise<T>{
  const response=await fetch(`/api/research/${path}`,{
    method,signal,cache:'no-store',headers:{'X-App-Request':'stock-web',...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,
  });
  if(response.status===401)throw new Error('登录已失效，请重新登录');
  if(response.status===403)throw new Error('当前账号没有操作权限');
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'请求失败，请重试');
  return data;
}

export default function RecallPanel({userId}:{userId:string}){
  const client=useQueryClient();
  const queryKey=['research-recall',userId];
  const [draft,setDraft]=useState<{id:string;text:string}>();
  const recall=useQuery({queryKey,retry:false,gcTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false,
    queryFn:({signal})=>researchRequest<Recall>('recall','GET',undefined,signal)});
  const update=useMutation({mutationKey:queryKey,
    mutationFn:({id,body}:{id?:string;body?:{enabled:boolean}|{text:string}})=>
      researchRequest<Recall>(id?`recall/${encodeURIComponent(id)}`:'recall',body?'PUT':'DELETE',body),
    onSuccess:data=>{client.setQueryData(queryKey,data);setDraft(undefined);},
  });
  const busy=update.isPending;
  const count=Array.from(draft?.text??'').length;
  const data=recall.data;
  return <Card className="recall-panel" aria-label="自动记忆">
    <div className="memory-row"><strong>自动记忆</strong>
      {data&&<label><Input type="checkbox" role="switch" aria-label="自动记忆" checked={data.enabled} disabled={busy||!!draft}
        onChange={e=>update.mutate({body:{enabled:e.target.checked}})}/> {data.enabled?'已开启':'未开启'}</label>}
    </div>
    <p>默认关闭。开启后，从成功回答的问题中记录研究偏好和关注的股票，供后续分析使用。关闭不等于清空。</p>
    {recall.isPending&&<p role="status">正在读取自动记忆…</p>}
    {recall.error&&<p role="alert">{recall.error.message} <Button className="refresh" onClick={()=>void recall.refetch()}>重试</Button></p>}
    {data?.items.map(item=><div className="recall-item" key={item.id}>
      <small>{item.kind==='preference'?'研究偏好':'研究主题'}{item.expiresAt&&` · ${new Date(item.expiresAt).toLocaleDateString('zh-CN')} 到期`}</small>
      {draft?.id===item.id?<>
        <Textarea aria-label="编辑自动记忆" value={draft.text} disabled={busy} onChange={e=>{setDraft({...draft,text:e.target.value});update.reset();}}/>
        <div className="recall-actions"><span>{count}/160</span>
          <Button className="refresh" disabled={busy} onClick={()=>{setDraft(undefined);update.reset();}}>取消</Button>
          <Button className="primary" disabled={busy||!draft.text.trim()||count>160||draft.text.trim()===item.text}
            onClick={()=>update.mutate({id:item.id,body:{text:draft.text.trim()}})}>保存修改</Button>
        </div>
      </>:<><p>{item.text}</p><div className="recall-actions">
        <Button className="refresh" disabled={busy||!!draft} onClick={()=>{setDraft({id:item.id,text:item.text});update.reset();}}>编辑</Button>
        <Button className="refresh" disabled={busy||!!draft} onClick={()=>{if(window.confirm('确定删除这条自动记忆？'))update.mutate({id:item.id});}}>删除</Button>
      </div></>}
    </div>)}
    {data&&(data.items.length?<Button className="refresh" disabled={busy||!!draft} onClick={()=>{if(window.confirm('确定清空全部自动记忆？手动记忆不受影响。'))update.mutate({});}}>清空自动记忆</Button>:<p>暂无自动记忆</p>)}
    {update.error&&<p role="alert">{update.error.message}</p>}
  </Card>;
}
