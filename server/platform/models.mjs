import {Billing,billingEnabled} from './billing.mjs';
import {randomUUID} from 'node:crypto';
import {answerWithModel,modelConfig} from '../modules/research/chat-models.ts';
import {agentTurn} from '../agent/models/adapter.ts';
import {pool} from './db.mjs';
import {assert,AppError} from './config.mjs';
import {span} from './telemetry.mjs';
export function validateRanking(data,count) {
  assert(Array.isArray(data)&&data.length>0&&data.length<=count,'Reranker 未返回有效结果',502);
  const ids=new Set();for(const r of data){assert(Number.isInteger(r.index)&&r.index>=0&&r.index<count&&!ids.has(r.index)&&Number.isFinite(r.relevance_score),'Reranker 返回无效候选序号或评分',502);ids.add(r.index);}return [...data].sort((a,b)=>b.relevance_score-a.relevance_score).slice(0,8);
}
export class Models {
  async turn(task,state,definitions,signal){
    return this.call(task,'agent',modelConfig(task.input.modelProvider).model,limits=>agentTurn(task.input.modelProvider,state,definitions,limits?AbortSignal.any([signal,AbortSignal.timeout(limits.timeoutMs)]):signal,this.fetcher,limits),[state,definitions]);
  }
  constructor({db=pool,fetcher=fetch}={}){this.db=db;this.fetcher=fetcher;this.billing=new Billing(db);}
  async call(task,kind,model,fn,material=[]) {
    let limits,budget;
    if(billingEnabled){
      // 预检失败时完全没有发起模型请求（before 只在全部通过后才登记 started），
      // 必须标记 definitive，才能让检查点清掉 pending，避免误报「用量未确认」。
      try{
        assert(modelConfig(task.input.modelProvider).key,'模型尚未配置 API Key',503);
        budget=(await this.db.query('SELECT id FROM ai_budgets WHERE task_id=$1',[task.id])).rows[0];
        assert(budget,'任务缺少 AI 预算，请重新提交',409);
        limits=await this.billing.before(budget.id,kind,material);
      }catch(error){error.definitive=true;throw error;}
    }
    const id=randomUUID();await this.db.query("INSERT INTO model_calls(id,task_id,attempt_id,kind,model,status) VALUES($1,$2,$3,$4,$5,'started')",[id,task.id,task.attempt_id,kind,model]);
    try {
      const result=await span('model.'+kind,task,()=>fn(limits));
      if(limits)await this.billing.after(limits.callId,result.usage);
      await this.db.query("UPDATE model_calls SET status='completed',usage=$2,finished_at=now() WHERE id=$1",[id,result.usage||null]);return result.value;
    } catch(error) {
      if(limits)await this.billing.after(limits.callId,error.usage,error);
      const definitive=error.definitive===true;
      await this.db.query('UPDATE model_calls SET status=$2,error=$3,finished_at=now() WHERE id=$1',[id,definitive?'rejected':'unknown',error.code||error.name]);
      if(!definitive)error.uncertain=true;throw error;
    }
  }
  async post(url,key,body,signal) {
    const response=await this.fetcher(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(60000)])});
    if(!response.ok){const error=new AppError(`模型服务返回 HTTP ${response.status}`,502);error.definitive=response.status>=400&&response.status<500;error.retryable=response.status===429;throw error;}return response.json();
  }
  async rerank(task,query,candidates,signal) {
    assert(process.env.RERANK_API_KEY&&process.env.RERANK_URL,'请配置 Reranker 服务',503);
    const model=process.env.RERANK_MODEL||'gte-rerank-v2';
    return this.call(task,'reranker',model,async()=>{
      const native=process.env.RERANK_FORMAT==='dashscope';
      const body=await this.post(process.env.RERANK_URL,process.env.RERANK_API_KEY,native?{model,input:{query,documents:candidates.map(x=>x.content)},parameters:{top_n:Math.min(8,candidates.length),return_documents:false}}:{model,query,documents:candidates.map(x=>x.content),top_n:Math.min(8,candidates.length)},signal);
      return {value:validateRanking(native?body.output?.results:body.results,candidates.length),usage:body.usage};
    });
  }
  async answer(task,messages,signal,onToken) {
    const config=modelConfig(task.input.modelProvider);
    assert(config.key,`${config.label} 尚未配置 API Key`,503);
    return this.call(task,'answer',config.model,limits=>answerWithModel(config.id,messages,limits?AbortSignal.any([signal,AbortSignal.timeout(limits.timeoutMs)]):signal,onToken,this.fetcher,limits),messages);
  }
}
