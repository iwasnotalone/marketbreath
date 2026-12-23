import { Button, Input, Textarea } from './ui/controls';
import CreditBalance from './CreditBalance';
import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {useQueryClient} from '@tanstack/react-query';
import {api} from '../research';
export default function SaveConversationKnowledge({conversationId,disabled}:{conversationId:string;disabled:boolean}){
  const [draft,setDraft]=useState<{title:string;content:string}|null>(null);const [busy,setBusy]=useState('');const lock=useRef(false);const [error,setError]=useState('');const [saved,setSaved]=useState(false);const client=useQueryClient();
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(draft&&!dialog.current?.open)dialog.current?.showModal();},[draft]);
  async function prepare(mode:'full'|'summary'){
    if(lock.current)return;lock.current=true;setBusy(mode);setError('');setSaved(false);
    try{setDraft(await api('/api/knowledge/draft',{conversationId,mode}));}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy('');}
  }
  async function save(e:React.FormEvent){e.preventDefault();if(lock.current||!draft)return;lock.current=true;setBusy('save');setError('');try{await api('/api/knowledge',{...draft,constraints:{}});setSaved(true);setDraft(null);void client.invalidateQueries({queryKey:['knowledge']});}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy('');}}
  return <div className="conversation-knowledge">
    <CreditBalance/>
    <div className="knowledge-capture-actions"><span>保存到我的知识库</span><Button className="refresh" disabled={disabled||Boolean(busy)} onClick={()=>void prepare('full')}>保存完整对话</Button><Button className="refresh" disabled={disabled||Boolean(busy)} onClick={()=>void prepare('summary')}>提炼核心内容</Button></div>
    {busy&&<p role="status">{busy==='summary'?'正在提炼整个对话的核心内容…':busy==='full'?'正在整理完整对话…':'正在保存…'}</p>}
    {draft&&<dialog ref={dialog} className="knowledge-dialog" aria-label="保存对话到知识库" onCancel={e=>{if(busy)e.preventDefault();else setDraft(null);}}><h2>保存到我的知识库</h2><form className="knowledge-form" aria-label="保存对话到知识库" onSubmit={e=>void save(e)}><label>知识标题<Input autoFocus required maxLength={100} value={draft.title} disabled={Boolean(busy)} onChange={e=>setDraft({...draft,title:e.target.value})}/></label><label>知识内容<Textarea required rows={12} maxLength={100000} value={draft.content} disabled={Boolean(busy)} onChange={e=>setDraft({...draft,content:e.target.value})}/></label><p className="muted">可编辑后保存。已启用的知识在索引完成后会作为后续分析的参考。</p><div><Button className="primary" disabled={Boolean(busy)||!draft.title.trim()||!draft.content.trim()||draft.content.length>100000}>确认保存到知识库</Button> <Button className="refresh" type="button" disabled={Boolean(busy)} onClick={()=>setDraft(null)}>取消</Button></div>{error&&<p className="form-error" role="alert">{error}</p>}</form></dialog>}
    {error&&!draft&&<p className="form-error" role="alert">{error}</p>}{saved&&<p role="status">对话内容已保存到我的知识库。<Link to="/knowledge">查看我的知识库</Link></p>}
  </div>;
}
