import { Button, Input, Textarea } from './ui/controls';
import KdjFields from './KdjFields';
import {useRef,useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {api} from '../research';
import type {Strategy,StrategyDraft} from '../strategies';
import EntryConditionFields from './EntryConditionFields';

export default function StrategyEditor({draft,strategyId,onSaved,onCancel}:{draft:StrategyDraft;strategyId?:string;onSaved:(strategy:Strategy)=>void;onCancel:()=>void}){
  const [form,setForm]=useState(draft);const [busy,setBusy]=useState(false);const lock=useRef(false);const [error,setError]=useState('');const client=useQueryClient();
  async function save(e:React.FormEvent){e.preventDefault();if(lock.current)return;lock.current=true;setBusy(true);setError('');try{const strategy=await api<Strategy>(strategyId?`/api/strategies/${strategyId}`:'/api/strategies',{...form,...(form.entryMode==='kdj'?{buyPrice:null,sellPrice:null,jBuy:form.jBuy??0,jSell:form.jSell??100}:{})});void client.invalidateQueries({queryKey:['strategies']});void client.invalidateQueries({queryKey:['strategy']});onSaved(strategy);}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
  return <form className="knowledge-form" aria-label="交易策略草稿" onSubmit={save}>
    <p className="muted">设置买卖条件和止损价，保存后可以进行回测。</p>
    <label>策略名称<Input required maxLength={100} value={form.title} disabled={busy} onChange={e=>setForm({...form,title:e.target.value})}/></label>
    <label>股票代码<Input required pattern="(600|601|603|605|000|001|002|003)[0-9]{3}" maxLength={6} placeholder="沪深主板六位代码" value={form.symbol||''} disabled={busy} onChange={e=>setForm({...form,symbol:e.target.value})}/></label>
    <EntryConditionFields mode={form.entryMode||'fixed'} period={form.maPeriod??''} disabled={busy} onMode={entryMode=>setForm({...form,entryMode,maPeriod:form.maPeriod??20})} onPeriod={value=>setForm({...form,maPeriod:value===''?null:Number(value)})}/>
    {form.entryMode==='kdj'&&<KdjFields buy={form.jBuy??0} sell={form.jSell??100} disabled={busy} onBuy={value=>setForm({...form,jBuy:value===''?NaN:Number(value)})} onSell={value=>setForm({...form,jSell:value===''?NaN:Number(value)})}/>}
    <div className="strategy-fields">{([
      ['buyPrice','买入价（元）',0.01,1000000,0.01],['sellPrice','卖出价（元）',0.01,1000000,0.01],['stopLoss','止损价（元）',0.01,1000000,0.01],
    ] as const).filter(([key])=>(key!=='buyPrice'||!['ma','kdj'].includes(form.entryMode||'fixed'))&&(key!=='sellPrice'||form.entryMode!=='kdj')).map(([key,label,min,max,step])=><label key={key}>{label}<Input type="number" required min={min} max={max} step={step} value={form[key]??''} disabled={busy} placeholder="请补充" onChange={e=>setForm({...form,[key]:e.target.value===''?null:Number(e.target.value)})}/></label>)}</div>
    <label>策略依据与备注<Textarea rows={5} maxLength={10000} value={form.rationale} disabled={busy} onChange={e=>setForm({...form,rationale:e.target.value})}/></label>
    <small>{form.entryMode==='kdj'?'J 值卖出按实际盈亏统计胜负，止损计失败。':form.entryMode==='ma'?'止损价 < 卖出价。':'止损价 < 买入价 < 卖出价。'}每笔固定 10 万元、全仓，不计交易成本；回测统计胜率和收益率。</small>
    <div><Button className="primary" disabled={busy}>{busy?'正在保存…':'保存到我的策略'}</Button> <Button type="button" className="refresh" disabled={busy} onClick={onCancel}>取消</Button></div>
    {error&&<p role="alert" className="form-error">{error}</p>}
  </form>;
}
