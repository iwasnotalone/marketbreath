import {randomUUID} from 'node:crypto';
import {assert,enabled} from '../../platform/config.mjs';
import {modelConfig,answerWithModel} from '../research/chat-models.ts';
import type {Client} from './billing.repository.ts';
import * as repo from './ledger.repository.ts';
import {charge,estimate,type Provider,type Settings} from './policy.ts';

export const billingEnabled=enabled;
export class Billing {
  db:repo.Database;
  constructor(db=repo.database){this.db=db;}
  async locked<T>(fn:(c:Client)=>Promise<T>){return repo.locked(this.db,fn);}
  async settings(c:Client=this.db){return repo.settings(c);}
  async account(c:Client,owner:string){return repo.account(c,owner);}
  async available(c:Client,owner:string,config:Settings,account:repo.Account){
    const used=await repo.dailyUsed(c,owner);
    const daily=Math.max(0,(account.daily_credits??config.dailyCredits)-used);
    return {daily,bonus:account.bonus_credits,remaining:daily+account.bonus_credits};
  }
  // Caller already holds the global transaction lock.
  async reserve(c:Client,owner:string,kind:string,provider:Provider='deepseek',taskId:string|null=null){
    const config=await this.settings(c),account=await this.account(c,owner),model=modelConfig(provider).model;
    assert(!account.disabled,'此账号的 AI 调用已暂停，请联系管理员',403);
    const price=config.rates[provider];
    assert(config.mode==='requests'||price?.model===model,'该模型尚未配置计费单价，请管理员在「用量与额度」中设置后使用',503);
    assert(!(await repo.active(c,owner)),'已有 AI 任务正在处理，请完成后再提交',409);
    assert(!(await repo.recent(c,owner)),'提交过于频繁，请稍后再试',429);
    const available=await this.available(c,owner,config,account);
    const unlimited=config.mode==='requests'&&account.exempt;
    const credits=unlimited?1:Math.min(config.mode==='requests'?1:config.taskCredits,available.remaining);
    assert(credits>=1,'可用额度不足，请等待明日额度或联系管理员',402);
    const micros=config.mode==='requests'?0:Math.floor(credits*1e6/config.creditsPerCny);
    if(config.mode==='requests'){
      assert(await repo.dailyTasks(c)<config.globalDailyTasks,'今日全站 AI 使用次数已达上限，请明日再试',429);
    }
    const used=await repo.exposure(c);
    assert(config.mode==='requests'||used+micros<=Math.floor(config.globalDailyCny*1e6),'今日 AI 总预算已达上限，请稍后再试',429);
    const daily=unlimited?1:Math.min(credits,available.daily),bonus=credits-daily,id=randomUUID();
    await repo.reserve(c,{id,owner,taskId,kind,provider,model,daily,bonus,micros,policy:{...config,price,unlimited}});
    return id;
  }
  async begin(owner:string,kind:string,provider?:Provider){return this.locked(c=>this.reserve(c,owner,kind,provider));}
  async before(id:string,kind:string,material:unknown){return this.locked(async c=>{
    const b=await repo.budget(c,id);
    assert(b?.status==='reserved','AI 任务额度不可用',409);
    const current=await this.settings(c),a=await this.account(c,b.owner_id);
    assert(!a.disabled,'此账号的 AI 调用已暂停',403);
    assert(Date.now()-new Date(b.created_at).getTime()<b.policy.timeoutSeconds*1000,'本次任务已达到执行时限',429);
    assert(kind!=='reranker','付费重排序未配置计费规则，暂不可调用',503);
    assert(b.policy.mode==='requests'||current.rates[b.provider]?.model===b.model,'模型计费配置已变更，请重新提交',409);
    assert(modelConfig(b.provider).model===b.model,'模型已切换，请重新提交',409);
    assert(b.policy.mode==='requests'||JSON.stringify(current.rates[b.provider])===JSON.stringify(b.policy.price),'模型价格已调整，请重新提交',409);
    const calls=await repo.calls(c,id);
    const unlimited=b.policy.mode==='requests'&&current.mode==='requests'&&b.policy.unlimited===true&&a.exempt;
    assert(unlimited||calls.length<Math.min(b.policy.maxCalls,current.maxCalls),'已达到本次模型调用次数上限',429);
    assert(!calls.some(x=>x.status==='started'||b.policy.mode!=='requests'&&x.status==='unknown'),'上次模型用量未确认，暂不继续调用',409);
    const bytes=Buffer.byteLength(JSON.stringify(material),'utf8');
    assert(bytes<=Math.min(b.policy.maxInputBytes,current.maxInputBytes),'本次上下文过长，请缩短对话或减少材料后重试',413);
    const {output,estimated}=estimate(b.policy,current,b.kind,bytes);
    const spent=calls.reduce((n,x)=>n+Number(x.cost_micros||0),0);
    assert(spent+estimated<=Number(b.reserved_micros),'本次剩余积分不足以覆盖下一次模型调用，请缩短问题或联系管理员提高单次额度',402);
    const global=await repo.exposure(c);
    assert(b.policy.mode==='requests'||global<=current.globalDailyCny*1e6,'今日 AI 总预算已达上限',429);
    const callId=randomUUID();
    await repo.start(c,callId,id,kind,estimated);
    return {callId,maxOutputTokens:output,timeoutMs:Math.max(1,Math.min(b.policy.timeoutSeconds,current.timeoutSeconds)*1000-(Date.now()-new Date(b.created_at).getTime()))};
  });}
  async after(callId:string,usage:unknown,error?:unknown){return this.locked(async c=>{
    const call=await repo.call(c,callId);
    if(!call||call.status!=='started')return;
    await repo.finish(c,callId,call.budget_id,charge(call.policy,usage,error));
  });}
  async settleIn(c:Client,id:string){
    const b=await repo.budget(c,id);
    if(!b||b.status==='settled')return;
    if(b.policy.mode!=='requests'&&await repo.unresolved(c,id))return repo.review(c,id);
    const {cost,attempted}=await repo.totals(c,id);
    const credits=b.policy.mode==='requests'?(attempted?1:0):Math.min(b.daily_reserved+b.bonus_reserved,Math.ceil(cost*b.policy.creditsPerCny/1e6));
    const refund=b.bonus_reserved-Math.max(0,credits-b.daily_reserved);
    await repo.settle(c,id,b.owner_id,refund,credits,cost);
  }
  async settle(id?:string|null){if(id)await this.locked(c=>this.settleIn(c,id));}
  async recover(){return this.locked(async c=>{
    for(const r of await repo.abandoned(c))await this.settleIn(c,r.id);
  });}
  async summary(owner:string){return this.locked(async c=>{
    const config=await this.settings(c),a=await this.account(c,owner),available=await this.available(c,owner,config,a);
    const records=await repo.records(c,owner);
    const providers:Provider[]=['deepseek','chatgpt'];
    const models=Object.fromEntries(providers.map(p=>[p,config.mode==='requests'?Boolean(modelConfig(p).key):config.rates[p]?.model===modelConfig(p).model]));
    return {...available,unlimited:config.mode==='requests'&&a.exempt,dailyLimit:a.daily_credits??config.dailyCredits,
      taskLimit:config.mode==='requests'?1:config.taskCredits,mode:config.mode,disabled:a.disabled,models,records};
  });}
}
export const billing=new Billing();
export async function meteredAnswer(owner:string,kind:string,provider:Provider,messages:unknown,signal:AbortSignal,onToken:(token:string)=>unknown){
  if(!enabled){const {sqliteMeteredAnswer}=await import('./sqlite-ledger.ts');return sqliteMeteredAnswer(owner,kind,provider,messages,signal,onToken);}
  assert(modelConfig(provider).key,'模型尚未配置 API Key',503);
  const id=await billing.begin(owner,kind,provider);
  let call;
  try{
    call=await billing.before(id,'answer',messages);
    const result=await answerWithModel(provider,messages,AbortSignal.any([signal,AbortSignal.timeout(call.timeoutMs)]),onToken,fetch,{maxOutputTokens:call.maxOutputTokens});
    await billing.after(call.callId,result.usage);
    return result;
  }catch(error){
    if(call)await billing.after(call.callId,error && typeof error==='object' && 'usage' in error?error.usage:undefined,error);
    throw error;
  }finally{await billing.settle(id);}
}
