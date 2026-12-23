import { Button, Card } from './ui/controls';
import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {api} from '../research';
import '../feedback.css';
type Feedback={id:string;nickname:string;phone:string;content:string;created_at:string};
export default function AdminFeedback(){
  const [page,setPage]=useState(1);
  const query=useQuery({queryKey:['admin-feedback',page],queryFn:()=>api<{feedback:Feedback[];total:number}>(`/api/admin/feedback?page=${page}`),refetchInterval:30000});
  return <Card aria-label="用户反馈列表"><div className="panel-heading"><div><h2>用户反馈</h2><p>按提交时间从新到旧排列，共 {query.data?.total??0} 条留言</p></div><Button className="refresh" disabled={query.isFetching} onClick={()=>void query.refetch()}>刷新反馈</Button></div>{query.isPending?<p role="status">正在读取反馈…</p>:query.error?<p role="alert" className="form-error">反馈加载失败：{query.error.message}</p>:<div className="feedback-list">{query.data?.feedback.map(f=><article className="feedback-item" key={f.id}><div className="feedback-meta"><strong>{f.nickname}</strong><span>{f.phone}</span><time dateTime={f.created_at}>{new Date(f.created_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</time></div><p className="feedback-message">{f.content}</p></article>)}{!query.data?.feedback.length&&<p className="muted">暂无用户反馈</p>}</div>}<div className="pagination"><Button className="refresh" disabled={page===1||query.isFetching} onClick={()=>setPage(p=>p-1)}>上一页</Button><span>第 {page} 页 · 每页 20 条</span><Button className="refresh" disabled={page*20>=(query.data?.total??0)||query.isFetching} onClick={()=>setPage(p=>p+1)}>下一页</Button></div></Card>;
}
