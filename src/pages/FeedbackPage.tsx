import { Button, Card, Textarea } from '../components/ui/controls';
import {useRef,useState} from 'react';
import {Header} from '../components/Header';
import {api} from '../research';
import '../feedback.css';
export default function FeedbackPage(){
  const [content,setContent]=useState('');const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [sent,setSent]=useState(false);const lock=useRef(false);
  async function submit(e:React.FormEvent){e.preventDefault();if(lock.current||!content.trim())return;lock.current=true;setBusy(true);setError('');setSent(false);
    try{await api('/api/feedback',{content:content.trim()});setContent('');setSent(true);}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
  return <div className="shell"><Header/><main className="knowledge-layout"><div className="intro"><div><div className="eyebrow">FEEDBACK</div><h1>用户反馈</h1><p>遇到问题或有功能建议，都可以在这里留言。</p></div></div><Card className="panel feedback-form"><h2>给我们留言</h2><form className="research-form" onSubmit={e=>void submit(e)}><label>反馈内容<Textarea required maxLength={2000} rows={8} placeholder="请描述遇到的问题、操作步骤，或你希望增加的功能…" value={content} disabled={busy} onChange={e=>{setContent(e.target.value);setSent(false);}}/></label><small className="muted">{content.length} / 2000 字 · 留言仅供管理员查看</small><Button type="submit" className="primary" disabled={busy||!content.trim()}>{busy?'正在提交…':'提交反馈'}</Button></form>{sent&&<p role="status" className="account-success">反馈已提交，感谢你的留言。</p>}{error&&<p role="alert" className="form-error">提交失败：{error}</p>}</Card></main></div>;
}
