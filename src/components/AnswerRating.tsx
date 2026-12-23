import { Button } from './ui/controls';
import {useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {researchRequest} from './RecallPanel';

type Props={userId:string;jobId:string;hasTools:boolean};
type Rating={useful:boolean;toolsOk:boolean|null};
type Response={rating:Rating|null};

export default function AnswerRating(props:Props){
  const [open,setOpen]=useState(false);
  return <div className="answer-rating">
    <Button className="text-button" aria-expanded={open} onClick={()=>setOpen(!open)}>评价回答</Button>
    {open&&<RatingEditor {...props}/>}
  </div>;
}

function RatingEditor({userId,jobId,hasTools}:Props){
  const client=useQueryClient();
  const queryKey=['answer-rating',userId,jobId];
  const path=`jobs/${encodeURIComponent(jobId)}/rating`;
  const query=useQuery({queryKey,retry:false,gcTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false,
    queryFn:({signal})=>researchRequest<Response>(path,'GET',undefined,signal)});
  const update=useMutation({mutationKey:queryKey,
    mutationFn:(body:Rating|null)=>researchRequest<Response>(path,body?'PUT':'DELETE',body??undefined),
    onSuccess:data=>client.setQueryData(queryKey,data),
  });
  const rating=query.data?.rating;
  const busy=update.isPending;
  if(query.isFetching)return <span role="status">正在读取评价…</span>;
  if(query.error)return <span role="alert">{query.error.message} <Button className="refresh" onClick={()=>void query.refetch()}>重试</Button></span>;
  return <div className="rating-editor">
    <div className="recall-actions">
      {[true,false].map(useful=><Button key={String(useful)} className="refresh" disabled={busy} aria-pressed={rating?.useful===useful}
        onClick={()=>update.mutate({useful,toolsOk:hasTools?rating?.toolsOk??null:null})}>{useful?'有帮助':'没帮助'}</Button>)}
      {rating&&<Button className="text-button" disabled={busy} onClick={()=>update.mutate(null)}>撤销评价</Button>}
    </div>
    {rating&&hasTools&&<div className="recall-actions">工具使用是否合适（选填）
      {[true,false].map(toolsOk=><Button key={String(toolsOk)} className="refresh" disabled={busy} aria-pressed={rating.toolsOk===toolsOk}
        onClick={()=>update.mutate({useful:rating.useful,toolsOk:rating.toolsOk===toolsOk?null:toolsOk})}>{toolsOk?'合适':'不合适'}</Button>)}
    </div>}
    {update.error&&<span role="alert">{update.error.message}</span>}
    {update.isSuccess&&<span role="status">{rating?'评价已保存':'评价已撤销'}</span>}
  </div>;
}
