import { Button } from './ui/controls';
import CreditBalance from './CreditBalance';
import {useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {api} from '../research';
import type {Strategy,StrategyDraft} from '../strategies';
import StrategyEditor from './StrategyEditor';

export default function GenerateStrategy({jobId}:{jobId:string}){
  const [draft,setDraft]=useState<StrategyDraft|null>(null);const [saved,setSaved]=useState<Strategy|null>(null);const [busy,setBusy]=useState(false);const lock=useRef(false);const [error,setError]=useState('');
  async function generate(){if(lock.current)return;lock.current=true;setBusy(true);setError('');try{setDraft((await api<{draft:StrategyDraft}>('/api/strategies/draft',{sourceJobId:jobId})).draft);}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
  return <div className="generate-strategy">
    <CreditBalance/>
    <Link className="copy-reply" to={`/ai-strategies?sourceJobId=${jobId}`}>生成回测脚本</Link>
    {!saved&&!draft&&<Button type="button" className="copy-reply" disabled={busy} onClick={()=>void generate()}>{busy?'正在生成交易策略…':'生成交易策略'}</Button>}
    {busy&&<p role="status" className="muted">正在整理分析中的买入价、卖出价和止损价…</p>}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {draft&&!saved&&<div className="chat-analysis"><h3>交易策略草稿</h3><StrategyEditor draft={draft} onSaved={setSaved} onCancel={()=>setDraft(null)}/></div>}
    {saved&&<p role="status">策略已保存。<Link to="/strategies">查看我的策略</Link> · <Link to={`/backtest?strategyId=${saved.id}`}>去回测</Link></p>}
  </div>;
}
